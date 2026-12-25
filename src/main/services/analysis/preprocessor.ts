import type { ChatMessage } from '../../../shared/types'

export interface AnalysisBatch {
  batchId: string
  messages: ChatMessage[]
  contextMessages: ChatMessage[]
  startMessageId: string
  endMessageId: string
  contextOnlyMessageIds: string[]
  estimatedTokens: number
}

export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4)
}

export function preprocessMessages(messages: ChatMessage[], targetTokens = 8000, overlap = 5): AnalysisBatch[] {
  const usable = messages
    .filter((message) => {
      if (message.type === 'system') return false
      if (message.type === 'text' && /^[\s\p{Emoji_Presentation}\p{So}[\]！!?。.，,]+$/u.test(message.content)) return false
      return Boolean(message.content?.trim()) || message.type !== 'text'
    })
    .sort((left, right) => left.timestamp - right.timestamp)

  const batches: AnalysisBatch[] = []
  let start = 0
  let batchIndex = 1

  while (start < usable.length) {
    let end = start
    let tokens = 0
    while (end < usable.length) {
      const nextTokens = estimateTokens(JSON.stringify({
        id: usable[end].id,
        sender: usable[end].senderName,
        timestamp: usable[end].timestamp,
        text: usable[end].content,
        type: usable[end].type,
        isSelf: usable[end].isSelf,
      }))
      if (end > start && tokens + nextTokens > targetTokens) break
      tokens += nextTokens
      end += 1
    }
    if (end === start) end = Math.min(start + 1, usable.length)

    const core = usable.slice(start, end)
    const contextStart = Math.max(0, start - overlap)
    const contextMessages = start > 0 ? usable.slice(contextStart, start) : []
    const contextOnlyMessageIds = contextMessages.map((message) => message.id)

    batches.push({
      batchId: `batch-${batchIndex}`,
      messages: core,
      contextMessages,
      startMessageId: core[0]?.id ?? '',
      endMessageId: core[core.length - 1]?.id ?? '',
      contextOnlyMessageIds,
      estimatedTokens: estimateTokens(JSON.stringify(core.map((message) => ({
        id: message.id,
        sender: message.senderName,
        timestamp: message.timestamp,
        text: message.content,
        type: message.type,
        isSelf: message.isSelf,
      })))),
    })

    start = end
    batchIndex += 1
  }

  return batches
}
