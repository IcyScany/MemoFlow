import type { AnalysisExtraction, ChatMessage } from '../../../shared/types'

const categories = new Set(['event', 'agreement', 'preference', 'todo', 'topic', 'highlight', 'conflict'])
const statuses = new Set(['proposed', 'planned', 'in_progress', 'completed', 'cancelled', 'unknown'])

export function validateExtraction(value: unknown, validMessageIds: Set<string>): AnalysisExtraction | null {
  if (typeof value !== 'object' || value === null) return null
  const item = value as Record<string, unknown>
  if (typeof item.title !== 'string' || typeof item.summary !== 'string') return null
  if (!item.title.trim() || !item.summary.trim()) return null

  const category = categories.has(String(item.category))
    ? String(item.category) as AnalysisExtraction['category']
    : 'highlight'
  const suffixMatches = new Map<string, string>()
  for (const validId of validMessageIds) {
    const separatorIndex = validId.lastIndexOf(':')
    const suffix = separatorIndex >= 0 ? validId.slice(separatorIndex + 1) : validId
    if (!suffixMatches.has(suffix)) suffixMatches.set(suffix, validId)
  }
  const evidence: string[] = []
  if (Array.isArray(item.evidenceMessageIds)) {
    for (const rawId of item.evidenceMessageIds) {
      if (typeof rawId !== 'string') continue
      const canonicalId = validMessageIds.has(rawId) ? rawId : suffixMatches.get(rawId)
      if (canonicalId && !evidence.includes(canonicalId)) evidence.push(canonicalId)
    }
  }

  const importance = typeof item.importance === 'number'
    ? Math.max(1, Math.min(5, Math.round(item.importance)))
    : 3
  const confidence = typeof item.confidence === 'number'
    ? Math.max(0, Math.min(1, item.confidence))
    : 0.5
  const status = typeof item.status === 'string' && statuses.has(item.status)
    ? item.status as AnalysisExtraction['status']
    : undefined

  let occurredAt: number | undefined
  if (typeof item.occurredAt === 'number' && Number.isFinite(item.occurredAt)) occurredAt = item.occurredAt
  else if (typeof item.occurredTime === 'number' && Number.isFinite(item.occurredTime)) occurredAt = item.occurredTime

  return {
    id: typeof item.id === 'string' ? item.id : undefined,
    title: item.title.trim(),
    category,
    summary: item.summary.trim(),
    evidenceMessageIds: evidence,
    occurredAt,
    persons: Array.isArray(item.persons) ? item.persons.filter((person): person is string => typeof person === 'string') : [],
    dateText: typeof item.dateText === 'string' ? item.dateText : undefined,
    importance,
    confidence,
    status,
    discussionTime: typeof item.discussionTime === 'number' ? item.discussionTime : undefined,
    plannedTime: typeof item.plannedTime === 'number' ? item.plannedTime : undefined,
    occurredTime: typeof item.occurredTime === 'number' ? item.occurredTime : undefined,
  }
}

export function validateBatchJson(parsed: Record<string, unknown>, messages: ChatMessage[], contextMessages: ChatMessage[]) {
  const validMessageIds = new Set([...messages, ...contextMessages].map((message) => message.id))
  const extractionValues = Array.isArray(parsed.extractions) ? parsed.extractions : []
  const extractions = extractionValues
    .map((item) => validateExtraction(item, validMessageIds))
    .filter((item): item is AnalysisExtraction => item !== null)
  return {
    batchId: typeof parsed.batchId === 'string' ? parsed.batchId : '',
    extractions,
    batchSummary: typeof parsed.batchSummary === 'string' ? parsed.batchSummary : '',
  }
}
