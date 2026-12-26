import { app, BrowserWindow, dialog, ipcMain } from 'electron'
import path from 'node:path'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { DatabaseService } from './services/database/database.js'
import { parseChatJson } from './services/import/parser.js'
import { AnalysisService } from './services/analysis/analysisService.js'
import { preprocessMessages } from './services/analysis/preprocessor.js'
import { ANALYSIS_PROMPTS } from './services/analysis/prompts.js'
import { OpenAiCompatibleProvider } from './services/ai/provider.js'
import { StorageService } from './services/storage/storageService.js'
import { WechatExporterService } from './services/wechat/WechatExporterService.js'
import type { ChatMessage } from '../shared/types.js'
import type { MemoFlowApi } from '../preload/index.js'

declare global {
  interface Window {
    memoFlow: MemoFlowApi
  }
}

let mainWindow: BrowserWindow | null = null
let database: DatabaseService
let analysisService: AnalysisService
let storageService: StorageService
let wechatExporterService: WechatExporterService
const __dirname = path.dirname(fileURLToPath(import.meta.url))

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 980,
    minHeight: 680,
    title: 'MemoFlow',
    backgroundColor: '#f6f8fb',
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  })

  const devUrl = process.env.VITE_DEV_SERVER_URL
  if (devUrl) {
    void mainWindow.loadURL(devUrl)
  } else {
    void mainWindow.loadFile(path.join(__dirname, '../../dist/index.html'))
  }
  mainWindow.on('closed', () => { mainWindow = null })
}

function settingsPath() {
  return storageService.configPath
}

function getSettings(): Record<string, string> {
  try {
    const settings = JSON.parse(fs.readFileSync(settingsPath(), 'utf8')) as Record<string, string>
    return {
      ...settings,
      storageFolder: settings.storageFolder || path.join(storageService.projectRoot, 'data'),
    }
  } catch {
    return {
      storageFolder: path.join(storageService.projectRoot, 'data'),
    }
  }
}

function registerIpc() {
  ipcMain.handle('wechat:discover', async () => {
    try {
      const response = await wechatExporterService.request('discover_accounts')
      if (!response.ok) throw new Error(response.error?.message || '无法发现微信账号')
      const accounts = Array.isArray(response.data?.accounts)
        ? response.data.accounts as Array<{ id: string; account_dir: string }>
        : []
      return {
        ok: true,
        accounts: accounts.map((account) => ({
          id: String(account.id),
          accountDir: String(account.account_dir),
          name: String(account.id),
        })),
      }
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : '无法发现微信账号' }
    }
  })
  ipcMain.handle('wechat:connect', async (_event, account: string) => {
    try {
      mainWindow?.webContents.send('wechat:progress', {
        current: 1,
        total: 4,
        message: '正在启动微信并准备读取数据库',
      })
      let accountValue = String(account || '').trim()
      if (accountValue) {
        const discovered = await wechatExporterService.request('discover_accounts')
        if (discovered.ok && Array.isArray(discovered.data?.accounts)) {
          const accounts = discovered.data.accounts as Array<{ id: string; account_dir: string }>
          const matched = accounts.find((item) =>
            String(item.id) === accountValue ||
            String(item.account_dir) === accountValue ||
            String(item.account_dir).toLowerCase().includes(accountValue.toLowerCase()),
          )
          if (matched) accountValue = String(matched.account_dir)
        }
      }
      if (!accountValue) {
        const discovered = await wechatExporterService.request('discover_accounts')
        if (!discovered.ok || !Array.isArray(discovered.data?.accounts) || discovered.data.accounts.length === 0) {
          throw new Error('未发现微信账号，请先登录微信')
        }
        accountValue = String((discovered.data.accounts[0] as { account_dir: string }).account_dir)
      }
      const loaded = await wechatExporterService.request(
        'load_account',
        { account: accountValue },
        (progress) => mainWindow?.webContents.send('wechat:progress', {
          current: progress.current,
          total: 4,
          message: progress.current === 1
            ? '正在启动微信并准备读取数据库'
            : progress.current === 2
              ? '正在定位数据库并连接微信进程'
              : progress.current === 3
                ? '请扫码或手机确认登录，正在验证数据库密钥'
                : '数据库密钥验证成功',
        }),
      )
      if (!loaded.ok) throw new Error(loaded.error?.message || '微信账号加载失败')
      const listed = await wechatExporterService.request('list_conversations')
      if (!listed.ok) throw new Error(listed.error?.message || '获取聊天对象失败')
      const conversations = Array.isArray(listed.data?.conversations)
        ? listed.data.conversations as Array<{ id: string; name: string; kind: string }>
        : []
      return {
        ok: true,
        accountName: String(loaded.data?.account_name || accountValue),
        conversations: conversations.map((item) => ({
          id: String(item.id),
          name: String(item.name),
          kind: String(item.kind),
        })),
      }
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : '微信账号连接失败' }
    }
  })
  ipcMain.handle('wechat:conversations', async () => {
    try {
      const response = await wechatExporterService.request('list_conversations')
      if (!response.ok) throw new Error(response.error?.message || '获取聊天对象失败')
      const conversations = Array.isArray(response.data?.conversations)
        ? response.data.conversations as Array<{ id: string; name: string; kind: string }>
        : []
      return { ok: true, conversations: conversations.map((item) => ({
        id: String(item.id),
        name: String(item.name),
        kind: String(item.kind),
      })) }
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : '获取聊天对象失败' }
    }
  })
  ipcMain.handle('wechat:choose-output', async (_event, defaultPath: string) => {
    const result = await dialog.showSaveDialog({
      title: '选择微信聊天记录 JSON 输出位置',
      defaultPath,
      filters: [{ name: 'JSON 文件', extensions: ['json'] }],
    })
    return result.canceled ? undefined : result.filePath
  })
  ipcMain.handle('wechat:desktop-output', () =>
    path.join(app.getPath('desktop'), 'chat.json'),
  )
  ipcMain.handle('wechat:export', async (_event, input: {
    conversationIds: string[]
    output: string
    startDate?: string
    endDate?: string
  }) => {
    try {
      const conversationIds = input.conversationIds.map((id) => String(id).trim()).filter(Boolean)
      if (conversationIds.length === 0) throw new Error('请选择聊天对象')
      if (!input.output.trim()) throw new Error('请选择 JSON 输出位置')
      fs.mkdirSync(path.dirname(input.output), { recursive: true })

      let totalCount = 0
      let lastOutput = input.output
      for (let index = 0; index < conversationIds.length; index += 1) {
        const conversationId = conversationIds[index]
        let output = input.output
        if (conversationIds.length > 1) {
          const parsed = path.parse(input.output)
          output = path.join(parsed.dir, `${parsed.name}-${index + 1}${parsed.ext || '.json'}`)
        }
        const response = await wechatExporterService.request('export', {
          conversation_id: conversationId,
          output,
          start: input.startDate || '',
          end: input.endDate || '',
        })
        if (!response.ok) throw new Error(response.error?.message || '导出失败')
        lastOutput = String(response.data?.output || output)
        totalCount += Number(response.data?.count || 0)

        const parsed = JSON.parse(await fs.promises.readFile(lastOutput, 'utf8'))
        const { conversations, messages } = parseChatJson(parsed, 'wechat')
        const savedCopy = storageService.copyImportedFile(lastOutput, path.basename(lastOutput))
        database.importData(path.basename(savedCopy), savedCopy, conversations, messages)
      }

      storageService.appendLog('INFO', '微信聊天记录导出完成', {
        conversations: conversationIds.length,
        messages: totalCount,
        output: lastOutput,
      })
      return { ok: true, output: lastOutput, count: totalCount }
    } catch (error) {
      const message = error instanceof Error ? error.message : '微信聊天记录导出失败'
      storageService.appendLog('ERROR', '微信聊天记录导出失败', { error: message })
      return { ok: false, message }
    }
  })
  ipcMain.handle('import:json', async () => {
    const result = await dialog.showOpenDialog({
      title: '导入微信聊天记录',
      filters: [{ name: 'JSON 文件', extensions: ['json'] }],
      properties: ['openFile'],
    })
    if (result.canceled || result.filePaths.length === 0) {
      return { ok: false, message: '已取消导入' }
    }
    const filePath = result.filePaths[0]
    try {
      const parsed = JSON.parse(await fs.promises.readFile(filePath, 'utf8'))
      const { conversations, messages } = parseChatJson(parsed, 'wechat')
      const savedCopy = storageService.copyImportedFile(filePath, path.basename(filePath))
      const summary = database.importData(path.basename(savedCopy), savedCopy, conversations, messages)
      storageService.appendLog('INFO', '聊天记录导入完成', {
        sourceFile: filePath,
        savedFile: savedCopy,
        conversations: conversations.length,
        messages: messages.length,
      })
      return { ok: true, import: summary }
    } catch (error) {
      storageService.appendLog('ERROR', '聊天记录导入失败', {
        sourceFile: filePath,
        error: error instanceof Error ? error.message : String(error),
      })
      return { ok: false, message: error instanceof Error ? error.message : 'JSON 文件解析失败' }
    }
  })
  ipcMain.handle('imports:list', () => database.getImports())
  ipcMain.handle('conversations:list', (_event, importId?: number) => database.getConversations(importId))
  ipcMain.handle('messages:list', (_event, filter) => database.getMessages(filter))
  ipcMain.handle('imports:delete', (_event, importId: number) => database.deleteImport(importId))
  ipcMain.handle('analysis:delete-task', (_event, taskId: number) => database.deleteAnalysisTask(taskId))
  ipcMain.handle('analysis:delete-report', (_event, reportId: number) => database.deleteAnalysisReport(reportId))
  ipcMain.handle('analysis:start', async (_event, input: {
    conversationId: string
    startTime?: number
    endTime?: number
  }) => {
    const conversation = database.getConversation(input.conversationId)
    if (!conversation) throw new Error('会话不存在')
    if (conversation.type === 'group') throw new Error('第一版暂不支持群聊分析，请选择联系人')
    const settings = getSettings()
    if (!settings.apiBaseUrl || !settings.apiKey || !settings.model) {
      throw new Error('请先在设置中填写 API 地址、API Key 和模型名称')
    }
    const messages: ChatMessage[] = []
    let offset = 0
    while (true) {
      const page = database.getMessages({
        conversationId: input.conversationId,
        startTime: input.startTime,
        endTime: input.endTime,
        limit: 200,
        offset,
      })
      if (page.length === 0) break
      messages.push(...page)
      offset += page.length
      if (page.length < 200) break
    }
    if (messages.length === 0) throw new Error('所选时间范围内没有聊天消息')

    const batchTargetTokens = Math.max(1000, Math.min(Number(settings.batchTargetTokens || 8000), 10000))
    const totalBatches = preprocessMessages(messages, batchTargetTokens, 5).length
    const taskId = database.createAnalysisTask(
      conversation,
      input.startTime ?? null,
      input.endTime ?? null,
      totalBatches,
      settings.model,
      ANALYSIS_PROMPTS.batchExtraction.version,
      messages.length,
    )
    void analysisService.runTask(taskId, {
      apiBaseUrl: settings.apiBaseUrl,
      apiKey: settings.apiKey,
      model: settings.model,
      temperature: Number(settings.temperature || 0.2),
      maxTokens: Number(settings.maxTokens || 4096),
      batchTargetTokens: Math.max(1000, Math.min(Number(settings.batchTargetTokens || 8000), 10000)),
    }).catch(() => undefined)
    return taskId
  })
  ipcMain.handle('analysis:tasks', () => database.getAnalysisTasks())
  ipcMain.handle('analysis:retry', async (_event, taskId: number) => {
    const task = database.getAnalysisTasks().find((item) => item.id === taskId)
    if (!task) throw new Error('分析任务不存在')
    if (!['failed', 'interrupted', 'completed'].includes(task.status)) {
      throw new Error('只有失败、中断或已完成任务可以重新执行')
    }
    const settings = getSettings()
    if (!settings.apiBaseUrl || !settings.apiKey || !settings.model) {
      throw new Error('请先在设置中填写 API 地址、API Key 和模型名称')
    }
    void analysisService.runTask(taskId, {
      apiBaseUrl: settings.apiBaseUrl,
      apiKey: settings.apiKey,
      model: settings.model,
      temperature: Number(settings.temperature || 0.2),
      maxTokens: Number(settings.maxTokens || 4096),
      batchTargetTokens: Math.max(1000, Math.min(Number(settings.batchTargetTokens || 8000), 10000)),
    }).catch(() => undefined)
  })
  ipcMain.handle('analysis:rerun-from-merge', async (_event, taskId: number) => {
    const task = database.getAnalysisTasks().find((item) => item.id === taskId)
    if (!task) throw new Error('分析任务不存在')
    if (task.status !== 'completed') throw new Error('只有已完成任务可以从结果归并重新执行')
    const settings = getSettings()
    if (!settings.apiBaseUrl || !settings.apiKey || !settings.model) {
      throw new Error('请先在设置中填写 API 地址、API Key 和模型名称')
    }
    const completedBatches = database.getAnalysisBatches(taskId).filter((batch) => batch.status === 'completed')
    if (completedBatches.length === 0) throw new Error('该任务没有可复用的分批结果')
    database.deleteAnalysisReportsForTask(taskId)
    database.updateAnalysisTask(taskId, { status: 'running', progress: 70, error: null })
    void analysisService.rerunFromMerge(taskId, {
      apiBaseUrl: settings.apiBaseUrl,
      apiKey: settings.apiKey,
      model: settings.model,
      temperature: Number(settings.temperature || 0.2),
      maxTokens: Number(settings.maxTokens || 4096),
      batchTargetTokens: Math.max(1000, Math.min(Number(settings.batchTargetTokens || 8000), 10000)),
    }).catch(() => undefined)
  })
  ipcMain.handle('analysis:mark-interrupted', (_event, taskId: number) => {
    database.markAnalysisTaskInterrupted(taskId)
  })
  ipcMain.handle('analysis:extractions', (_event, taskId: number) => database.getTaskExtractions(taskId))
  ipcMain.handle('analysis:batches', (_event, taskId: number) => database.getAnalysisBatches(taskId))
  ipcMain.handle('analysis:details', (_event, taskId: number) => ({
    task: database.getAnalysisTasks().find((item) => item.id === taskId),
    batches: database.getAnalysisBatches(taskId),
    extractions: database.getTaskExtractions(taskId),
    prompts: ANALYSIS_PROMPTS,
  }))
  ipcMain.handle('analysis:reports', () => database.getAnalysisReports())
  ipcMain.handle('settings:get', () => getSettings())
  ipcMain.handle('settings:set', (_event, settings: Record<string, string>) => {
    storageService.saveSettings(settings)
    storageService.setStorageDirectory(
      settings.storageFolder
        ? settings.storageFolder
        : path.join(storageService.projectRoot, 'data'),
    )
  })
  ipcMain.handle('storage:choose', () => storageService.chooseDirectory())
  ipcMain.handle('storage:open', () => storageService.openStorageDirectory())
  ipcMain.handle('ai:test', async () => {
    const settings = getSettings()
    if (!settings.apiBaseUrl || !settings.apiKey || !settings.model) {
      return { ok: false, message: '请先填写 API 地址、API Key 和模型名称' }
    }
    try {
      const provider = new OpenAiCompatibleProvider({
        apiBaseUrl: settings.apiBaseUrl,
        apiKey: settings.apiKey,
        model: settings.model,
        temperature: 0,
        maxTokens: 128,
      })
      await provider.chat(
        '只返回有效 JSON，不要 Markdown，不要解释。',
        '请返回 {"ok":true}',
      )
      return { ok: true, message: '连接成功' }
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : '连接失败' }
    }
  })
}

app.whenReady().then(() => {
  storageService = new StorageService()
  storageService.init()
  storageService.appendLog('INFO', 'MemoFlow 主进程启动', {
    storageDirectory: storageService.storageDirectory,
  })
  database = new DatabaseService(storageService.storageDirectory)
  wechatExporterService = new WechatExporterService(storageService.projectRoot)
  database.markRunningTasksInterrupted()
  for (const task of database.getAnalysisTasks()) {
    const batches = database.getAnalysisBatches(task.id)
    if (task.status === 'interrupted') {
      storageService.appendTaskLog(task.id, 'task', 'WARN', 'TASK_MARKED_INTERRUPTED_ON_START', {
        completedBatches: task.completedBatches,
        totalBatches: task.totalBatches,
        runningBatchCount: batches.filter((batch) => batch.status === 'running').length,
        failedBatchCount: batches.filter((batch) => batch.status === 'failed').length,
      })
    }
    storageService.appendTaskLog(task.id, 'task-history', 'INFO', 'TASK_SNAPSHOT_ON_START', {
      task,
      batches: batches.map((batch) => ({
        batchIndex: batch.batchIndex,
        batchId: batch.batchId,
        status: batch.status,
        startMessageId: batch.startMessageId,
        endMessageId: batch.endMessageId,
        inputTokens: batch.inputTokens,
        outputTokens: batch.outputTokens,
        error: batch.error,
        hasRawResponse: Boolean(batch.rawResponse),
        hasStructuredResult: Boolean(batch.structuredResult),
      })),
    })
  }
  for (const imported of database.getImports()) {
    try {
      if (!fs.existsSync(imported.filePath)) continue
      const parsed = JSON.parse(fs.readFileSync(imported.filePath, 'utf8'))
      const { conversations, messages } = parseChatJson(parsed, 'wechat')
      if (
        imported.conversationCount !== conversations.length ||
        imported.messageCount !== messages.length
      ) {
        database.importData(path.basename(imported.filePath), imported.filePath, conversations, messages)
      }
    } catch {
      // 保留无法重新解析的旧记录，避免启动时丢失用户数据。
    }
  }
  createWindow()
  analysisService = new AnalysisService(database, mainWindow!.webContents, storageService)
  registerIpc()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', () => {
  storageService?.appendLog('INFO', 'MemoFlow 主进程退出')
  wechatExporterService?.close()
  database?.close()
})
