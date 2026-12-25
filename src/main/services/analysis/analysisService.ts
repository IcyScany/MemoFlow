import type { WebContents } from 'electron'
import type { AnalysisExtraction, ChatMessage } from '../../../shared/types'
import { DatabaseService } from '../database/database.js'
import { OpenAiCompatibleProvider, type AiSettings } from '../ai/provider.js'
import { ANALYSIS_PROMPTS } from './prompts.js'
import { preprocessMessages, type AnalysisBatch } from './preprocessor.js'
import { validateExtraction } from './validator.js'

function jsonFromContent(content: string): Record<string, unknown> {
  const cleaned = content
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
  return JSON.parse(cleaned) as Record<string, unknown>
}

function sleep(milliseconds: number) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

function mergeKey(item: AnalysisExtraction): string {
  const person = (item.persons ?? []).sort().join('|').toLowerCase()
  const title = item.title
    .toLowerCase()
    .replace(/[^\p{Letter}\p{Number}]+/gu, '')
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
  }
  return Array.from(merged.values())
}

export class AnalysisService {
  constructor(private database: DatabaseService, private webContents: WebContents) {}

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
  ): Promise<{ parsed: Record<string, unknown>; inputTokens: number; outputTokens: number }> {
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
    const prompt = `只分析核心消息，重叠上下文仅用于理解，不得作为独立提取证据。
所有 evidenceMessageIds 都只能来自核心消息 ID。
返回 JSON 对象：
{
  "batchId":"${batch.batchId}",
  "events":[{"id":"可选唯一ID","title":"","summary":"","persons":[],"discussionTime":可选Unix秒,"occurredTime":可选Unix秒,"importance":1-5,"confidence":0-1,"evidenceMessageIds":[]}],
  "agreements":[{"title":"","summary":"","persons":[],"discussionTime":可选Unix秒,"plannedTime":可选Unix秒,"status":"proposed|planned|in_progress|completed|cancelled|unknown","importance":1-5,"confidence":0-1,"evidenceMessageIds":[]}],
  "preferences":[{"title":"","summary":"","persons":[],"importance":1-5,"confidence":0-1,"evidenceMessageIds":[]}],
  "todos":[{"title":"","summary":"","persons":[],"plannedTime":可选Unix秒,"status":"proposed|planned|in_progress|completed|cancelled|unknown","importance":1-5,"confidence":0-1,"evidenceMessageIds":[]}],
  "topics":[{"title":"","summary":"","persons":[],"importance":1-5,"confidence":0-1,"evidenceMessageIds":[]}],
  "highlights":[{"title":"","summary":"","persons":[],"discussionTime":可选Unix秒,"importance":1-5,"confidence":0-1,"evidenceMessageIds":[]}],
  "batchSummary":""
}

重叠上下文：
${context.join('\n')}

核心消息：
${core.join('\n')}`

    const result = await provider.chat(
      ANALYSIS_PROMPTS.batchExtraction.system,
      prompt,
    )
    return {
      parsed: jsonFromContent(result.content),
      inputTokens: result.inputTokens,
      outputTokens: result.outputTokens,
    }
  }

  async runTask(taskId: number, settings: AiSettings) {
    const task = this.database.getAnalysisTasks().find((item) => item.id === taskId)
    if (!task) throw new Error('分析任务不存在')
    const provider = new OpenAiCompatibleProvider(settings)
    this.database.updateAnalysisTask(taskId, { status: 'running', error: undefined })

    try {
      const messages = this.getMessages(taskId)
      if (messages.length === 0) throw new Error('所选时间范围内没有聊天消息')

      const batches = preprocessMessages(messages, 8000, 5)
      this.database.updateAnalysisTask(taskId, {
        completedBatches: 0,
        progress: 0,
      })

      const extractions: AnalysisExtraction[] = []
      const batchSummaries: string[] = []

      for (let index = 0; index < batches.length; index += 1) {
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
          continue
        }

        this.database.updateAnalysisBatch(taskId, batchIndex, { status: 'running', error: undefined })
        let lastError: Error | null = null
        for (let retry = 0; retry <= 2; retry += 1) {
          try {
            const result = await this.extractBatch(provider, batch)
            const normalized = this.normalizeBatch(result.parsed, batch)
            const structuredResult = JSON.stringify({
              batchId: batch.batchId,
              extractions: normalized.extractions,
              batchSummary: normalized.batchSummary,
            })
            this.database.updateAnalysisBatch(taskId, batchIndex, {
              status: 'completed',
              rawResponse: JSON.stringify(result.parsed),
              structuredResult,
              inputTokens: result.inputTokens,
              outputTokens: result.outputTokens,
            })
            this.database.updateAnalysisTask(taskId, {
              inputTokens: result.inputTokens,
              outputTokens: result.outputTokens,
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
            this.database.updateAnalysisBatch(taskId, batchIndex, {
              status: 'failed',
              error: lastError.message,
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
          completedBatches: completed,
          totalBatches: batches.length,
          phase: 'extract',
        })
      }

      const mergedDeterministic = mergeExtractions(extractions)
      this.webContents.send('analysis:progress', {
        taskId,
        progress: 75,
        completedBatches: batches.length,
        totalBatches: batches.length,
        phase: 'merge',
      })

      let merged = mergedDeterministic
      if (merged.length > 1) {
        try {
          const mergeResult = await provider.chat(
            ANALYSIS_PROMPTS.itemMerging.system,
            `判断以下提取结果哪些属于同一事实，并返回 JSON：
{"items":[
  {"id":"可选","title":"","category":"event|agreement|preference|todo|topic|highlight","summary":"","persons":[],"evidenceMessageIds":[],"status":"unknown","importance":1-5,"confidence":0-1,"discussionTime":null,"plannedTime":null,"occurredTime":null}
]}
提取结果：
${JSON.stringify(mergedDeterministic)}

批次摘要：
${batchSummaries.join('\n')}`,
          )
          const parsed = jsonFromContent(mergeResult.content)
          if (Array.isArray(parsed.items)) {
            const validIds = new Set(messages.map((message) => message.id))
            const aiItems = parsed.items
              .map((item) => validateExtraction(item, validIds))
              .filter((item): item is AnalysisExtraction => item !== null)
            if (aiItems.length > 0) merged = mergeExtractions(aiItems)
          }
          this.database.updateAnalysisTask(taskId, {
            inputTokens: mergeResult.inputTokens,
            outputTokens: mergeResult.outputTokens,
          })
        } catch {
          merged = mergedDeterministic
        }
      }

      const messageStats = {
        total: messages.length,
        outgoing: messages.filter((message) => message.isSelf).length,
        incoming: messages.filter((message) => !message.isSelf).length,
        startTime: messages[0]?.timestamp ?? null,
        endTime: messages[messages.length - 1]?.timestamp ?? null,
      }

      this.webContents.send('analysis:progress', {
        taskId,
        progress: 85,
        completedBatches: batches.length,
        totalBatches: batches.length,
        phase: 'global',
      })
      const globalResult = await provider.chat(
        ANALYSIS_PROMPTS.globalAnalysis.system,
        `对整个时间范围进行全局综合分析，只返回 JSON。
统计数据由程序提供，不得改写：
${JSON.stringify(messageStats)}

归并后的结构化结果：
${JSON.stringify(merged)}

批次摘要：
${batchSummaries.join('\n')}

返回：
{
"overview":"全年概览",
"timeline":[{"title":"","summary":"","time":可选Unix秒,"evidenceMessageIds":[]}],
"topics":[{"title":"","summary":"","evidenceMessageIds":[]}],
"personChanges":[{"person":"","summary":"","evidenceMessageIds":[]}]
}`,
      )
      this.database.updateAnalysisTask(taskId, {
        inputTokens: globalResult.inputTokens,
        outputTokens: globalResult.outputTokens,
      })
      const globalStructured = jsonFromContent(globalResult.content)

      const reportResult = await provider.chat(
        ANALYSIS_PROMPTS.reportGeneration.system,
        `生成最终结构化报告，只返回有效 JSON。
报告必须包含：overview、events、agreements、todos、preferences、topics、highlights、timeline、summary。
保留 evidenceMessageIds。

基本统计：
${JSON.stringify(messageStats)}

全局分析：
${JSON.stringify(globalStructured)}

归并结果：
${JSON.stringify(merged)}`,
      )
      this.database.updateAnalysisTask(taskId, {
        inputTokens: reportResult.inputTokens,
        outputTokens: reportResult.outputTokens,
      })
      const structured = jsonFromContent(reportResult.content)
      const summary = typeof structured.summary === 'string'
        ? structured.summary
        : typeof structured.overview === 'string'
          ? structured.overview
          : '暂无综合总结'
      const content = `# 聊天总结报告\n\n## 综合总结\n\n${summary}\n\n## 基本统计\n\n${JSON.stringify(messageStats, null, 2)}\n\n## 结构化结果\n\n${JSON.stringify(structured, null, 2)}`
      const report = this.database.saveAnalysisReport({
        ...task,
        status: 'completed',
        progress: 100,
      }, content, {
        ...structured,
        statistics: messageStats,
        promptVersions: {
          batchExtraction: ANALYSIS_PROMPTS.batchExtraction.version,
          itemMerging: ANALYSIS_PROMPTS.itemMerging.version,
          globalAnalysis: ANALYSIS_PROMPTS.globalAnalysis.version,
          reportGeneration: ANALYSIS_PROMPTS.reportGeneration.version,
        },
      })

      this.database.updateAnalysisTask(taskId, {
        status: 'completed',
        progress: 100,
        completedBatches: batches.length,
        error: undefined,
      })
      this.webContents.send('analysis:progress', {
        taskId,
        progress: 100,
        completedBatches: batches.length,
        totalBatches: batches.length,
        phase: 'completed',
        reportId: report.id,
      })
      return report
    } catch (error) {
      const message = error instanceof Error ? error.message : 'AI 分析失败'
      this.database.updateAnalysisTask(taskId, {
        status: 'failed',
        error: message,
      })
      this.webContents.send('analysis:progress', {
        taskId,
        progress: 0,
        phase: 'failed',
        error: message,
      })
      throw error
    }
  }
}
