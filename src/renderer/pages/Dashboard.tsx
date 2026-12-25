import { Card, Col, Row, Statistic, Typography, Button, Empty, message } from 'antd'
import { DatabaseOutlined, MessageOutlined, FileTextOutlined, PlusOutlined } from '@ant-design/icons'
import { useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAppStore } from '../stores/appStore'

export default function Dashboard() {
  const navigate = useNavigate()
  const { imports, refresh, importJson, loading } = useAppStore()

  useEffect(() => { void refresh() }, [refresh])

  const messageCount = imports.reduce((sum, item) => sum + item.messageCount, 0)
  const conversationCount = imports.reduce((sum, item) => sum + item.conversationCount, 0)

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <Typography.Title level={3}>概览</Typography.Title>
          <Typography.Text type="secondary">本地聊天记忆数据概况</Typography.Text>
        </div>
        <Button
          type="primary"
          icon={<PlusOutlined />}
          loading={loading}
          onClick={async () => {
            const result = await importJson()
            if (!result.ok) {
              message.warning(result.message || '导入失败')
            } else {
              message.success('聊天记录导入成功')
              navigate('/chats')
            }
          }}
        >
          导入聊天记录
        </Button>
      </div>

      <Row gutter={[16, 16]}>
        <Col xs={24} sm={8}>
          <Card><Statistic title="导入文件" value={imports.length} prefix={<DatabaseOutlined />} /></Card>
        </Col>
        <Col xs={24} sm={8}>
          <Card><Statistic title="联系人 / 群聊" value={conversationCount} prefix={<MessageOutlined />} /></Card>
        </Col>
        <Col xs={24} sm={8}>
          <Card><Statistic title="聊天消息" value={messageCount} prefix={<FileTextOutlined />} /></Card>
        </Col>
      </Row>

      <Card title="最近导入" className="section-card">
        {imports.length === 0 ? (
          <Empty description="暂无导入记录" />
        ) : (
          <div className="import-list">
            {imports.slice(0, 6).map((item) => (
              <button className="import-row" key={item.id} onClick={() => navigate('/chats')}>
                <div>
                  <strong>{item.fileName}</strong>
                  <div className="muted">{new Date(item.createdAt).toLocaleString()} · {item.messageCount} 条消息</div>
                </div>
                <span>{item.conversationCount} 个会话</span>
              </button>
            ))}
          </div>
        )}
      </Card>
    </div>
  )
}
