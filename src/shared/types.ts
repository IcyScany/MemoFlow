export interface ChatMessage {
  id: string
  conversationId: string
  senderId: string
  senderName: string
  content: string
  timestamp: number
  type: 'text' | 'image' | 'voice' | 'video' | 'file' | 'system' | 'unknown'
  isSelf: boolean
  raw?: unknown
}

export interface ChatConversation {
  id: string
  name: string
  type: 'private' | 'group'
  source: string
  messageCount: number
  startTime: number | null
  endTime: number | null
}

export interface ImportSummary {
  id: number
  fileName: string
  filePath: string
  conversationCount: number
  messageCount: number
  createdAt: string
}

export interface MessageFilter {
  conversationId: string
  startTime?: number
  endTime?: number
  limit?: number
  offset?: number
}

export interface AnalysisTask {
  id: number
  conversationId: string
  conversationName: string
  startTime: number | null
  endTime: number | null
  status: 'pending' | 'running' | 'completed' | 'failed' | 'interrupted'
  progress: number
  totalBatches: number
  completedBatches: number
  error?: string
  createdAt: string
  updatedAt: string
  modelName?: string
  promptVersion?: string
  inputTokens?: number
  outputTokens?: number
  tokenUsageSource?: 'reported' | 'estimated'
  totalMessages?: number
}

export interface AnalysisBatchRecord {
  id: number
  taskId: number
  batchIndex: number
  batchId: string
  status: 'pending' | 'running' | 'completed' | 'failed'
  startMessageId: string
  endMessageId: string
  contextOnlyMessageIds: string[]
  rawResponse?: string
  structuredResult?: string
  inputTokens: number
  outputTokens: number
  error?: string
  startedAt?: string
  completedAt?: string
  tokenUsageSource?: 'reported' | 'estimated'
}

export interface AnalysisExtraction {
  title: string
  category: 'event' | 'agreement' | 'preference' | 'todo' | 'topic' | 'highlight' | 'conflict'
  summary: string
  evidenceMessageIds: string[]
  occurredAt?: number
  id?: string
  persons?: string[]
  dateText?: string
  importance?: number
  confidence?: number
  status?: 'proposed' | 'planned' | 'in_progress' | 'completed' | 'cancelled' | 'unknown'
  discussionTime?: number
  plannedTime?: number
  occurredTime?: number
}

export interface AnalysisReport {
  id: number
  taskId: number
  conversationId: string
  conversationName: string
  content: string
  structuredJson: string
  createdAt: string
  updatedAt: string
}
