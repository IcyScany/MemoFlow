import { useEffect, useState } from 'react'
import { Button, Card, Descriptions, Empty, Popconfirm, Tabs, Typography, message } from 'antd'
import { DeleteOutlined } from '@ant-design/icons'
import type { AnalysisReport } from '../../shared/types'

export default function Reports() {
  const [reports, setReports] = useState<AnalysisReport[]>([])

  useEffect(() => {
    void window.memoFlow.getAnalysisReports().then(setReports)
  }, [])

  async function deleteReport(reportId: number) {
    await window.memoFlow.deleteAnalysisReport(reportId)
    setReports((current) => current.filter((item) => item.id !== reportId))
    message.success('报告已删除')
  }

  return (
    <div className="page">
      <Typography.Title level={3}>总结报告</Typography.Title>
      {reports.length === 0 ? (
        <Card><Empty description="暂无总结报告" /></Card>
      ) : (
        <Tabs
          items={reports.map((report) => {
            let structured: Record<string, unknown> = {}
            try {
              structured = JSON.parse(report.structuredJson) as Record<string, unknown>
            } catch {
              structured = {}
            }
            return {
              key: String(report.id),
              label: report.conversationName,
              children: (
                <Card>
                  <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 8 }}>
                    <Popconfirm
                      title="删除总结报告"
                      description="删除后可在分析任务中重新生成"
                      okText="删除"
                      cancelText="取消"
                      onConfirm={() => void deleteReport(report.id)}
                    >
                      <Button danger type="text" icon={<DeleteOutlined />}>删除报告</Button>
                    </Popconfirm>
                  </div>
                  <Descriptions size="small" column={2}>
                    <Descriptions.Item label="会话">{report.conversationName}</Descriptions.Item>
                    <Descriptions.Item label="生成时间">{new Date(report.createdAt).toLocaleString()}</Descriptions.Item>
                  </Descriptions>
                  {typeof structured.statistics === 'object' && structured.statistics !== null && (
                    <div className="report-summary">
                      <Typography.Title level={5}>分析统计</Typography.Title>
                      <Descriptions size="small" bordered column={2}>
                        {Object.entries(structured.statistics as Record<string, unknown>)
                          .filter(([key, value]) => ['total', 'outgoing', 'incoming', 'extractionTotal', 'categorySummary', 'statusSummary'].includes(key)
                            && (typeof value === 'number' || typeof value === 'string'))
                          .map(([key, value]) => {
                            const labels: Record<string, string> = {
                              total: '消息总数',
                              outgoing: '发出消息',
                              incoming: '接收消息',
                              extractionTotal: '归并事实',
                              categorySummary: '类别统计',
                              statusSummary: '状态统计',
                            }
                            return <Descriptions.Item key={key} label={labels[key]}>{String(value)}</Descriptions.Item>
                          })}
                      </Descriptions>
                    </div>
                  )}
                </Card>
              ),
            }
          })}
        />
      )}
    </div>
  )
}
