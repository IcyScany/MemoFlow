import { useEffect, useState } from 'react'
import { Button, Card, Checkbox, DatePicker, Input, Select, Typography, message } from 'antd'
import dayjs, { type Dayjs } from 'dayjs'

interface ConversationOption {
  id: string
  name: string
  kind: string
}

interface AccountOption {
  id: string
  accountDir: string
  name: string
}

export default function WechatExport() {
  const [account, setAccount] = useState('')
  const [accounts, setAccounts] = useState<AccountOption[]>([])
  const [accountName, setAccountName] = useState('')
  const [conversationIds, setConversationIds] = useState<string[]>([])
  const [conversations, setConversations] = useState<ConversationOption[]>([])
  const [connecting, setConnecting] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [connected, setConnected] = useState(false)
  const [status, setStatus] = useState('请选择微信用户并连接')
  const [output, setOutput] = useState('')
  const [useStart, setUseStart] = useState(true)
  const [useEnd, setUseEnd] = useState(true)
  const [startDate, setStartDate] = useState<Dayjs>(dayjs('2025-12-25'))
  const [endDate, setEndDate] = useState<Dayjs>(dayjs('2026-12-25'))

  useEffect(() => {
    const today = dayjs()
    setStartDate(today.subtract(29, 'day'))
    setEndDate(today)
    void window.memoFlow.getWechatDesktopOutput().then(setOutput)
    void window.memoFlow.discoverWechatAccounts().then((result) => {
      if (result.ok && result.accounts?.length) {
        setAccounts(result.accounts)
        setAccount(result.accounts[0].id)
        setAccountName(result.accounts[0].name || result.accounts[0].id)
        setStatus(`已发现 ${result.accounts.length} 个微信账号`)
      }
    })
    return window.memoFlow.onWechatProgress((progress) => setStatus(progress.message))
  }, [])

  async function connect() {
    setConnecting(true)
    setStatus('正在连接微信...')
    setConversationIds([])
    const result = await window.memoFlow.connectWechatAccount(account)
    setConnecting(false)
    if (!result.ok) {
      setConnected(false)
      setStatus(result.message || '微信连接失败')
      message.error(result.message || '微信连接失败')
      return
    }
    setConnected(true)
    setAccountName(result.accountName || accountName || account)
    setConversations(result.conversations || [])
    setStatus(`连接成功，共发现 ${(result.conversations || []).length} 个聊天对象`)
  }

  async function chooseOutput() {
    const selected = await window.memoFlow.chooseWechatOutput(output)
    if (selected) setOutput(selected)
  }

  function chooseRange(days: number | null) {
    const today = dayjs()
    if (days === null) {
      setStartDate(dayjs('2000-01-01'))
      setEndDate(today)
    } else {
      setStartDate(today.subtract(days - 1, 'day'))
      setEndDate(today)
    }
  }

  async function exportChats() {
    if (!connected) {
      message.warning('请先选择微信用户并连接')
      return
    }
    if (conversationIds.length === 0) {
      message.warning('请选择聊天对象')
      return
    }
    if (!output.trim()) {
      message.warning('请选择 JSON 输出位置')
      return
    }
    setExporting(true)
    setStatus('正在导出微信聊天记录...')
    const result = await window.memoFlow.exportWechatChats({
      conversationIds,
      output: output.trim(),
      startDate: useStart ? startDate.format('YYYY-MM-DD') : undefined,
      endDate: useEnd ? endDate.format('YYYY-MM-DD') : undefined,
    })
    setExporting(false)
    if (!result.ok) {
      setStatus(result.message || '导出失败')
      message.error(result.message || '导出失败')
      return
    }
    setStatus(`导出完成，共 ${result.count || 0} 条消息`)
    message.success(`已导出到 ${result.output}`)
  }

  return (
    <div className="wechat-export-page">
      <Card className="wechat-header-card" variant="borderless">
        <Typography.Title level={3}>微信聊天记录导出</Typography.Title>
        <Typography.Text type="secondary">从本地微信数据库安全导出 JSON 聊天记录</Typography.Text>
      </Card>

      <Card className="wechat-main-card" variant="borderless">
        <div className="wechat-form">
          <div className="wechat-form-row">
            <label>连接</label>
            <Button type="primary" className="wechat-connect-button" loading={connecting} onClick={() => void connect()}>
              连接
            </Button>
          </div>

          <div className="wechat-form-row">
            <label>微信用户</label>
            <div className="wechat-field-stack">
              {accounts.length > 0 ? (
                <Select
                  value={account}
                  placeholder="请选择微信用户"
                  optionLabelProp="label"
                  onChange={(value) => {
                    const selected = accounts.find((item) => item.id === value)
                    setAccount(value)
                    setAccountName(selected?.name || value)
                    setConnected(false)
                    setConversationIds([])
                  }}
                  options={accounts.map((item) => ({
                    value: item.id,
                    label: item.name || item.id,
                    searchLabel: `${item.name || ''} ${item.id}`,
                  }))}
                />
              ) : (
                <Input value={account} onChange={(event) => setAccount(event.target.value)} placeholder="未发现账号可手动输入目录或用户 ID" />
              )}
              {accountName && (
                <Typography.Text className="wechat-selected-account">已选择：{accountName}</Typography.Text>
              )}
            </div>
          </div>

          <div className="wechat-form-row">
            <label>聊天对象</label>
            <div className="wechat-field-stack">
              <Select
                mode="multiple"
                showSearch
                allowClear
                value={conversationIds}
                placeholder={connected ? '请选择一个或多个聊天对象' : '请先连接微信'}
                disabled={!connected}
                optionFilterProp="searchLabel"
                onChange={(values) => setConversationIds(values)}
                options={conversations.map((item) => ({
                  value: item.id,
                  label: item.name || item.id,
                  searchLabel: `${item.name || ''} ${item.id} ${item.kind}`,
                }))}
                maxTagCount="responsive"
              />
            </div>
          </div>

          <div className="wechat-form-row">
            <label>日期范围</label>
            <div className="wechat-date-panel">
              <div className="wechat-quick-ranges">
                <Button onClick={() => chooseRange(7)}>7天</Button>
                <Button onClick={() => chooseRange(30)}>30天</Button>
                <Button onClick={() => chooseRange(182)}>半年</Button>
                <Button onClick={() => chooseRange(365)}>1年</Button>
                <Button onClick={() => chooseRange(null)}>全部</Button>
              </div>
              <div className="wechat-date-row">
                <Checkbox checked={useStart} onChange={(event) => setUseStart(event.target.checked)}>使用开始日期</Checkbox>
                <DatePicker value={startDate} onChange={(value) => value && setStartDate(value)} disabled={!useStart} format="YYYY-MM-DD" />
                <Checkbox checked={useEnd} onChange={(event) => setUseEnd(event.target.checked)}>使用结束日期</Checkbox>
                <DatePicker value={endDate} onChange={(value) => value && setEndDate(value)} disabled={!useEnd} format="YYYY-MM-DD" />
              </div>
            </div>
          </div>

          <div className="wechat-form-row">
            <label>JSON 输出</label>
            <div className="wechat-output-row">
              <Input value={output} onChange={(event) => setOutput(event.target.value)} />
              <Button onClick={() => void chooseOutput()}>选择位置</Button>
            </div>
          </div>
        </div>
      </Card>

      <div className="wechat-status">{status}</div>
      <Button
        type="primary"
        size="large"
        block
        loading={exporting}
        className="wechat-export-button"
        onClick={() => void exportChats()}
      >
        导出 JSON
      </Button>
    </div>
  )
}
