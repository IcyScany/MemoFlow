import { app, BrowserWindow, dialog, ipcMain } from 'electron'
import path from 'node:path'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { DatabaseService } from './services/database/database.js'
import { parseChatJson } from './services/import/parser.js'
import { AnalysisService } from './services/analysis/analysisService.js'
import { preprocessMessages } from './services/analysis/preprocessor.js'
import { ANALYSIS_PROMPTS } from './services/analysis/prompts.js'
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
  return path.join(app.getPath('userData'), 'settings.json')
}

function getSettings() {
  try {
    return JSON.parse(fs.readFileSync(settingsPath(), 'utf8')) as Record<string, string>
  } catch {
    return {}
  }
}

function registerIpc() {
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
      const summary = database.importData(path.basename(filePath), filePath, conversations, messages)
      return { ok: true, import: summary }
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : 'JSON 文件解析失败' }
    }
  })
  ipcMain.handle('imports:list', () => database.getImports())
  ipcMain.handle('conversations:list', (_event, importId?: number) => database.getConversations(importId))
  ipcMain.handle('messages:list', (_event, filter) => database.getMessages(filter))
  ipcMain.handle('imports:delete', (_event, importId: number) => database.deleteImport(importId))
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

    const totalBatches = preprocessMessages(messages, 8000, 5).length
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
    }).catch(() => undefined)
    return taskId
  })
  ipcMain.handle('analysis:tasks', () => database.getAnalysisTasks())
  ipcMain.handle('analysis:retry', async (_event, taskId: number) => {
    const task = database.getAnalysisTasks().find((item) => item.id === taskId)
    if (!task) throw new Error('分析任务不存在')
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
    }).catch(() => undefined)
  })
  ipcMain.handle('analysis:extractions', (_event, taskId: number) => database.getTaskExtractions(taskId))
  ipcMain.handle('analysis:reports', () => database.getAnalysisReports())
  ipcMain.handle('settings:get', () => getSettings())
  ipcMain.handle('settings:set', (_event, settings: Record<string, string>) => {
    fs.writeFileSync(settingsPath(), JSON.stringify(settings, null, 2), 'utf8')
  })
  ipcMain.handle('ai:test', async () => {
    const settings = getSettings()
    if (!settings.apiBaseUrl || !settings.apiKey || !settings.model) {
      return { ok: false, message: '请先填写 API 地址、API Key 和模型名称' }
    }
    try {
      const response = await fetch(`${settings.apiBaseUrl.replace(/\/$/, '')}/models`, {
        headers: { Authorization: `Bearer ${settings.apiKey}` },
      })
      if (!response.ok) return { ok: false, message: `连接失败：HTTP ${response.status}` }
      return { ok: true, message: '连接成功' }
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : '连接失败' }
    }
  })
}

app.whenReady().then(() => {
  database = new DatabaseService()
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
  analysisService = new AnalysisService(database, mainWindow!.webContents)
  registerIpc()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', () => database?.close())
