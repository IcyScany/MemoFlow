export interface AiSettings {
  apiBaseUrl: string
  apiKey: string
  model: string
  temperature?: number
  maxTokens?: number
  batchTargetTokens?: number
}

export interface AiChatResult {
  content: string
  inputTokens: number
  outputTokens: number
  tokenUsageSource: 'reported' | 'estimated'
  rawResponse: string
  httpStatus: number
  finishReason?: string
}

export interface AiDiagnosticsEvent {
  phase: 'request' | 'response' | 'empty' | 'error'
  useJsonFormat: boolean
  model: string
  endpoint: string
  status?: number
  finishReason?: string
  requestSystem?: string
  requestUser?: string
  requestBody?: Record<string, unknown>
  responseText?: string
  error?: string
}

export class OpenAiCompatibleProvider {
  constructor(
    private settings: AiSettings,
    private diagnostics?: (event: AiDiagnosticsEvent) => void,
  ) {}

  async chat(system: string, user: string): Promise<AiChatResult> {
    const request = async (useJsonFormat: boolean, modelOverride?: string) => {
      const model = modelOverride || this.settings.model
      const body: Record<string, unknown> = {
        model,
        temperature: this.settings.temperature ?? 0.2,
        max_tokens: Math.max(1, this.settings.maxTokens ?? 4096),
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
      }
      if (useJsonFormat) body.response_format = { type: 'json_object' }

      const endpoint = `${this.settings.apiBaseUrl.replace(/\/$/, '')}/chat/completions`
      this.diagnostics?.({
        phase: 'request',
        useJsonFormat,
        model,
        endpoint,
        requestSystem: system,
        requestUser: user,
        requestBody: body,
      })
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.settings.apiKey}`,
        },
        body: JSON.stringify(body),
      })
      if (!response.ok) {
        const detail = await response.text()
        this.diagnostics?.({
          phase: 'error',
          useJsonFormat,
          model,
          endpoint,
          status: response.status,
          responseText: detail,
          error: `HTTP ${response.status}`,
        })
        throw new Error(`AI 请求失败：HTTP ${response.status}${detail ? ` ${detail.slice(0, 300)}` : ''}`)
      }
      const rawText = await response.text()
      let data: {
        choices?: Array<{
          message?: {
            content?: string | Array<{ type?: string; text?: string }>
            reasoning_content?: string
          }
          text?: string
          finish_reason?: string
        }>
        usage?: { prompt_tokens?: number; completion_tokens?: number }
      }
      try {
        data = JSON.parse(rawText)
      } catch (error) {
        this.diagnostics?.({
          phase: 'error',
          useJsonFormat,
          model,
          endpoint,
          status: response.status,
          responseText: rawText,
          error: error instanceof Error ? error.message : 'AI 响应不是有效 JSON',
        })
        throw new Error('AI 响应不是有效 JSON')
      }
      const choice = data.choices?.[0]
      this.diagnostics?.({
        phase: 'response',
        useJsonFormat,
        model,
        endpoint,
        status: response.status,
        finishReason: choice?.finish_reason,
        responseText: rawText,
      })
      let content = ''
      if (typeof choice?.message?.content === 'string') {
        content = choice.message.content
      } else if (Array.isArray(choice?.message?.content)) {
        content = choice.message.content
          .map((item) => typeof item.text === 'string' ? item.text : '')
          .join('')
      } else if (typeof choice?.text === 'string') {
        content = choice.text
      }
      if (!content) {
        this.diagnostics?.({
          phase: 'empty',
          useJsonFormat,
          model,
          endpoint,
          status: response.status,
          finishReason: choice?.finish_reason,
          responseText: rawText,
          error: 'choices 中没有可用文本内容',
        })
      }
      return {
        content: content.trim(),
        inputTokens: data.usage?.prompt_tokens
          ?? Math.ceil((system.length + user.length) / 4),
        outputTokens: data.usage?.completion_tokens
          ?? Math.ceil(content.trim().length / 4),
        tokenUsageSource: data.usage?.prompt_tokens != null || data.usage?.completion_tokens != null
          ? 'reported' as const
          : 'estimated' as const,
        rawResponse: rawText,
        httpStatus: response.status,
        finishReason: choice?.finish_reason,
      }
    }

    const candidates = this.settings.model.toLowerCase().includes('flash')
      ? [this.settings.model, 'deepseek-chat']
      : [this.settings.model]
    let lastError: Error | undefined

    for (const candidate of candidates) {
      for (const useJsonFormat of [true, false]) {
        try {
          const result = await request(useJsonFormat, candidate)
          if (!result.content) {
            lastError = new Error(`模型 ${candidate} 返回为空`)
            continue
          }
          if (result.finishReason === 'length') {
            lastError = new Error(
              `模型 ${candidate} 输出因长度截断：请提高“Max Tokens”或降低“批次输入目标 Token”`,
            )
            continue
          }
          return result
        } catch (error) {
          lastError = error instanceof Error ? error : new Error('AI 请求失败')
        }
      }
    }

    throw lastError ?? new Error('AI 返回为空，请检查模型是否支持聊天补全或返回 JSON')
  }

  async testConnection(): Promise<void> {
    const response = await fetch(`${this.settings.apiBaseUrl.replace(/\/$/, '')}/models`, {
      headers: { Authorization: `Bearer ${this.settings.apiKey}` },
    })
    if (!response.ok) throw new Error(`连接失败：HTTP ${response.status}`)
  }
}
