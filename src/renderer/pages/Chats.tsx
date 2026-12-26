import { useEffect, useMemo, useState } from 'react'
import { Avatar, Button, DatePicker, Input, Layout, List, Typography, message } from 'antd'
import { ImportOutlined, SearchOutlined, UserOutlined } from '@ant-design/icons'
import dayjs, { Dayjs } from 'dayjs'
import { useAppStore } from '../stores/appStore'

const { RangePicker } = DatePicker
const { Sider, Content } = Layout

export default function Chats() {
  const [search, setSearch] = useState('')
  const [range, setRange] = useState<[Dayjs, Dayjs] | null>(null)
  const {
    imports, conversations, messages, selectedImportId, selectedConversationId,
    refresh, selectImport, selectConversation, importJson, loadMoreMessages, hasMoreMessages, loading,
  } = useAppStore()

  useEffect(() => { void refresh() }, [refresh])
  useEffect(() => {
    if (!selectedImportId && imports[0]) void selectImport(imports[0].id)
  }, [imports, selectedImportId, selectImport])
  useEffect(() => {
    if (conversations.length > 0 && !selectedConversationId) {
      void selectConversation(conversations[0].id)
    }
  }, [conversations, selectedConversationId, selectConversation])

  const visibleConversations = useMemo(
    () => conversations.filter((item) => item.name.toLowerCase().includes(search.toLowerCase())),
    [conversations, search],
  )

  async function handleImport() {
    const result = await importJson()
    if (!result.ok) message.warning(result.message || '导入失败')
  }

  async function handleConversation(id: string) {
    await selectConversation(
      id,
      range?.[0].startOf('day').unix(),
      range?.[1].endOf('day').unix(),
    )
  }

  return (
    <Layout className="chat-layout">
      <Sider width={280} theme="light" className="chat-sidebar">
        <div className="sidebar-tools">
          <Typography.Title level={5}>聊天记录</Typography.Title>
          <Button icon={<ImportOutlined />} onClick={() => void handleImport()} />
        </div>
        <Input
          prefix={<SearchOutlined />}
          placeholder="搜索联系人或群聊"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          allowClear
        />
        {imports.length > 1 && (
          <select
            className="import-select"
            value={selectedImportId ?? ''}
            onChange={(event) => void selectImport(Number(event.target.value))}
          >
            {imports.map((item) => <option key={item.id} value={item.id}>{item.fileName}</option>)}
          </select>
        )}
        <List
          className="conversation-list"
          dataSource={visibleConversations}
          renderItem={(item) => (
            <List.Item
              className={item.id === selectedConversationId ? 'conversation-item active' : 'conversation-item'}
              onClick={() => void handleConversation(item.id)}
            >
              <List.Item.Meta
                avatar={<Avatar icon={<UserOutlined />} />}
                title={item.name}
                description={`${item.messageCount} 条消息`}
              />
            </List.Item>
          )}
        />
      </Sider>

      <Content className="message-pane">
        <div className="message-toolbar">
          <div>
            <Typography.Text strong>
              {conversations.find((item) => item.id === selectedConversationId)?.name || '选择一个聊天'}
            </Typography.Text>
            {conversations.find((item) => item.id === selectedConversationId)?.startTime &&
              conversations.find((item) => item.id === selectedConversationId)?.endTime && (
              <div className="muted">
                {dayjs.unix(conversations.find((item) => item.id === selectedConversationId)!.startTime!).format('YYYY-MM-DD')}
                {' 至 '}
                {dayjs.unix(conversations.find((item) => item.id === selectedConversationId)!.endTime!).format('YYYY-MM-DD')}
                {' · '}共 {conversations.find((item) => item.id === selectedConversationId)?.messageCount} 条
              </div>
            )}
          </div>
          <RangePicker
            value={range}
            onChange={(value) => {
              const next = value as [Dayjs, Dayjs] | null
              setRange(next)
              if (selectedConversationId) {
                void selectConversation(
                  selectedConversationId,
                  next?.[0].startOf('day').unix(),
                  next?.[1].endOf('day').unix(),
                )
              }
            }}
          />
        </div>
        <div className="message-list">
          {hasMoreMessages && (
            <div className="load-more-row">
              <Button
                size="small"
                loading={loading}
                onClick={() => void loadMoreMessages()}
              >
                加载更早消息
              </Button>
            </div>
          )}
          {messages.length === 0 ? (
            <div className="empty-state">请选择联系人或群聊查看聊天记录</div>
          ) : messages.map((item, index) => {
            const date = item.timestamp > 0
              ? dayjs.unix(item.timestamp).format('YYYY-MM-DD')
              : ''
            const previousDate = index > 0
              ? (messages[index - 1].timestamp > 0
                ? dayjs.unix(messages[index - 1].timestamp).format('YYYY-MM-DD')
                : '')
              : null
            const showDate = date !== previousDate

            if (item.type === 'system') {
              return (
                <div key={item.id}>
                  {showDate && <div className="date-divider">{date}</div>}
                  <div className="system-message">
                    {item.content || '[系统消息]'}
                    {item.timestamp > 0 && <time>{dayjs.unix(item.timestamp).format('HH:mm')}</time>}
                  </div>
                </div>
              )
            }

            return (
              <div key={item.id}>
                {showDate && <div className="date-divider">{date}</div>}
                <div className={item.isSelf ? 'message-row self' : 'message-row'}>
                  <Avatar
                    size="small"
                    style={{ background: item.isSelf ? '#5b67d8' : undefined }}
                  >
                    {item.senderName.slice(0, 1)}
                  </Avatar>
                  <div className={item.isSelf ? 'message-bubble self-bubble' : 'message-bubble'}>
                    <div className="message-meta">
                      <span>{item.senderName}</span>
                      {item.timestamp > 0 && <time>{dayjs.unix(item.timestamp).format('HH:mm:ss')}</time>}
                    </div>
                    <div>{item.content || `[${item.type}]`}</div>
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      </Content>
    </Layout>
  )
}
