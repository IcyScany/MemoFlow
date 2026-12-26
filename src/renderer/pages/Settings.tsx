import { useEffect, useState } from 'react'
import { Button, Card, Form, Input, InputNumber, Space, Typography, message } from 'antd'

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
      batchTargetTokens: Number(settings.batchTargetTokens || 8000),
      storageFolder: settings.storageFolder || '',
    }))
  }, [form])

  async function save(values: Record<string, unknown>) {
    const allValues = form.getFieldsValue(true)
    const combined = { ...allValues, ...values }
    await window.memoFlow.saveSettings({
      apiBaseUrl: String(combined.apiBaseUrl || ''),
      apiKey: String(combined.apiKey || ''),
      model: String(combined.model || ''),
      temperature: String(combined.temperature ?? 0.2),
      maxTokens: String(combined.maxTokens ?? 4096),
      batchTargetTokens: String(combined.batchTargetTokens ?? 8000),
      storageFolder: String(combined.storageFolder || ''),
    })
    message.success(combined.storageFolder ? '设置已保存，重启后切换保存目录' : '设置已保存')
  }

  async function testConnection() {
    setTesting(true)
    const result = await window.memoFlow.testAiConnection()
    setTesting(false)
    if (result.ok) message.success(result.message)
    else message.warning(result.message)
  }

  async function chooseStorageFolder() {
    const directory = await window.memoFlow.chooseStorageFolder()
    if (directory) {
      form.setFieldValue('storageFolder', directory)
    }
  }

  return (
    <div className="page settings-page">
      <Typography.Title level={3}>设置</Typography.Title>
      <Card title="AI 模型配置" extra={<Typography.Text type="secondary">仅保存在本机</Typography.Text>}>
        <Form form={form} layout="vertical" onFinish={save} initialValues={{ temperature: 0.2, maxTokens: 4096, batchTargetTokens: 8000 }}>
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
            <Form.Item label="批次输入目标 Token" name="batchTargetTokens">
              <InputNumber min={1000} max={10000} step={500} />
            </Form.Item>
          </div>
          <Form.Item>
            <Button type="primary" htmlType="submit">保存配置</Button>
            <Button onClick={() => void testConnection()} loading={testing} style={{ marginLeft: 12 }}>测试连接</Button>
          </Form.Item>
        </Form>
      </Card>
      <Card title="本地内容存储" className="section-card">
        <Form form={form} layout="vertical" onFinish={save}>
          <Form.Item label="保存文件夹" name="storageFolder">
            <Input placeholder="留空使用项目目录下的 data 文件夹" />
          </Form.Item>
          <Space>
            <Button onClick={() => void chooseStorageFolder()}>选择文件夹</Button>
            <Button type="link" onClick={() => void window.memoFlow.openStorageFolder()}>打开当前文件夹</Button>
            <Button type="primary" htmlType="submit">保存存储设置</Button>
          </Space>
          <Typography.Paragraph type="secondary" style={{ marginTop: 12, marginBottom: 0 }}>
            保存数据库、导入副本、AI 原始响应、结构化结果、报告和日志。
            修改保存文件夹后请保存并重启应用。
          </Typography.Paragraph>
        </Form>
      </Card>
    </div>
  )
}
