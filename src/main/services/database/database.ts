import Database from 'better-sqlite3'
import { app } from 'electron'
import path from 'node:path'
import fs from 'node:fs'
import type {
  AnalysisExtraction,
  AnalysisReport,
  AnalysisTask,
  AnalysisBatchRecord,
  ChatConversation,
  ChatMessage,
  ImportSummary,
  MessageFilter,
} from '../../../shared/types'

export class DatabaseService {
  private db: Database.Database

  constructor(databaseDirectory?: string) {
    const directory = databaseDirectory ?? app.getPath('userData')
    fs.mkdirSync(directory, { recursive: true })
    const databasePath = path.join(directory, 'memoflow.sqlite')
    const legacyDatabasePath = path.join(app.getPath('userData'), 'memoflow.sqlite')
    if (databasePath !== legacyDatabasePath && !fs.existsSync(databasePath) && fs.existsSync(legacyDatabasePath)) {
      fs.copyFileSync(legacyDatabasePath, databasePath)
    }
    this.db = new Database(databasePath)
    this.db.pragma('journal_mode = WAL')
    this.db.pragma('foreign_keys = ON')
    this.init()
  }

  private init() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS imports (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        file_name TEXT NOT NULL,
        file_path TEXT NOT NULL,
        conversation_count INTEGER NOT NULL DEFAULT 0,
        message_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS conversations (
        id TEXT PRIMARY KEY,
        import_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        type TEXT NOT NULL,
        source TEXT NOT NULL,
        message_count INTEGER NOT NULL DEFAULT 0,
        start_time INTEGER,
        end_time INTEGER,
        FOREIGN KEY(import_id) REFERENCES imports(id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        import_id INTEGER NOT NULL,
        conversation_id TEXT NOT NULL,
        sender_id TEXT NOT NULL,
        sender_name TEXT NOT NULL,
        content TEXT NOT NULL,
        timestamp INTEGER NOT NULL,
        type TEXT NOT NULL,
        is_self INTEGER NOT NULL,
        raw_json TEXT,
        FOREIGN KEY(import_id) REFERENCES imports(id) ON DELETE CASCADE,
        FOREIGN KEY(conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_messages_conversation_time
        ON messages(conversation_id, timestamp);
      CREATE TABLE IF NOT EXISTS analysis_tasks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        conversation_id TEXT NOT NULL,
        conversation_name TEXT NOT NULL,
        start_time INTEGER,
        end_time INTEGER,
        status TEXT NOT NULL,
        progress INTEGER NOT NULL DEFAULT 0,
        total_batches INTEGER NOT NULL DEFAULT 0,
        completed_batches INTEGER NOT NULL DEFAULT 0,
        error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS analysis_extractions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        task_id INTEGER NOT NULL,
        batch_index INTEGER NOT NULL,
        category TEXT NOT NULL,
        title TEXT NOT NULL,
        summary TEXT NOT NULL,
        evidence_message_ids TEXT NOT NULL,
        occurred_at INTEGER,
        UNIQUE(task_id, batch_index, title),
        FOREIGN KEY(task_id) REFERENCES analysis_tasks(id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS analysis_reports (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        task_id INTEGER NOT NULL,
        conversation_id TEXT NOT NULL,
        conversation_name TEXT NOT NULL,
        content TEXT NOT NULL,
        structured_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY(task_id) REFERENCES analysis_tasks(id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS analysis_batches (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        task_id INTEGER NOT NULL,
        batch_index INTEGER NOT NULL,
        batch_id TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        start_message_id TEXT NOT NULL,
        end_message_id TEXT NOT NULL,
        context_only_message_ids TEXT NOT NULL DEFAULT '[]',
        raw_response TEXT,
        structured_result TEXT,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        error TEXT,
        started_at TEXT,
        completed_at TEXT,
        UNIQUE(task_id, batch_index),
        FOREIGN KEY(task_id) REFERENCES analysis_tasks(id) ON DELETE CASCADE
      );
    `)
    this.ensureColumn('analysis_tasks', 'model_name', 'TEXT')
    this.ensureColumn('analysis_tasks', 'prompt_version', 'TEXT')
    this.ensureColumn('analysis_tasks', 'input_tokens', 'INTEGER NOT NULL DEFAULT 0')
    this.ensureColumn('analysis_tasks', 'output_tokens', 'INTEGER NOT NULL DEFAULT 0')
    this.ensureColumn('analysis_tasks', 'total_messages', 'INTEGER NOT NULL DEFAULT 0')
    this.ensureColumn('analysis_tasks', 'token_usage_source', 'TEXT')
    this.ensureColumn('analysis_extractions', 'structured_json', 'TEXT')
  }

  private ensureColumn(table: string, column: string, definition: string) {
    const columns = this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>
    if (!columns.some((item) => item.name === column)) {
      this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`)
    }
  }

  importData(fileName: string, filePath: string, conversations: ChatConversation[], messages: ChatMessage[]): ImportSummary {
    const insert = this.db.transaction(() => {
      const existing = this.db.prepare('SELECT id FROM imports WHERE file_path = ?').get(filePath) as { id: number } | undefined
      if (existing) {
        this.db.prepare('DELETE FROM messages WHERE import_id = ?').run(existing.id)
        this.db.prepare('DELETE FROM conversations WHERE import_id = ?').run(existing.id)
        this.db.prepare('DELETE FROM imports WHERE id = ?').run(existing.id)
      }

      const result = this.db.prepare(`
        INSERT INTO imports(file_name, file_path, conversation_count, message_count, created_at)
        VALUES (?, ?, ?, ?, ?)
      `).run(fileName, filePath, conversations.length, messages.length, new Date().toISOString())
      const importId = Number(result.lastInsertRowid)

      const conversationStatement = this.db.prepare(`
        INSERT OR REPLACE INTO conversations
        (id, import_id, name, type, source, message_count, start_time, end_time)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `)
      for (const conversation of conversations) {
        conversationStatement.run(
          `import-${importId}:${conversation.id}`, importId, conversation.name, conversation.type, conversation.source,
          conversation.messageCount, conversation.startTime, conversation.endTime,
        )
      }

      const messageStatement = this.db.prepare(`
        INSERT OR REPLACE INTO messages
        (id, import_id, conversation_id, sender_id, sender_name, content, timestamp, type, is_self, raw_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      for (const message of messages) {
        messageStatement.run(
          `import-${importId}:${message.id}`, importId, `import-${importId}:${message.conversationId}`, message.senderId, message.senderName,
          message.content, message.timestamp, message.type, message.isSelf ? 1 : 0,
          message.raw ? JSON.stringify(message.raw) : null,
        )
      }
      return importId
    })

    const importId = insert()
    return this.getImports().find((item) => item.id === importId)!
  }

  getImports(): ImportSummary[] {
    const rows = this.db.prepare(`
      SELECT id, file_name, file_path, conversation_count, message_count, created_at
      FROM imports ORDER BY id DESC
    `).all() as Array<{
      id: number
      file_name: string
      file_path: string
      conversation_count: number
      message_count: number
      created_at: string
    }>
    return rows.map((row) => ({
      id: row.id,
      fileName: row.file_name,
      filePath: row.file_path,
      conversationCount: row.conversation_count,
      messageCount: row.message_count,
      createdAt: row.created_at,
    }))
  }

  getConversations(importId?: number): ChatConversation[] {
    const statement = importId
      ? this.db.prepare(`SELECT * FROM conversations WHERE import_id = ? ORDER BY name`)
      : this.db.prepare(`SELECT * FROM conversations ORDER BY name`)
    const rows = (importId ? statement.all(importId) : statement.all()) as Array<{
      id: string
      name: string
      type: 'private' | 'group'
      source: string
      message_count: number
      start_time: number | null
      end_time: number | null
    }>
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      type: row.type,
      source: row.source,
      messageCount: row.message_count,
      startTime: row.start_time,
      endTime: row.end_time,
    }))
  }

  getMessages(filter: MessageFilter) {
    if (filter.offset !== undefined && filter.offset < 0) {
      const pageIndex = -filter.offset - 1
      const conditions = ['conversation_id = ?']
      const parameters: unknown[] = [filter.conversationId]
      if (filter.startTime) {
        conditions.push('timestamp >= ?')
        parameters.push(filter.startTime)
      }
      if (filter.endTime) {
        conditions.push('timestamp <= ?')
        parameters.push(filter.endTime)
      }
      parameters.push(filter.limit ?? 100)
      parameters.push(pageIndex)
      const rows = this.db.prepare(`
        SELECT id, conversation_id, sender_id, sender_name, content, timestamp, type, is_self
        FROM messages
        WHERE ${conditions.join(' AND ')}
        ORDER BY timestamp DESC
        LIMIT ? OFFSET ?
      `).all(...parameters) as Array<{
        id: string
        conversation_id: string
        sender_id: string
        sender_name: string
        content: string
        timestamp: number
        type: ChatMessage['type']
        is_self: number
      }>
      return rows.reverse().map((row) => ({
        id: row.id,
        conversationId: row.conversation_id,
        senderId: row.sender_id,
        senderName: row.sender_name,
        content: row.content,
        timestamp: row.timestamp,
        type: row.type,
        isSelf: row.is_self === 1,
      }))
    }

    const conditions = ['conversation_id = ?']
    const parameters: unknown[] = [filter.conversationId]
    if (filter.startTime) {
      conditions.push('timestamp >= ?')
      parameters.push(filter.startTime)
    }
    if (filter.endTime) {
      conditions.push('timestamp <= ?')
      parameters.push(filter.endTime)
    }
    parameters.push(filter.limit ?? 100)
    parameters.push(filter.offset ?? 0)

    const rows = this.db.prepare(`
      SELECT id, conversation_id, sender_id, sender_name, content, timestamp, type, is_self
      FROM messages
      WHERE ${conditions.join(' AND ')}
      ORDER BY timestamp ASC
      LIMIT ? OFFSET ?
    `).all(...parameters) as Array<{
      id: string
      conversation_id: string
      sender_id: string
      sender_name: string
      content: string
      timestamp: number
      type: ChatMessage['type']
      is_self: number
    }>
    return rows.map((row) => ({
      id: row.id.replace(/^import-\d+:/, ''),
      conversationId: row.conversation_id,
      senderId: row.sender_id,
      senderName: row.sender_name,
      content: row.content,
      timestamp: row.timestamp,
      type: row.type,
      isSelf: row.is_self === 1,
    }))
  }

  getConversation(conversationId: string): ChatConversation | undefined {
    const row = this.db.prepare(`
      SELECT id, name, type, source, message_count, start_time, end_time
      FROM conversations WHERE id = ?
    `).get(conversationId) as {
      id: string
      name: string
      type: 'private' | 'group'
      source: string
      message_count: number
      start_time: number | null
      end_time: number | null
    } | undefined
    if (!row) return undefined
    return {
      id: row.id,
      name: row.name,
      type: row.type,
      source: row.source,
      messageCount: row.message_count,
      startTime: row.start_time,
      endTime: row.end_time,
    }
  }

  getConversationImportFileName(conversationId: string): string | undefined {
    const row = this.db.prepare(`
      SELECT imports.file_name
      FROM conversations
      JOIN imports ON imports.id = conversations.import_id
      WHERE conversations.id = ?
    `).get(conversationId) as { file_name: string } | undefined
    return row?.file_name
  }

  createAnalysisTask(
    conversation: ChatConversation,
    startTime: number | null,
    endTime: number | null,
    totalBatches: number,
    modelName?: string,
    promptVersion?: string,
    totalMessages = 0,
  ) {
    const now = new Date().toISOString()
    const result = this.db.prepare(`
      INSERT INTO analysis_tasks
      (conversation_id, conversation_name, start_time, end_time, status, progress, total_batches, completed_batches,
       model_name, prompt_version, total_messages, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'pending', 0, ?, 0, ?, ?, ?, ?, ?)
    `).run(
      conversation.id,
      conversation.name,
      startTime,
      endTime,
      totalBatches,
      modelName ?? null,
      promptVersion ?? null,
      totalMessages,
      now,
      now,
    )
    return Number(result.lastInsertRowid)
  }

  updateAnalysisTask(taskId: number, fields: {
    status?: AnalysisTask['status']
    progress?: number
    completedBatches?: number
    error?: string | null
    inputTokens?: number
    outputTokens?: number
    tokenUsageSource?: 'reported' | 'estimated'
  }) {
    const updates: string[] = []
    const values: unknown[] = []
    if (fields.status !== undefined) {
      updates.push('status = ?')
      values.push(fields.status)
    }
    if (fields.progress !== undefined) {
      updates.push('progress = ?')
      values.push(fields.progress)
    }
    if (fields.completedBatches !== undefined) {
      updates.push('completed_batches = ?')
      values.push(fields.completedBatches)
    }
    if (fields.inputTokens !== undefined) {
      updates.push('input_tokens = input_tokens + ?')
      values.push(fields.inputTokens)
    }
    if (fields.outputTokens !== undefined) {
      updates.push('output_tokens = output_tokens + ?')
      values.push(fields.outputTokens)
    }
    if (fields.tokenUsageSource !== undefined) {
      updates.push('token_usage_source = ?')
      values.push(fields.tokenUsageSource)
    }
    if ('error' in fields) {
      updates.push('error = ?')
      values.push(fields.error ?? null)
    }
    if (updates.length === 0) return
    updates.push('updated_at = ?')
    values.push(new Date().toISOString(), taskId)
    this.db.prepare(`UPDATE analysis_tasks SET ${updates.join(', ')} WHERE id = ?`).run(...values)
  }

  markRunningTasksInterrupted() {
    const now = new Date().toISOString()
    this.db.prepare(`
      UPDATE analysis_tasks
      SET status = 'interrupted',
          error = '应用重启或进程退出，任务已中断，可继续续跑',
          updated_at = ?
      WHERE status = 'running'
    `).run(now)
  }

  markAnalysisTaskInterrupted(taskId: number) {
    this.db.prepare(`
      UPDATE analysis_tasks
      SET status = 'interrupted',
          error = '任务已手动标记为中断，可继续续跑',
          updated_at = ?
      WHERE id = ? AND status IN ('running', 'pending')
    `).run(new Date().toISOString(), taskId)
  }

  createOrResetAnalysisBatch(
    taskId: number,
    batchIndex: number,
    batchId: string,
    startMessageId: string,
    endMessageId: string,
    contextOnlyMessageIds: string[],
  ) {
    const now = new Date().toISOString()
    this.db.prepare(`
      INSERT INTO analysis_batches
      (task_id, batch_index, batch_id, status, start_message_id, end_message_id,
       context_only_message_ids, started_at)
      VALUES (?, ?, ?, 'pending', ?, ?, ?, ?)
      ON CONFLICT(task_id, batch_index) DO UPDATE SET
        batch_id = excluded.batch_id,
        start_message_id = excluded.start_message_id,
        end_message_id = excluded.end_message_id,
        context_only_message_ids = excluded.context_only_message_ids
    `).run(
      taskId,
      batchIndex,
      batchId,
      startMessageId,
      endMessageId,
      JSON.stringify(contextOnlyMessageIds),
      now,
    )
  }

  getAnalysisBatch(taskId: number, batchIndex: number): AnalysisBatchRecord | undefined {
    const row = this.db.prepare(`
      SELECT id, task_id, batch_index, batch_id, status, start_message_id, end_message_id,
             context_only_message_ids, raw_response, structured_result, input_tokens,
             output_tokens, error, started_at, completed_at
      FROM analysis_batches WHERE task_id = ? AND batch_index = ?
    `).get(taskId, batchIndex) as {
      id: number
      task_id: number
      batch_index: number
      batch_id: string
      status: AnalysisBatchRecord['status']
      start_message_id: string
      end_message_id: string
      context_only_message_ids: string
      raw_response: string | null
      structured_result: string | null
      input_tokens: number
      output_tokens: number
      error: string | null
      started_at: string | null
      completed_at: string | null
    } | undefined
    if (!row) return undefined
    return {
      id: row.id,
      taskId: row.task_id,
      batchIndex: row.batch_index,
      batchId: row.batch_id,
      status: row.status,
      startMessageId: row.start_message_id,
      endMessageId: row.end_message_id,
      contextOnlyMessageIds: JSON.parse(row.context_only_message_ids) as string[],
      rawResponse: row.raw_response ?? undefined,
      structuredResult: row.structured_result ?? undefined,
      inputTokens: row.input_tokens,
      outputTokens: row.output_tokens,
      error: row.error ?? undefined,
      startedAt: row.started_at ?? undefined,
      completedAt: row.completed_at ?? undefined,
    }
  }

  getAnalysisBatches(taskId: number): AnalysisBatchRecord[] {
    const rows = this.db.prepare(`
      SELECT id, task_id, batch_index, batch_id, status, start_message_id, end_message_id,
             context_only_message_ids, raw_response, structured_result, input_tokens,
             output_tokens, error, started_at, completed_at
      FROM analysis_batches
      WHERE task_id = ?
      ORDER BY batch_index ASC
    `).all(taskId) as Array<{
      id: number
      task_id: number
      batch_index: number
      batch_id: string
      status: AnalysisBatchRecord['status']
      start_message_id: string
      end_message_id: string
      context_only_message_ids: string
      raw_response: string | null
      structured_result: string | null
      input_tokens: number
      output_tokens: number
      error: string | null
      started_at: string | null
      completed_at: string | null
    }>
    return rows.map((row) => ({
      id: row.id,
      taskId: row.task_id,
      batchIndex: row.batch_index,
      batchId: row.batch_id,
      status: row.status,
      startMessageId: row.start_message_id,
      endMessageId: row.end_message_id,
      contextOnlyMessageIds: JSON.parse(row.context_only_message_ids) as string[],
      rawResponse: row.raw_response ?? undefined,
      structuredResult: row.structured_result ?? undefined,
      inputTokens: row.input_tokens,
      outputTokens: row.output_tokens,
      error: row.error ?? undefined,
      startedAt: row.started_at ?? undefined,
      completedAt: row.completed_at ?? undefined,
    }))
  }

  updateAnalysisBatch(
    taskId: number,
    batchIndex: number,
    fields: {
      status?: AnalysisBatchRecord['status']
      rawResponse?: string
      structuredResult?: string
      inputTokens?: number
      outputTokens?: number
      error?: string | null
    },
  ) {
    const updates: string[] = []
    const values: unknown[] = []
    if (fields.status !== undefined) {
      updates.push('status = ?')
      values.push(fields.status)
    }
    if (fields.rawResponse !== undefined) {
      updates.push('raw_response = ?')
      values.push(fields.rawResponse)
    }
    if (fields.structuredResult !== undefined) {
      updates.push('structured_result = ?')
      values.push(fields.structuredResult)
    }
    if (fields.inputTokens !== undefined) {
      updates.push('input_tokens = ?')
      values.push(fields.inputTokens)
    }
    if (fields.outputTokens !== undefined) {
      updates.push('output_tokens = ?')
      values.push(fields.outputTokens)
    }
    if (fields.error !== undefined) {
      updates.push('error = ?')
      values.push(fields.error)
    }
    if (fields.status === 'completed') {
      updates.push('completed_at = ?')
      values.push(new Date().toISOString())
    }
    if (updates.length === 0) return
    values.push(taskId, batchIndex)
    this.db.prepare(
      `UPDATE analysis_batches SET ${updates.join(', ')} WHERE task_id = ? AND batch_index = ?`,
    ).run(...values)
  }

  saveAnalysisExtraction(taskId: number, batchIndex: number, extraction: AnalysisExtraction) {
    this.db.prepare(`
      INSERT OR REPLACE INTO analysis_extractions
      (task_id, batch_index, category, title, summary, evidence_message_ids, occurred_at, structured_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      taskId,
      batchIndex,
      extraction.category,
      extraction.title,
      extraction.summary,
      JSON.stringify(extraction.evidenceMessageIds),
      extraction.occurredAt ?? null,
      JSON.stringify(extraction),
    )
  }

  getAnalysisTasks(): AnalysisTask[] {
    const rows = this.db.prepare(`
      SELECT id, conversation_id, conversation_name, start_time, end_time, status, progress,
             total_batches, completed_batches, error, model_name, prompt_version,
             input_tokens, output_tokens, total_messages, token_usage_source, created_at, updated_at
      FROM analysis_tasks ORDER BY id DESC
    `).all() as Array<{
      id: number
      conversation_id: string
      conversation_name: string
      start_time: number | null
      end_time: number | null
      status: AnalysisTask['status']
      progress: number
      total_batches: number
      completed_batches: number
      error: string | null
      model_name: string | null
      prompt_version: string | null
      input_tokens: number
      output_tokens: number
      total_messages: number
      token_usage_source: 'reported' | 'estimated' | null
      created_at: string
      updated_at: string
    }>
    return rows.map((row) => ({
      id: row.id,
      conversationId: row.conversation_id,
      conversationName: row.conversation_name,
      startTime: row.start_time,
      endTime: row.end_time,
      status: row.status,
      progress: row.progress,
      totalBatches: row.total_batches,
      completedBatches: row.completed_batches,
      error: row.error ?? undefined,
      modelName: row.model_name ?? undefined,
      promptVersion: row.prompt_version ?? undefined,
      inputTokens: row.input_tokens,
      outputTokens: row.output_tokens,
      totalMessages: row.total_messages,
      tokenUsageSource: row.token_usage_source ?? undefined,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }))
  }

  getTaskExtractions(taskId: number): AnalysisExtraction[] {
    const rows = this.db.prepare(`
      SELECT category, title, summary, evidence_message_ids, occurred_at
      FROM analysis_extractions WHERE task_id = ? ORDER BY id
    `).all(taskId) as Array<{
      category: AnalysisExtraction['category']
      title: string
      summary: string
      evidence_message_ids: string
      occurred_at: number | null
    }>
    return rows.map((row) => ({
      category: row.category,
      title: row.title,
      summary: row.summary,
      evidenceMessageIds: JSON.parse(row.evidence_message_ids) as string[],
      occurredAt: row.occurred_at ?? undefined,
    }))
  }

  saveAnalysisReport(task: AnalysisTask, content: string, structured: Record<string, unknown>): AnalysisReport {
    const now = new Date().toISOString()
    const structuredJson = JSON.stringify(structured)
    const result = this.db.prepare(`
      INSERT INTO analysis_reports
      (task_id, conversation_id, conversation_name, content, structured_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(task.id, task.conversationId, task.conversationName, content, structuredJson, now, now)
    return this.getAnalysisReports().find((item) => item.id === Number(result.lastInsertRowid))!
  }

  getAnalysisReports(): AnalysisReport[] {
    const rows = this.db.prepare(`
      SELECT id, task_id, conversation_id, conversation_name, content, structured_json, created_at, updated_at
      FROM analysis_reports ORDER BY id DESC
    `).all() as Array<{
      id: number
      task_id: number
      conversation_id: string
      conversation_name: string
      content: string
      structured_json: string
      created_at: string
      updated_at: string
    }>
    return rows.map((row) => ({
      id: row.id,
      taskId: row.task_id,
      conversationId: row.conversation_id,
      conversationName: row.conversation_name,
      content: row.content,
      structuredJson: row.structured_json,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }))
  }

  deleteImport(importId: number) {
    const remove = this.db.transaction(() => {
      const conversations = this.db.prepare(
        'SELECT id FROM conversations WHERE import_id = ?',
      ).all(importId) as Array<{ id: string }>
      for (const conversation of conversations) {
        const conversationId = conversation.id.replace(/^import-\d+:/, '')
        const tasks = this.db.prepare(
          'SELECT id FROM analysis_tasks WHERE conversation_id = ?',
        ).all(conversationId) as Array<{ id: number }>
        for (const task of tasks) {
          this.db.prepare('DELETE FROM analysis_tasks WHERE id = ?').run(task.id)
        }
      }
      this.db.prepare('DELETE FROM messages WHERE import_id = ?').run(importId)
      this.db.prepare('DELETE FROM conversations WHERE import_id = ?').run(importId)
      this.db.prepare('DELETE FROM imports WHERE id = ?').run(importId)
    })
    remove()
  }

  deleteAnalysisTask(taskId: number) {
    this.db.prepare('DELETE FROM analysis_tasks WHERE id = ?').run(taskId)
  }

  deleteAnalysisReport(reportId: number) {
    this.db.prepare('DELETE FROM analysis_reports WHERE id = ?').run(reportId)
  }

  deleteAnalysisReportsForTask(taskId: number) {
    this.db.prepare('DELETE FROM analysis_reports WHERE task_id = ?').run(taskId)
  }

  close() {
    this.db.close()
  }
}
