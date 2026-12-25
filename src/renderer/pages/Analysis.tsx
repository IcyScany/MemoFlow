import { useEffect, useMemo, useState } from 'react'
import { Button, Card, DatePicker, Empty, Progress, Select, Space, Tag, Typography, message } from 'antd'
import dayjs, { type Dayjs } from 'dayjs'
import type { AnalysisTask } from '../../shared/types'
import { useAppStore } from '../stores/appStore'

const { RangePicker } = DatePicker

export default function Analysis() {
  const { imports, conversations, selectedImportId, selectedConversationId, refresh, selectImport, selectConversation } = useAppStore()
  const [tasks, setTasks] = useState<AnalysisTask[]>([])
  const [range, setRange] = useState<[Dayjs, Dayjs] | null>(null)
  const [conversationId, setConversationId] = useState<string>()

  async function loadTasks() {
    setTasks(await window.memoFlow.getAnalysisTasks())
  }

  useEffect(() => {
    void refresh()
    void loadTasks()
  }, [refresh])

  useEffect(() => {
    if (!selectedImportId && imports[0]) void selectImport(imports[0].id)
  }, [imports, selectedImportId, selectImport])

  useEffect(() => {
    if (!conversationId && (selectedConversationId || conversations[0])) {
      setConversationId(selectedConversationId || conversations[0]?.id)
    }
  }, [conversationId, conversations, selectedConversationId])

  useEffect(() => {
    if (!window.memoFlow.onAnalysisProgress) return
    return window.memoFlow.onAnalysisProgress((progress) => {
      const taskId = Number(progress.taskId)
      setTasks((current) => current.map((task) =>
        task.id === taskId
          ? {
              ...task,
              progress: Number(progress.progress || 0),
              completedBatches: Number(progress.completedBatches || task.completedBatches),
              status: progress.phase === 'failed' ? 'failed' : progress.phase === 'completed' ? 'completed' : 'running',
              error: typeof progress.error === 'string' ? progress.error : undefined,
            }
          : task,
      ))
      if (progress.phase === 'completed') {
        message.success('AI 分析已完成')
        void loadTasks()
      }
      if (progress.phase === 'failed') {
        message.error(typeof progress.error === 'string' ? progress.error : 'AI 分析失败')
        void loadTasks()
      }
    })
  }, [])

  const visibleConversation = useMemo(
    () => conversations.find((item) => item.id === conversationId),
    [conversationId, conversations],
  )

  async function startAnalysis() {
    if (!conversationId) {
      message.warning('请选择要分析的联系人或群聊')
      return
    }
    try {
      const taskId = await window.memoFlow.startAnalysis({
        conversationId,
        startTime: range?.[0].startOf('day').unix(),
        endTime: range?.[1].endOf('day').unix(),
      })
      message.success('分析任务已启动')
      await loadTasks()
      await selectConversation(conversationId)
      const task = (await window.memoFlow.getAnalysisTasks()).find((item) => item.id === taskId)
      if (task) setTasks((current) => [task, ...current.filter((item) => item.id !== task.id)])
    } catch (error) {
      message.error(error instanceof Error ? error.message : '无法启动分析任务')
    }
  }

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <Typography.Title level={3}>AI 分析</Typography.Title>
          <Typography.Text type="secondary">分批提取聊天事实并综合归纳</Typography.Text>
        </div>
      </div>

      <Card title="创建分析任务" className="section-card">
        <Space wrap size="middle">
          {imports.length > 1 && (
            <Select
              style={{ width: 220 }}
              value={selectedImportId}
              placeholder="选择导入文件"
              onChange={(value) => void selectImport(value)}
              options={imports.map((item) => ({ value: item.id, label: item.fileName }))}
            />
          )}
          <Select
            style={{ width: 220 }}
            value={conversationId}
            placeholder="选择联系人或群聊"
            onChange={(value) => setConversationId(value)}
            options={conversations
              .filter((item) => item.type === 'private')
              .map((item) => ({ value: item.id, label: item.name }))}
          />
          <RangePicker
            value={range}
            onChange={(value) => setRange(value as [Dayjs, Dayjs] | null)}
          />
          <Button type="primary" onClick={() => void startAnalysis()} disabled={!visibleConversation}>
            开始分析
          </Button>
        </Space>
      </Card>

      <Card title="任务列表" className="section-card">
        {tasks.length === 0 ? (
          <Empty description="暂无分析任务" />
        ) : (
          tasks.map((task) => (
            <div className="analysis-task" key={task.id}>
              <div className="analysis-task-header">
                <div>
                  <strong>{task.conversationName}</strong>
                  <div className="muted">
                    {task.startTime ? dayjs.unix(task.startTime).format('YYYY-MM-DD') : '全部时间'}
                    {' 至 '}
                    {task.endTime ? dayjs.unix(task.endTime).format('YYYY-MM-DD') : '全部时间'}
                  </div>
                </div>
                <Tag color={
                  task.status === 'completed' ? 'green'
                    : task.status === 'failed' ? 'red'
                      : task.status === 'running' ? 'blue'
                        : 'default'
                }>
                  {task.status === 'completed' ? '已完成'
                    : task.status === 'failed' ? '失败'
                      : task.status === 'running' ? '执行中'
                        : '等待中'}
                </Tag>
              </div>
              <Progress percent={task.progress} status={task.status === 'failed' ? 'exception' : 'active'} />
              <Typography.Text type="secondary">
                已完成 {task.completedBatches} / {task.totalBatches} 批
              </Typography.Text>
              {task.status === 'failed' && (
                <div style={{ marginTop: 10 }}>
                  <Button
                    size="small"
                    onClick={async () => {
                      await window.memoFlow.retryAnalysis(task.id)
                      message.success('失败任务已重新执行')
                      await loadTasks()
                    }}
                  >
                    重试续跑
                  </Button>
                </div>
              )}
              {task.error && <div className="analysis-error">{task.error}</div>}
            </div>
          ))
        )}
      </Card>
    </div>
  )
}
