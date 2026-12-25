import { useEffect, useState } from 'react'
import { Button, Card, Form, Input, InputNumber, Typography, message } from 'antd'

export default function Settings() {
  const [form] = Form.useForm()
  const [testing, setTesting] = useState(false)

  useEffect(() => {
    void window.memoFlow.getSettings().then((settings) => form.setFieldsValue({
      apiBaseUrl: settings.apiBaseUrl || '',
      apiKey: settings.apiKey || '',
      model: settings.model || '',
      temperature: Number(settings.temperature || 0.2),
      maxTokens: Number(settings.maxTokens || 4096),
    }))
  }, [form])

  async function save(values: Record<string, unknown>) {
    await window.memoFlow.saveSettings({
      apiBaseUrl: String(values.apiBaseUrl || ''),
      apiKey: String(values.apiKey || ''),
      model: String(values.model || ''),
      temperature: String(values.temperature ?? 0.2),
      maxTokens: String(values.maxTokens ?? 4096),
    })
    message.success('设置已保存')
  }

  async function testConnection() {
    setTesting(true)
    const result = await window.memoFlow.testAiConnection()
    setTesting(false)
    if (result.ok) message.success(result.message)
    else message.warning(result.message)
  }

  return (
    <div className="page settings-page">
      <Typography.Title level={3}>设置</Typography.Title>
      <Card title="AI 模型配置" extra={<Typography.Text type="secondary">仅保存在本机</Typography.Text>}>
        <Form form={form} layout="vertical" onFinish={save} initialValues={{ temperature: 0.2, maxTokens: 4096 }}>
          <Form.Item label="API Base URL" name="apiBaseUrl" rules={[{ required: true, message: '请输入 API 地址' }]}>
            <Input placeholder="https://api.openai.com/v1" />
          </Form.Item>
          <Form.Item label="API Key" name="apiKey" rules={[{ required: true, message: '请输入 API Key' }]}>
            <Input.Password placeholder="sk-..." />
          </Form.Item>
          <Form.Item label="模型名称" name="model" rules={[{ required: true, message: '请输入模型名称' }]}>
            <Input placeholder="gpt-4o-mini" />
          </Form.Item>
          <div className="form-row">
            <Form.Item label="Temperature" name="temperature">
              <InputNumber min={0} max={2} step={0.1} />
            </Form.Item>
            <Form.Item label="Max Tokens" name="maxTokens">
              <InputNumber min={1} max={128000} />
            </Form.Item>
          </div>
          <Form.Item>
            <Button type="primary" htmlType="submit">保存配置</Button>
            <Button onClick={() => void testConnection()} loading={testing} style={{ marginLeft: 12 }}>测试连接</Button>
          </Form.Item>
        </Form>
      </Card>
    </div>
  )
}
