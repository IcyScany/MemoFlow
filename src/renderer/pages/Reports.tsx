import { useEffect, useState } from 'react'
import { Card, Descriptions, Empty, Tabs, Typography } from 'antd'
import type { AnalysisReport } from '../../shared/types'

export default function Reports() {
  const [reports, setReports] = useState<AnalysisReport[]>([])

  useEffect(() => {
    void window.memoFlow.getAnalysisReports().then(setReports)
  }, [])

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
                  <Descriptions size="small" column={2}>
                    <Descriptions.Item label="会话">{report.conversationName}</Descriptions.Item>
                    <Descriptions.Item label="生成时间">{new Date(report.createdAt).toLocaleString()}</Descriptions.Item>
                  </Descriptions>
                  {typeof structured.summary === 'string' && (
                    <div className="report-summary">
                      <Typography.Title level={5}>AI 综合总结</Typography.Title>
                      <Typography.Paragraph>{structured.summary}</Typography.Paragraph>
                    </div>
                  )}
                  <Typography.Title level={5}>结构化结果</Typography.Title>
                  <pre className="report-json">{JSON.stringify(structured, null, 2)}</pre>
                </Card>
              ),
            }
          })}
        />
      )}
    </div>
  )
}
