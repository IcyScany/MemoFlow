import type { WebContents } from 'electron'
import { createHash } from 'node:crypto'
import type { AnalysisExtraction, AnalysisTask, ChatMessage } from '../../../shared/types'
import { DatabaseService } from '../database/database.js'
import { OpenAiCompatibleProvider, type AiSettings } from '../ai/provider.js'
import { ANALYSIS_PROMPTS } from './prompts.js'
import { preprocessMessages, type AnalysisBatch } from './preprocessor.js'
import { validateExtraction } from './validator.js'
import type { StorageService } from '../storage/storageService.js'

function jsonFromContent(content: string): Record<string, unknown> {
  let cleaned = content
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim()
  cleaned = Array.from(cleaned)
    .filter((char) => {
      const code = char.charCodeAt(0)
      return code === 9 || code === 10 || code === 13 || code >= 32
    })
    .join('')

  const repairJson = (text: string) => {
    let repaired = text
      .replace(/,\s*([}\]])/g, '$1')
    const quoteStack: string[] = []
    let inString = false
    let escaped = false
    for (const char of repaired) {
      if (escaped) {
        escaped = false
        continue
      }
      if (char === '\\') {
        escaped = true
        continue
      }
      if (char === '"') {
        inString = !inString
      }
      if (!inString) {
        if (char === '{') quoteStack.push('}')
        else if (char === '[') quoteStack.push(']')
        else if (char === '}' || char === ']') quoteStack.pop()
      }
    }
    if (inString) repaired += '"'
    while (quoteStack.length > 0) repaired += quoteStack.pop()
    return repaired
  }
  try {
    return JSON.parse(cleaned) as Record<string, unknown>
  } catch {
    const first = cleaned.indexOf('{')
    const last = cleaned.lastIndexOf('}')
    if (first >= 0 && last > first) {
      try {
        return JSON.parse(cleaned.slice(first, last + 1)) as Record<string, unknown>
      } catch {
        return JSON.parse(repairJson(cleaned.slice(first, last + 1))) as Record<string, unknown>
      }
    }
    if (first >= 0) {
      try {
        return JSON.parse(repairJson(cleaned.slice(first))) as Record<string, unknown>
      } catch {
        throw new Error(`AI 返回 JSON 截断或格式错误：${cleaned.slice(-200)}`)
      }
    }
    throw new Error(`AI 返回不是有效 JSON：${cleaned.slice(0, 120)}`)
  }
}

function sleep(milliseconds: number) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

function buildDeterministicAnalysis(items: AnalysisExtraction[], messageStats: Record<string, number | null>) {
  const categoryLabels: Record<AnalysisExtraction['category'], string> = {
    event: '事件',
    agreement: '约定',
    preference: '偏好',
    todo: '待办',
    topic: '话题',
    highlight: '高光时刻',
    conflict: '争吵冲突',
  }
  const categories: Record<string, number> = {}
  const statuses: Record<string, number> = {}
  for (const item of items) {
    categories[item.category] = (categories[item.category] ?? 0) + 1
    const status = item.status ?? 'unknown'
    statuses[status] = (statuses[status] ?? 0) + 1
  }

  const timelines: Record<string, Array<{ title: string; summary: string; time: number | null; status: string; evidenceMessageIds: string[] }>> = {}
  for (const item of items) {
    const time = item.occurredTime ?? item.occurredAt ?? item.plannedTime ?? item.discussionTime ?? null
    const label = categoryLabels[item.category]
    if (!timelines[label]) timelines[label] = []
    timelines[label].push({
      title: item.title,
      summary: item.summary,
      time,
      status: item.status ?? 'unknown',
      evidenceMessageIds: item.evidenceMessageIds ?? [],
    })
  }
  for (const entries of Object.values(timelines)) {
    entries.sort((a, b) => (a.time ?? Number.MAX_SAFE_INTEGER) - (b.time ?? Number.MAX_SAFE_INTEGER))
  }

  const monthly: Record<string, Array<{ title: string; summary: string; time: number; evidenceMessageIds: string[] }>> = {}
  for (const item of items) {
    const time = item.occurredTime ?? item.occurredAt ?? item.plannedTime ?? item.discussionTime
    if (!time) continue
    const date = new Date(time * 1000)
    const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`
    if (!monthly[key]) monthly[key] = []
    monthly[key].push({
      title: item.title,
      summary: item.summary,
      time,
      evidenceMessageIds: item.evidenceMessageIds ?? [],
    })
  }
  const timeline = Object.entries(monthly)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([month, entries]) => {
      const sorted = entries.sort((a, b) => a.time - b.time)
      const highlights = sorted
        .filter((item) => item.evidenceMessageIds.length > 0)
        .slice(0, 4)
      const fallback = highlights.length > 0 ? highlights : sorted.slice(0, 4)
      return {
        title: `${month} 月度纪事`,
        summary: fallback.map((item) => item.title).join('；'),
        time: fallback[0]?.time ?? null,
        evidenceMessageIds: Array.from(new Set(fallback.flatMap((item) => item.evidenceMessageIds))),
      }
    })

  const categorySummary = Object.entries(categories)
    .map(([category, count]) => `${categoryLabels[category as AnalysisExtraction['category']] || category}${count}个`)
    .join('、')
  const statusSummary = Object.entries(statuses)
    .map(([status, count]) => `${status}${count}个`)
    .join('、')
  return {
    timeline,
    statistics: {
      ...messageStats,
      extractionTotal: items.length,
      categoryCounts: categories,
      statusCounts: statuses,
      categorySummary,
      statusSummary,
    },
    timelines,
  }
}

class InvalidAiJsonError extends Error {
  constructor(message: string, readonly rawResponse: string) {
    super(message)
  }
}

function normalizeMergeTitle(title: string): string {
  return title
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{Letter}\p{Number}]+/gu, '')
}

function mergeKey(item: AnalysisExtraction): string {
  const person = [...(item.persons ?? [])].sort().join('|').toLowerCase()
  const title = normalizeMergeTitle(item.title)
  return `${item.category}|${title}|${person}|${item.occurredAt ?? item.plannedTime ?? ''}`
}

function mergeExtractions(items: AnalysisExtraction[]): AnalysisExtraction[] {
  const merged = new Map<string, AnalysisExtraction>()
  for (const item of items) {
    const key = mergeKey(item)
    const existing = merged.get(key)
    if (!existing) {
      merged.set(key, item)
      continue
    }
    existing.evidenceMessageIds = Array.from(new Set([
      ...(existing.evidenceMessageIds ?? []),
      ...(item.evidenceMessageIds ?? []),
    ]))
    existing.importance = Math.max(existing.importance ?? 1, item.importance ?? 1)
    existing.confidence = Math.max(existing.confidence ?? 0, item.confidence ?? 0)
    existing.persons = Array.from(new Set([...(existing.persons ?? []), ...(item.persons ?? [])]))
    existing.discussionTime = existing.discussionTime ?? item.discussionTime
    existing.plannedTime = existing.plannedTime ?? item.plannedTime
    existing.occurredTime = existing.occurredTime ?? item.occurredTime
    existing.occurredAt = existing.occurredAt ?? item.occurredAt
    if (existing.status === 'unknown' && item.status !== 'unknown') existing.status = item.status
  }
  const result = Array.from(merged.values())
  for (let index = 0; index < result.length; index += 1) {
    for (let other = index + 1; other < result.length; other += 1) {
      const left = result[index]
      const right = result[other]
      if (left.category !== right.category) continue
      const leftEvidence = new Set(left.evidenceMessageIds ?? [])
      const overlap = (right.evidenceMessageIds ?? []).some((id) => leftEvidence.has(id))
      if (!overlap || normalizeMergeTitle(left.title) !== normalizeMergeTitle(right.title)) continue
      left.evidenceMessageIds = Array.from(new Set([
        ...(left.evidenceMessageIds ?? []),
        ...(right.evidenceMessageIds ?? []),
      ]))
      left.importance = Math.max(left.importance ?? 1, right.importance ?? 1)
      left.confidence = Math.max(left.confidence ?? 0, right.confidence ?? 0)
      left.persons = Array.from(new Set([...(left.persons ?? []), ...(right.persons ?? [])]))
      left.discussionTime = left.discussionTime ?? right.discussionTime
      left.plannedTime = left.plannedTime ?? right.plannedTime
      left.occurredTime = left.occurredTime ?? right.occurredTime
      left.occurredAt = left.occurredAt ?? right.occurredAt
      if (left.status === 'unknown' && right.status !== 'unknown') left.status = right.status
      result.splice(other, 1)
      other -= 1
    }
  }
  const usedIds = new Set<string>()
  for (const item of result) {
    const canonicalTitle = item.title
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[^\p{Letter}\p{Number}]+/gu, '')
    const persons = (item.persons ?? []).map((person) => person.normalize('NFKC').toLowerCase()).sort()
    const evidence = (item.evidenceMessageIds ?? []).sort()
    const time = item.occurredTime ?? item.occurredAt ?? item.plannedTime ?? item.discussionTime ?? 0
    const seed = [item.category, canonicalTitle, persons.join('|'), time, evidence.join('|')].join('\0')
    const baseId = `record-${createHash('sha1').update(seed).digest('hex').slice(0, 16)}`
    let id = baseId
    let suffix = 2
    while (usedIds.has(id)) {
      id = `${baseId}-${suffix}`
      suffix += 1
    }
    usedIds.add(id)
    item.id = id
  }
  return result
}

export class AnalysisService {
  constructor(
    private database: DatabaseService,
    private webContents: WebContents,
    private storage?: StorageService,
  ) {}

  private writeArtifact(taskId: number, fileName: string, content: string) {
    this.storage?.writeAnalysisArtifact(taskId, fileName, content)
  }

  private writeNamedReportArtifacts(
    taskId: number,
    task: AnalysisTask,
    reportJson: string,
    reportMarkdown: string,
  ) {
    const sourceFileName = this.database.getConversationImportFileName(task.conversationId)
    const sourceBase = sourceFileName
      ? sourceFileName.replace(/\.[^.]+$/, '')
      : 'chat'
    const sanitize = (value: string) => value
      .replace(/[<>:"/\\|?*\u0000-\u001F]/g, '-')
      .replace(/\s+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^[-.]|[-.]$/g, '')
      .slice(0, 80)
    const formatDate = (timestamp: number) => {
      const date = new Date(timestamp * 1000)
      return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
    }
    const start = task.startTime ?? this.getMessages(taskId)[0]?.timestamp
    const end = task.endTime ?? this.getMessages(taskId).at(-1)?.timestamp
    const range = start && end ? `${formatDate(start)}_${formatDate(end)}` : 'all-time'
    const baseName = sanitize(`${sourceBase}-${task.conversationName}-${range}`)
    this.writeArtifact(taskId, `${baseName}-report.json`, reportJson)
    this.writeArtifact(taskId, `${baseName}-report.md`, reportMarkdown)
  }

  private logTask(
    taskId: number,
    stage: string,
    level: 'INFO' | 'WARN' | 'ERROR',
    event: string,
    data?: unknown,
  ) {
    this.storage?.appendTaskLog(taskId, stage, level, event, data)
  }

  private getMessages(taskId: number): ChatMessage[] {
    const task = this.database.getAnalysisTasks().find((item) => item.id === taskId)
    if (!task) return []
    const messages: ChatMessage[] = []
    let offset = 0
    while (true) {
      const page = this.database.getMessages({
        conversationId: task.conversationId,
        startTime: task.startTime ?? undefined,
        endTime: task.endTime ?? undefined,
        limit: 200,
        offset,
      })
      if (page.length === 0) break
      messages.push(...page)
      offset += page.length
      if (page.length < 200) break
    }
    return messages
  }

  private normalizeBatch(
    parsed: Record<string, unknown>,
    batch: AnalysisBatch,
  ): { extractions: AnalysisExtraction[]; batchSummary: string } {
    const validIds = new Set(batch.messages.map((message) => message.id))
    const extractions: AnalysisExtraction[] = []
    const categories: Array<[string, AnalysisExtraction['category']]> = [
      ['events', 'event'],
      ['agreements', 'agreement'],
      ['preferences', 'preference'],
      ['todos', 'todo'],
      ['topics', 'topic'],
      ['highlights', 'highlight'],
      ['conflicts', 'conflict'],
    ]
    for (const [key, category] of categories) {
      if (!Array.isArray(parsed[key])) continue
      for (const raw of parsed[key]) {
        if (typeof raw !== 'object' || raw === null) continue
        const item = validateExtraction({ ...raw as Record<string, unknown>, category }, validIds)
        if (item) extractions.push(item)
      }
    }
    return {
      extractions,
      batchSummary: typeof parsed.batchSummary === 'string' ? parsed.batchSummary : '',
    }
  }

  private async extractBatch(
    provider: OpenAiCompatibleProvider,
    batch: AnalysisBatch,
  ): Promise<{ parsed: Record<string, unknown>; rawResponse: string; inputTokens: number; outputTokens: number; tokenUsageSource: 'reported' | 'estimated' }> {
    const core = batch.messages.map((message) => JSON.stringify({
      id: message.id,
      sender: message.senderName,
      timestamp: message.timestamp,
      text: message.content,
      type: message.type,
      isSelf: message.isSelf,
    }))
    const context = batch.contextMessages.map((message) => JSON.stringify({
      id: message.id,
      contextOnly: true,
      sender: message.senderName,
      timestamp: message.timestamp,
      text: message.content,
      type: message.type,
    }))
    const prompt = `批次综合提取请求

批次 ID：
"${batch.batchId}"

重叠上下文（contextOnly=true，不能作为证据）：
${context.join('\n') || '[]'}

核心消息（唯一允许作为证据的消息）：
${core.join('\n') || '[]'}

请严格返回以下 JSON 结构：
{
  "batchId": "${batch.batchId}",
  "events": [],
  "agreements": [],
  "preferences": [],
  "todos": [],
  "topics": [],
  "highlights": [],
  "conflicts": [],
  "batchSummary": ""
}

每条记录使用以下结构：
{
  "id": "string",
  "title": "string",
  "summary": "string",
  "persons": ["string"],
  "discussionTime": 0,
  "plannedTime": 0,
  "occurredTime": 0,
  "importance": 3,
  "confidence": 0.8,
  "evidenceMessageIds": ["核心消息中的原始ID"]
}

只返回 JSON，不要 Markdown、代码围栏、推理过程或说明。未知值使用 null 或 "unknown"。`

    const result = await provider.chat(
      ANALYSIS_PROMPTS.batchExtraction.system,
      prompt,
    )
    try {
      return {
        parsed: jsonFromContent(result.content),
        rawResponse: result.content,
        inputTokens: result.inputTokens,
        outputTokens: result.outputTokens,
        tokenUsageSource: result.tokenUsageSource,
      }
    } catch {
      const repair = await provider.chat(
        '你是一名 JSON 格式修复助手，只返回一个有效 JSON 对象。',
        `目标批次 ID："${batch.batchId}"
请将以下源文本转换为指定的顶层 JSON 结构：
{"batchId":"${batch.batchId}","events":[],"agreements":[],"preferences":[],"todos":[],"topics":[],"highlights":[],"conflicts":[],"batchSummary":""}

源文本：
${result.content}

只返回 JSON。只保留有证据的事实，并使用核心消息中的精确原始 ID。`,
      )
      try {
        return {
          parsed: jsonFromContent(repair.content),
          rawResponse: result.content,
          inputTokens: result.inputTokens + repair.inputTokens,
          outputTokens: result.outputTokens + repair.outputTokens,
          tokenUsageSource: result.tokenUsageSource === 'reported' || repair.tokenUsageSource === 'reported'
            ? 'reported'
            : 'estimated',
        }
      } catch {
        throw new InvalidAiJsonError(
          'AI 返回不是有效 JSON，已尝试修复但仍无法解析',
          result.content,
        )
      }
    }
  }

  async rerunFromMerge(taskId: number, settings: AiSettings) {
    const task = this.database.getAnalysisTasks().find((item) => item.id === taskId)
    if (!task) throw new Error('分析任务不存在')
    let currentStage = 'merge'
    this.logTask(taskId, 'task', 'INFO', 'TASK_STARTED', {
      taskId,
      mode: 'rerun-from-merge',
      model: settings.model,
    })

    try {
      const messages = this.getMessages(taskId)
      const batchRecords = this.database.getAnalysisBatches(taskId)
        .filter((batch) => batch.status === 'completed' && batch.structuredResult)
      if (batchRecords.length === 0) throw new Error('该任务没有可复用的分批结果')

      const extractions: AnalysisExtraction[] = []
      const batchSummaries: string[] = []
      for (const batch of batchRecords) {
        const parsed = JSON.parse(batch.structuredResult!) as Record<string, unknown>
        const validIds = new Set(messages.map((message) => message.id))
        if (Array.isArray(parsed.extractions)) {
          extractions.push(...parsed.extractions
            .map((item) => validateExtraction(item, validIds))
            .filter((item): item is AnalysisExtraction => item !== null))
        }
        if (typeof parsed.batchSummary === 'string') batchSummaries.push(parsed.batchSummary)
      }

      const merged = mergeExtractions(extractions)
      this.logTask(taskId, 'merge', 'INFO', 'MERGE_STARTED', {
        mode: 'rerun-from-merge',
        batchCount: batchRecords.length,
        extractionCount: extractions.length,
        deterministicMergedCount: merged.length,
      })
      this.database.updateAnalysisTask(taskId, { status: 'running', completedBatches: batchRecords.length, progress: 75, error: null })
      this.webContents.send('analysis:progress', {
        taskId,
        progress: 75,
        stage: 'merge',
        stageProgress: 100,
        phase: 'merge',
        completedBatches: batchRecords.length,
        totalBatches: batchRecords.length,
      })
      this.writeArtifact(taskId, 'merged-records.json', JSON.stringify(merged, null, 2))
      this.logTask(taskId, 'merge', 'INFO', 'MERGE_COMPLETED', {
        batchCount: batchRecords.length,
        mergedRecordCount: merged.length,
      })

      const messageStats = {
        total: messages.length,
        outgoing: messages.filter((message) => message.isSelf).length,
        incoming: messages.filter((message) => !message.isSelf).length,
        startTime: messages[0]?.timestamp ?? null,
        endTime: messages[messages.length - 1]?.timestamp ?? null,
      }
      currentStage = 'report'
      this.database.updateAnalysisTask(taskId, { progress: 95 })
      this.webContents.send('analysis:progress', { taskId, progress: 95, stage: 'report', stageProgress: 50, phase: 'report', completedBatches: batchRecords.length, totalBatches: batchRecords.length })
      const deterministic = buildDeterministicAnalysis(merged, messageStats)
      const fillCategory = (category: AnalysisExtraction['category']) => merged.filter((item) => item.category === category).map((item) => ({ ...item }))
      const countSummary = `共归并 ${merged.length} 条结构化事实；${deterministic.statistics.categorySummary}；${deterministic.statistics.statusSummary}`
      const structured: Record<string, unknown> = {
        overview: `本次归并共覆盖 ${merged.length} 条结构化事实。`,
        events: fillCategory('event'),
        agreements: fillCategory('agreement'),
        todos: fillCategory('todo'),
        preferences: fillCategory('preference'),
        topics: fillCategory('topic'),
        highlights: fillCategory('highlight'),
        conflicts: fillCategory('conflict'),
        timeline: deterministic.timeline,
        timelines: deterministic.timelines,
        statistics: deterministic.statistics,
        summary: `${countSummary}。`,
      }
      this.writeArtifact(taskId, 'report.json', JSON.stringify(structured, null, 2))
      const rerunReportJson = JSON.stringify(structured, null, 2)
      this.logTask(taskId, 'report', 'INFO', 'REPORT_GENERATION_COMPLETED', {
        batchCount: batchRecords.length,
        extractionCount: extractions.length,
        mergedRecordCount: merged.length,
      })

      const summary = typeof structured.summary === 'string' ? structured.summary : '暂无综合总结'
      const content = `# 聊天总结报告\n\n## 综合总结\n\n${summary}\n\n## 基本统计\n\n${JSON.stringify(messageStats, null, 2)}\n\n## 结构化结果\n\n${JSON.stringify(structured, null, 2)}`
      this.writeArtifact(taskId, 'report.md', content)
      this.writeNamedReportArtifacts(taskId, task, rerunReportJson, content)
      const report = this.database.saveAnalysisReport({
        ...task,
        status: 'completed',
        progress: 100,
      }, content, {
        ...structured,
        promptVersions: {
          itemMerging: ANALYSIS_PROMPTS.itemMerging.version,
          globalAnalysis: ANALYSIS_PROMPTS.globalAnalysis.version,
          reportGeneration: ANALYSIS_PROMPTS.reportGeneration.version,
        },
      })
      this.database.updateAnalysisTask(taskId, {
        status: 'completed',
        progress: 100,
        completedBatches: batchRecords.length,
        error: null,
      })
      this.webContents.send('analysis:progress', {
        taskId,
        progress: 100,
        stage: 'report',
        stageProgress: 100,
        completedBatches: batchRecords.length,
        totalBatches: batchRecords.length,
        phase: 'completed',
        reportId: report.id,
      })
      this.logTask(taskId, 'task', 'INFO', 'TASK_COMPLETED', {
        mode: 'rerun-from-merge',
        batchCount: batchRecords.length,
        reportId: report.id,
      })
      return report
    } catch (error) {
      const message = error instanceof Error ? error.message : '从结果归并重新执行失败'
      this.database.updateAnalysisTask(taskId, { status: 'failed', error: message })
      this.logTask(taskId, currentStage, 'ERROR', 'TASK_FAILED', { error: message, stage: currentStage })
      this.webContents.send('analysis:progress', {
        taskId,
        progress: 95,
        stage: currentStage,
        stageProgress: 0,
        phase: 'failed',
        error: message,
      })
      throw error
    }
  }

  async runTask(taskId: number, settings: AiSettings) {
    const task = this.database.getAnalysisTasks().find((item) => item.id === taskId)
    if (!task) throw new Error('分析任务不存在')
    let currentStage = 'preprocess'
    this.logTask(taskId, 'task', 'INFO', 'TASK_STARTED', {
      taskId,
      conversationId: task.conversationId,
      conversationName: task.conversationName,
      startTime: task.startTime,
      endTime: task.endTime,
      model: settings.model,
      promptVersion: task.promptVersion,
      totalMessages: task.totalMessages,
    })
    const provider = new OpenAiCompatibleProvider(settings, (event) => {
      this.storage?.appendTaskLogRecord(
        taskId,
        currentStage,
        event.phase === 'error' || event.phase === 'empty' ? 'ERROR' : 'INFO',
        event.phase === 'request'
          ? 'AI_REQUEST_DETAIL'
          : event.phase === 'empty'
            ? 'AI_EMPTY_RESPONSE'
            : event.phase === 'error'
              ? 'AI_ERROR_DETAIL'
              : 'AI_HTTP_RESPONSE_DETAIL',
        event,
      )
    })
    this.database.updateAnalysisTask(taskId, { status: 'running', error: null })

    try {
      const messages = this.getMessages(taskId)
      if (messages.length === 0) throw new Error('所选时间范围内没有聊天消息')

      const batchTargetTokens = Math.max(1000, Math.min(settings.batchTargetTokens || 8000, 10000))
      const batches = preprocessMessages(messages, batchTargetTokens, 5)
      currentStage = 'extract'
      this.logTask(taskId, 'preprocess', 'INFO', 'PREPROCESS_COMPLETED', {
        messageCount: messages.length,
        batchCount: batches.length,
        targetTokens: batchTargetTokens,
        overlapMessages: 5,
      })
      this.webContents.send('analysis:progress', {
        taskId,
        progress: 5,
        stage: 'preprocess',
        stageProgress: 100,
        phase: 'preprocess',
        messageCount: messages.length,
        batchCount: batches.length,
      })
      this.database.updateAnalysisTask(taskId, {
        completedBatches: 0,
        progress: 0,
      })

      const extractions: AnalysisExtraction[] = []
      const batchSummaries: string[] = []

      for (let index = 0; index < batches.length; index += 1) {
        if (!this.database.getAnalysisTasks().some((item) => item.id === taskId)) {
          throw new Error('分析任务已删除')
        }
        const batch = batches[index]
        const batchIndex = index + 1
        this.database.createOrResetAnalysisBatch(
          taskId,
          batchIndex,
          batch.batchId,
          batch.startMessageId,
          batch.endMessageId,
          batch.contextOnlyMessageIds,
        )

        const existing = this.database.getAnalysisBatch(taskId, batchIndex)
        if (existing?.status === 'completed' && existing.structuredResult) {
          this.database.updateAnalysisBatch(taskId, batchIndex, { status: 'completed', error: null })
          const parsed = JSON.parse(existing.structuredResult) as Record<string, unknown>
          const validIds = new Set(batch.messages.map((message) => message.id))
          const reused = Array.isArray(parsed.extractions)
            ? parsed.extractions
                .map((item) => validateExtraction(item, validIds))
                .filter((item): item is AnalysisExtraction => item !== null)
            : []
          extractions.push(...reused)
          batchSummaries.push(typeof parsed.batchSummary === 'string' ? parsed.batchSummary : '')
          this.database.updateAnalysisTask(taskId, {
            completedBatches: index + 1,
            progress: Math.round(((index + 1) / batches.length) * 70),
            inputTokens: existing.inputTokens,
            outputTokens: existing.outputTokens,
          })
          this.webContents.send('analysis:progress', {
            taskId,
            progress: Math.round(((index + 1) / batches.length) * 70),
            stage: 'extract',
            stageProgress: index + 1,
            stageTotal: batches.length,
            completedBatches: index + 1,
            totalBatches: batches.length,
            phase: 'extract',
          })
          continue
        }

        this.database.updateAnalysisBatch(taskId, batchIndex, { status: 'running', error: null })
        this.logTask(taskId, 'extract', 'INFO', 'BATCH_STARTED', {
          batchIndex,
          batchId: batch.batchId,
          startMessageId: batch.startMessageId,
          endMessageId: batch.endMessageId,
          coreMessageCount: batch.messages.length,
          contextOnlyMessageIds: batch.contextOnlyMessageIds,
          estimatedTokens: batch.estimatedTokens,
        })
        let lastError: Error | null = null
        for (let retry = 0; retry <= 2; retry += 1) {
          try {
            const result = await this.extractBatch(provider, batch)
            this.database.updateAnalysisBatch(taskId, batchIndex, {
              rawResponse: result.rawResponse,
            })
            const normalized = this.normalizeBatch(result.parsed, batch)
            const structuredResult = JSON.stringify({
              batchId: batch.batchId,
              extractions: normalized.extractions,
              batchSummary: normalized.batchSummary,
            })
            this.writeArtifact(taskId, `batch-${batchIndex}-raw.txt`, result.rawResponse)
            this.writeArtifact(taskId, `batch-${batchIndex}-structured.json`, JSON.stringify(JSON.parse(structuredResult), null, 2))
            this.logTask(taskId, 'extract', 'INFO', 'BATCH_COMPLETED', {
              batchIndex,
              batchId: batch.batchId,
              inputTokens: result.inputTokens,
              outputTokens: result.outputTokens,
              tokenUsageSource: result.tokenUsageSource,
            })
            this.database.updateAnalysisBatch(taskId, batchIndex, {
              status: 'completed',
              rawResponse: result.rawResponse,
              structuredResult,
              inputTokens: result.inputTokens,
              outputTokens: result.outputTokens,
              error: null,
            })
            this.database.updateAnalysisTask(taskId, {
              inputTokens: result.inputTokens,
              outputTokens: result.outputTokens,
              tokenUsageSource: result.tokenUsageSource,
            })
            for (const extraction of normalized.extractions) {
              this.database.saveAnalysisExtraction(taskId, batchIndex, extraction)
            }
            extractions.push(...normalized.extractions)
            batchSummaries.push(normalized.batchSummary)
            lastError = null
            break
          } catch (error) {
            lastError = error instanceof Error ? error : new Error('批次分析失败')
            this.storage?.appendTaskLog(
              taskId,
              'extract',
              'ERROR',
              'BATCH_RETRY_FAILED',
              {
                batchIndex,
                batchId: batch.batchId,
                retry: retry + 1,
                error: lastError.message,
                maxTokens: settings.maxTokens,
                batchTargetTokens: settings.batchTargetTokens,
              },
            )
            this.logTask(taskId, 'extract', 'ERROR', 'BATCH_RETRY_FAILED', {
              batchIndex,
              batchId: batch.batchId,
              retry: retry + 1,
              error: lastError.message,
              rawResponse: error instanceof InvalidAiJsonError ? error.rawResponse : undefined,
            })
            this.database.updateAnalysisBatch(taskId, batchIndex, {
              status: 'failed',
              error: lastError.message,
              rawResponse: error instanceof InvalidAiJsonError ? error.rawResponse : undefined,
            })
            if (retry < 2) await sleep(1000 * (retry + 1))
          }
        }
        if (lastError) throw lastError

        const completed = index + 1
        const progress = Math.round((completed / batches.length) * 70)
        this.database.updateAnalysisTask(taskId, {
          completedBatches: completed,
          progress,
        })
        this.webContents.send('analysis:progress', {
          taskId,
          progress,
          stage: 'extract',
          stageProgress: completed,
          stageTotal: batches.length,
          completedBatches: completed,
          totalBatches: batches.length,
          phase: 'extract',
        })
      }

      const mergedDeterministic = mergeExtractions(extractions)
      currentStage = 'merge'
      this.logTask(taskId, 'merge', 'INFO', 'MERGE_STARTED', {
        extractionCount: extractions.length,
        deterministicMergedCount: mergedDeterministic.length,
      })
      if (!this.database.getAnalysisTasks().some((item) => item.id === taskId)) {
        throw new Error('分析任务已删除')
      }
      this.webContents.send('analysis:progress', {
        taskId,
        progress: 75,
        stage: 'merge',
        stageProgress: 100,
        phase: 'merge',
        completedBatches: batches.length,
        totalBatches: batches.length,
      })

      // Cross-batch merging is deterministic. AI merging is not used here because
      // it could invent records or discard evidence, and would make reruns unstable.
      const merged = mergedDeterministic
      this.logTask(taskId, 'merge', 'INFO', 'AI_MERGE_SKIPPED', {
        reason: 'deterministic-merge-authoritative',
        mergedRecordCount: merged.length,
      })

      this.writeArtifact(taskId, 'merged-records.json', JSON.stringify(merged, null, 2))
      this.logTask(taskId, 'merge', 'INFO', 'MERGE_COMPLETED', {
        mergedRecordCount: merged.length,
      })
      const messageStats = {
        total: messages.length,
        outgoing: messages.filter((message) => message.isSelf).length,
        incoming: messages.filter((message) => !message.isSelf).length,
        startTime: messages[0]?.timestamp ?? null,
        endTime: messages[messages.length - 1]?.timestamp ?? null,
      }
      currentStage = 'global'
      this.logTask(taskId, 'global', 'INFO', 'GLOBAL_ANALYSIS_STARTED', messageStats)
      if (!this.database.getAnalysisTasks().some((item) => item.id === taskId)) {
        throw new Error('分析任务已删除')
      }

      this.webContents.send('analysis:progress', {
        taskId,
        progress: 85,
        stage: 'global',
        stageProgress: 100,
        phase: 'global',
        completedBatches: batches.length,
        totalBatches: batches.length,
      })
      const globalResult = await provider.chat(
        ANALYSIS_PROMPTS.globalAnalysis.system,
        `全局综合分析请求

程序统计数据（不得修改或估算）：
${JSON.stringify(messageStats)}

归并后的结构化记录：
${JSON.stringify(merged)}

批次摘要：
${batchSummaries.join('\n')}

请严格返回：
{
"overview":"",
"timeline":[],
"topics":[],
"personChanges":[],
"statistics":{},
"timelines":{}
}

只返回 JSON。`,
      )
      this.database.updateAnalysisTask(taskId, {
        inputTokens: globalResult.inputTokens,
        outputTokens: globalResult.outputTokens,
        tokenUsageSource: globalResult.tokenUsageSource,
      })
      const globalStructured = jsonFromContent(globalResult.content)
      this.writeArtifact(taskId, 'global-analysis-raw.txt', globalResult.content)
      this.writeArtifact(taskId, 'global-analysis.json', JSON.stringify(globalStructured, null, 2))
      this.logTask(taskId, 'global', 'INFO', 'GLOBAL_ANALYSIS_COMPLETED', {
        outputKeys: Object.keys(globalStructured),
        inputTokens: globalResult.inputTokens,
        outputTokens: globalResult.outputTokens,
        tokenUsageSource: globalResult.tokenUsageSource,
      })
      if (!this.database.getAnalysisTasks().some((item) => item.id === taskId)) {
        throw new Error('分析任务已删除')
      }

      this.webContents.send('analysis:progress', {
        taskId,
        progress: 95,
        stage: 'report',
        stageProgress: 50,
        phase: 'report',
      })
      const reportResult = await provider.chat(
        ANALYSIS_PROMPTS.reportGeneration.system,
        `报告生成请求

程序统计数据：
${JSON.stringify(messageStats)}

全局分析结果：
${JSON.stringify(globalStructured)}

归并后的结构化记录：
${JSON.stringify(merged)}

请严格返回：
{
"overview":"",
"events":[],
"agreements":[],
"todos":[],
"preferences":[],
"topics":[],
"highlights":[],
"conflicts":[],
"timeline":[],
"summary":""
}

只返回 JSON，并尽量保留 evidenceMessageIds。`,
      )
      this.database.updateAnalysisTask(taskId, {
        inputTokens: reportResult.inputTokens,
        outputTokens: reportResult.outputTokens,
        tokenUsageSource: reportResult.tokenUsageSource,
      })
      const structured = jsonFromContent(reportResult.content)
      const deterministic = buildDeterministicAnalysis(merged, messageStats)
      const fillCategory = (category: AnalysisExtraction['category']) => merged
        .filter((item) => item.category === category)
        .map((item) => ({ ...item }))
      structured.events = fillCategory('event')
      structured.agreements = fillCategory('agreement')
      structured.todos = fillCategory('todo')
      structured.preferences = fillCategory('preference')
      structured.topics = fillCategory('topic')
      structured.highlights = fillCategory('highlight')
      structured.conflicts = fillCategory('conflict')
      structured.timelines = deterministic.timelines
      structured.timeline = deterministic.timeline
      structured.statistics = deterministic.statistics
      const aiSummary = typeof structured.summary === 'string' ? structured.summary.trim() : ''
      const countSummary = [
        `共归并 ${merged.length} 条结构化事实`,
        deterministic.statistics.categorySummary,
        deterministic.statistics.statusSummary,
      ].filter(Boolean).join('；')
      structured.summary = aiSummary
        ? `${countSummary}。${aiSummary}`
        : `${countSummary}。`
      this.writeArtifact(taskId, 'report-raw.txt', reportResult.content)
      const reportJson = JSON.stringify(structured, null, 2)
      this.writeArtifact(taskId, 'report.json', reportJson)
      this.logTask(taskId, 'report', 'INFO', 'REPORT_GENERATION_COMPLETED', {
        outputKeys: Object.keys(structured),
        inputTokens: reportResult.inputTokens,
        outputTokens: reportResult.outputTokens,
        tokenUsageSource: reportResult.tokenUsageSource,
      })
      const summary = typeof structured.summary === 'string'
        ? structured.summary
        : typeof structured.overview === 'string'
          ? structured.overview
          : '暂无综合总结'
      const content = `# 聊天总结报告\n\n## 综合总结\n\n${summary}\n\n## 基本统计\n\n${JSON.stringify(messageStats, null, 2)}\n\n## 结构化结果\n\n${JSON.stringify(structured, null, 2)}`
      this.writeArtifact(taskId, 'report.md', content)
      this.writeNamedReportArtifacts(taskId, task, reportJson, content)
      const report = this.database.saveAnalysisReport({
        ...task,
        status: 'completed',
        progress: 100,
      }, content, {
        ...structured,
        promptVersions: {
          batchExtraction: ANALYSIS_PROMPTS.batchExtraction.version,
          itemMerging: ANALYSIS_PROMPTS.itemMerging.version,
          globalAnalysis: ANALYSIS_PROMPTS.globalAnalysis.version,
          reportGeneration: ANALYSIS_PROMPTS.reportGeneration.version,
        },
      })
      this.storage?.appendLog('INFO', 'AI 分析任务完成', {
        taskId,
        reportId: report.id,
        batches: batches.length,
      })
      this.logTask(taskId, 'task', 'INFO', 'TASK_COMPLETED', {
        reportId: report.id,
        batchCount: batches.length,
      })

      this.database.updateAnalysisTask(taskId, {
        status: 'completed',
        progress: 100,
        completedBatches: batches.length,
        error: null,
      })
      this.webContents.send('analysis:progress', {
        taskId,
        progress: 100,
        stage: 'report',
        stageProgress: 100,
        completedBatches: batches.length,
        totalBatches: batches.length,
        phase: 'completed',
        reportId: report.id,
      })
      return report
    } catch (error) {
      const message = error instanceof Error ? error.message : 'AI 分析失败'
      this.writeArtifact(taskId, 'task-error.txt', message)
      this.logTask(taskId, currentStage, 'ERROR', 'TASK_FAILED', {
        error: message,
        stage: currentStage,
      })
      this.storage?.appendLog('ERROR', 'AI 分析任务失败', {
        taskId,
        stage: currentStage,
        error: message,
      })
      this.database.updateAnalysisTask(taskId, {
        status: 'failed',
        error: message,
      })
      this.webContents.send('analysis:progress', {
        taskId,
        progress: 0,
        stage: currentStage,
        stageProgress: 0,
        phase: 'failed',
        error: message,
      })
      throw error
    }
  }
}
