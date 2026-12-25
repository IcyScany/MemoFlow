export interface AiSettings {
  apiBaseUrl: string
  apiKey: string
  model: string
  temperature?: number
  maxTokens?: number
}

export interface AiChatResult {
  content: string
  inputTokens: number
  outputTokens: number
}

export class OpenAiCompatibleProvider {
  constructor(private settings: AiSettings) {}

  async chat(system: string, user: string): Promise<AiChatResult> {
    const response = await fetch(`${this.settings.apiBaseUrl.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.settings.apiKey}`,
      },
      body: JSON.stringify({
        model: this.settings.model,
        temperature: this.settings.temperature ?? 0.2,
        max_tokens: this.settings.maxTokens ?? 4096,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
      }),
    })
    if (!response.ok) {
      const detail = await response.text()
      throw new Error(`AI 请求失败：HTTP ${response.status}${detail ? ` ${detail.slice(0, 300)}` : ''}`)
    }
    const data = await response.json() as {
      choices?: Array<{ message?: { content?: string } }>
      usage?: { prompt_tokens?: number; completion_tokens?: number }
    }
    const content = data.choices?.[0]?.message?.content
    if (!content) throw new Error('AI 返回为空')
    return {
      content,
      inputTokens: data.usage?.prompt_tokens ?? 0,
      outputTokens: data.usage?.completion_tokens ?? 0,
    }
  }

  async testConnection(): Promise<void> {
    const response = await fetch(`${this.settings.apiBaseUrl.replace(/\/$/, '')}/models`, {
      headers: { Authorization: `Bearer ${this.settings.apiKey}` },
    })
    if (!response.ok) throw new Error(`连接失败：HTTP ${response.status}`)
  }
}
