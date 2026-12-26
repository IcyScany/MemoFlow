import { useEffect, useMemo, useState } from 'react'
import { Button, Card, Collapse, DatePicker, Empty, Popconfirm, Progress, Select, Space, Steps, Tag, Typography, message } from 'antd'
import { DeleteOutlined } from '@ant-design/icons'
import dayjs, { type Dayjs } from 'dayjs'
import type { AnalysisBatchRecord, AnalysisExtraction, AnalysisTask } from '../../shared/types'
import { useAppStore } from '../stores/appStore'

const { RangePicker } = DatePicker

interface AnalysisDetails {
  task?: AnalysisTask
  batches: AnalysisBatchRecord[]
  extractions: AnalysisExtraction[]
  prompts: Record<string, { version: string; system: string }>
}

function DescriptionsBlock({
  task,
  detail,
  currentStage,
}: {
  task: AnalysisTask
  detail: AnalysisDetails
  currentStage: string
}) {
  const stageLabels: Record<string, string> = {
    preprocess: '数据预处理',
    extract: '分批提取',
    merge: '结果归并',
    global: '全局分析',
    report: '报告生成',
  }
  const promptKeys: Record<string, string[]> = {
    preprocess: [],
    extract: ['batchExtraction'],
    merge: ['itemMerging'],
    global: ['globalAnalysis'],
    report: ['reportGeneration'],
  }
  return (
    <div>
      <div className="current-process-banner">
        <Tag color={task.status === 'failed' || task.status === 'interrupted' ? 'red' : 'blue'}>{stageLabels[currentStage]}</Tag>
        <Typography.Text type="secondary">
          当前展示：{stageLabels[currentStage]}阶段的过程细节
        </Typography.Text>
      </div>
      <div className="detail-grid">
        <div><Typography.Text type="secondary">模型</Typography.Text><div>{task.modelName || '未记录'}</div></div>
        <div><Typography.Text type="secondary">Prompt 版本</Typography.Text><div>{task.promptVersion || '未记录'}</div></div>
        <div><Typography.Text type="secondary">消息数量</Typography.Text><div>{task.totalMessages ?? 0}</div></div>
        <div>
          <Typography.Text type="secondary">输入 Token</Typography.Text>
          <div>{task.inputTokens ?? 0} {task.tokenUsageSource === 'estimated' ? '（估算）' : task.tokenUsageSource === 'reported' ? '（API）' : ''}</div>
        </div>
        <div>
          <Typography.Text type="secondary">输出 Token</Typography.Text>
          <div>{task.outputTokens ?? 0} {task.tokenUsageSource === 'estimated' ? '（估算）' : task.tokenUsageSource === 'reported' ? '（API）' : ''}</div>
        </div>
        <div><Typography.Text type="secondary">提取结果数</Typography.Text><div>{detail.extractions.length}</div></div>
      </div>

      {promptKeys[currentStage].length > 0 && <Typography.Title level={5}>AI 阶段指令</Typography.Title>}
      {Object.entries(detail.prompts)
        .filter(([key]) => promptKeys[currentStage].includes(key))
        .map(([key, prompt]) => (
        <Collapse
          key={key}
          size="small"
          items={[{
            key,
            label: `${key} · ${prompt.version}`,
            children: <pre className="detail-pre">{prompt.system}</pre>,
          }]}
        />
      ))}

      {currentStage === 'preprocess' && (
        <>
          <Typography.Title level={5}>数据预处理结果</Typography.Title>
          <Typography.Paragraph type="secondary">
            已筛选并按时间排序聊天消息，过滤纯表情与系统通知，按设置中的批次输入目标切分并保留 5 条重叠上下文。
          </Typography.Paragraph>
        </>
      )}
      {currentStage === 'extract' && (
        <>
          <Typography.Title level={5}>分批过程</Typography.Title>
          {detail.batches.length === 0 ? (
            <Typography.Text type="secondary">尚未创建任何批次记录。</Typography.Text>
          ) : detail.batches.map((batch) => (
        <Collapse
          key={batch.id}
          size="small"
          className="batch-detail"
          items={[{
            key: String(batch.id),
            label: `${batch.batchId} · ${batch.status === 'completed' ? '已完成' : batch.status === 'failed' ? '失败' : batch.status}`,
            children: (
              <div>
                <div className="detail-grid">
                  <div><Typography.Text type="secondary">起始消息 ID</Typography.Text><div className="detail-code">{batch.startMessageId}</div></div>
                  <div><Typography.Text type="secondary">结束消息 ID</Typography.Text><div className="detail-code">{batch.endMessageId}</div></div>
                  <div><Typography.Text type="secondary">重叠上下文</Typography.Text><div>{batch.contextOnlyMessageIds.length} 条</div></div>
                  <div><Typography.Text type="secondary">输入 / 输出 Token</Typography.Text><div>{batch.inputTokens} / {batch.outputTokens}</div></div>
                </div>
                {batch.error && <div className="analysis-error">{batch.error}</div>}
                {batch.rawResponse && (
                  <>
                    <Typography.Title level={5}>模型原始响应</Typography.Title>
                    <pre className="detail-pre">{batch.rawResponse}</pre>
                  </>
                )}
                {batch.structuredResult && (
                  <>
                    <Typography.Title level={5}>校验后的结构化结果</Typography.Title>
                    <pre className="detail-pre">{JSON.stringify(JSON.parse(batch.structuredResult), null, 2)}</pre>
                  </>
                )}
              </div>
            ),
          }]}
        />
      ))}
        </>
      )}

      {['merge', 'global', 'report'].includes(currentStage) && detail.extractions.length > 0 && (
        <>
          <Typography.Title level={5}>校验后的提取结果</Typography.Title>
          <pre className="detail-pre">{JSON.stringify(detail.extractions, null, 2)}</pre>
        </>
      )}
    </div>
  )
}

export default function Analysis() {
  const { imports, conversations, selectedImportId, selectedConversationId, refresh, selectImport, selectConversation } = useAppStore()
  const [tasks, setTasks] = useState<AnalysisTask[]>([])
  const [range, setRange] = useState<[Dayjs, Dayjs] | null>(null)
  const [conversationId, setConversationId] = useState<string>()
  const [stageProgress, setStageProgress] = useState<Record<number, Record<string, number>>>({})
  const [failedStages, setFailedStages] = useState<Record<number, string>>({})
  const [details, setDetails] = useState<Record<number, AnalysisDetails>>({})
  const [currentStages, setCurrentStages] = useState<Record<number, string>>({})
  const [activeTaskKeys, setActiveTaskKeys] = useState<string[]>([])

  async function loadTasks() {
    setTasks(await window.memoFlow.getAnalysisTasks())
  }

  async function loadDetails(taskId: number, force = false) {
    if (!force && details[taskId]) return
    const next = await window.memoFlow.getAnalysisDetails(taskId)
    setDetails((current) => ({ ...current, [taskId]: next }))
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
      const stage = typeof progress.stage === 'string' ? progress.stage : ''
      if (stage) {
        setCurrentStages((current) => ({ ...current, [taskId]: stage }))
        let percent = Number(progress.stageProgress || 0)
        const stageTotal = Number(progress.stageTotal || 0)
        if (stage === 'extract' && stageTotal > 0) {
          percent = Math.round((percent / stageTotal) * 100)
        }
        setStageProgress((current) => ({
          ...current,
          [taskId]: { ...(current[taskId] || {}), [stage]: percent },
        }))
      }
      if (progress.phase === 'failed') {
        setFailedStages((current) => ({ ...current, [taskId]: stage }))
      }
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
        setCurrentStages((current) => ({ ...current, [taskId]: 'report' }))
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
      setActiveTaskKeys((current) => [`task-${taskId}`, ...current.filter((key) => key !== `task-${taskId}`)])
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
              .map((item) => ({
                value: item.id,
                label: item.type === 'group' ? `群聊｜${item.name}` : item.name,
              }))}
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
          <Collapse
            bordered={false}
            activeKey={activeTaskKeys}
            onChange={(keys) => setActiveTaskKeys(keys as string[])}
            className="task-collapse"
            items={tasks.map((task) => {
              const stageNames = [
                ['preprocess', '数据预处理'],
                ['extract', '分批提取'],
                ['merge', '结果归并'],
                ['global', '全局分析'],
                ['report', '报告生成'],
              ] as const
              const currentStage = task.status === 'completed'
                ? 'report'
                : task.status === 'failed'
                  ? failedStages[task.id] || currentStages[task.id] || 'extract'
                  : task.status === 'interrupted'
                    ? currentStages[task.id] || 'extract'
                  : currentStages[task.id] || 'preprocess'
              const currentIndex = stageNames.findIndex(([stage]) => stage === currentStage)
              const statusTag = task.status === 'completed'
                ? '已完成'
                : task.status === 'failed'
                  ? '失败'
                  : task.status === 'interrupted'
                    ? '已中断'
                  : task.status === 'running'
                    ? '执行中'
                    : '等待中'

              return {
                key: `task-${task.id}`,
                className: `analysis-task task-status-${task.status}`,
                label: (
                  <div className="task-collapse-label">
                    <div>
                      <strong>{task.conversationName}</strong>
                      <Typography.Text type="secondary">
                        {' · '}
                        {task.startTime ? dayjs.unix(task.startTime).format('YYYY-MM-DD') : '全部时间'}
                        {' 至 '}
                        {task.endTime ? dayjs.unix(task.endTime).format('YYYY-MM-DD') : '全部时间'}
                      </Typography.Text>
                    </div>
                    <Tag color={
                      task.status === 'completed' ? 'green'
                        : task.status === 'failed' ? 'red'
                          : task.status === 'interrupted' ? 'orange'
                          : task.status === 'running' ? 'blue'
                            : 'default'
                    }>
                      {statusTag}
                    </Tag>
                  </div>
                ),
                children: (
                  <div className="analysis-task-content">
                    <div className="task-toolbar">
                      <div className="task-progress-summary">
                        <div>
                          <Typography.Text strong>
                            {stageNames[currentIndex >= 0 ? currentIndex : 0][1]}
                          </Typography.Text>
                          {currentStage === 'extract' || currentStage === 'preprocess' ? (
                            <Typography.Text type="secondary">
                              {' · '}{task.completedBatches}/{task.totalBatches} 批
                            </Typography.Text>
                          ) : (
                            <Typography.Text type="secondary">
                              {' · '}{stageProgress[task.id]?.[currentStage] || 0}%
                            </Typography.Text>
                          )}
                        </div>
                        <Typography.Text strong>{task.progress}%</Typography.Text>
                      </div>
                      <Progress
                        percent={task.progress}
                        status={task.status === 'failed' || task.status === 'interrupted' ? 'exception' : 'active'}
                        strokeLinecap="round"
                        size={{ height: 8 }}
                      />
                    </div>

                    <Steps
                      className="task-steps"
                      size="small"
                      current={task.status === 'completed' ? 5 : Math.max(0, currentIndex)}
                      items={stageNames.map(([stage, label], index) => {
                        const stagePercent = stageProgress[task.id]?.[stage] ?? 0
                        const failed = (task.status === 'failed' || task.status === 'interrupted') && stage === currentStage
                        const finished = task.status === 'completed'
                          || stagePercent >= 100
                          || index < currentIndex
                        return {
                          title: label,
                          description: failed
                            ? '失败'
                            : finished
                              ? '已完成'
                              : index === currentIndex
                                ? `${stagePercent || 0}%`
                                : '等待中',
                          status: failed
                            ? 'error'
                            : finished
                              ? 'finish'
                              : index === currentIndex
                                ? 'process'
                                : 'wait',
                        }
                      })}
                    />

                    <div className="task-action-row">
                      {task.status === 'running' && (
                        <Button
                          size="small"
                          onClick={async () => {
                            await window.memoFlow.markAnalysisInterrupted(task.id)
                            message.success('任务已标记为中断')
                            await loadTasks()
                          }}
                        >
                          标记中断
                        </Button>
                      )}
                      {task.status === 'completed' && (
                        <Button
                          size="small"
                          onClick={async () => {
                            await window.memoFlow.rerunAnalysisFromMerge(task.id)
                            setActiveTaskKeys((current) => [`task-${task.id}`, ...current.filter((key) => key !== `task-${task.id}`)])
                            message.success('已从分批结果开始重新归并和总结')
                            await loadTasks()
                          }}
                        >
                          从结果归并重新执行
                        </Button>
                      )}
                      {(task.status === 'failed' || task.status === 'interrupted') && (
                        <Button
                          size="small"
                          onClick={async () => {
                            await window.memoFlow.retryAnalysis(task.id)
                            setActiveTaskKeys((current) => [`task-${task.id}`, ...current.filter((key) => key !== `task-${task.id}`)])
                            message.success(task.status === 'interrupted' ? '中断任务已继续执行' : '失败任务已重新执行')
                            await loadTasks()
                          }}
                        >
                          {task.status === 'interrupted' ? '继续执行' : '重试续跑'}
                        </Button>
                      )}
                      <Popconfirm
                        title="删除分析任务"
                        description="将同时删除批次、提取结果和相关报告"
                        okText="删除"
                        cancelText="取消"
                        onConfirm={async () => {
                          await window.memoFlow.deleteAnalysisTask(task.id)
                          setTasks((current) => current.filter((item) => item.id !== task.id))
                          setActiveTaskKeys((current) => current.filter((key) => key !== `task-${task.id}`))
                          message.success('分析任务已删除')
                        }}
                      >
                        <Button danger type="text" size="small" icon={<DeleteOutlined />}>删除任务</Button>
                      </Popconfirm>
                    </div>

                    {task.error && <div className="analysis-error">{task.error}</div>}

                    <Collapse
                      size="small"
                      className="process-detail-collapse"
                      onChange={(keys) => {
                        if (keys.length > 0) void loadDetails(task.id)
                      }}
                      items={[{
                        key: 'process-details',
                        label: `查看${stageNames[currentIndex >= 0 ? currentIndex : 0][1]}过程细节`,
                        children: !details[task.id] ? (
                          <Typography.Text type="secondary">正在读取过程细节...</Typography.Text>
                        ) : (
                          <DescriptionsBlock
                            task={task}
                            detail={details[task.id]}
                            currentStage={currentStage}
                          />
                        ),
                      }]}
                    />
                  </div>
                ),
              }
            })}
          />
        )}
      </Card>
    </div>
  )
}
