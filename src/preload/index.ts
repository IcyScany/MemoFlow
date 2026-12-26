import { contextBridge, ipcRenderer } from 'electron'
import type {
  AnalysisReport,
  AnalysisTask,
  AnalysisExtraction,
  AnalysisBatchRecord,
  ChatConversation,
  ChatMessage,
  ImportSummary,
  MessageFilter,
} from '../shared/types'

export interface MemoFlowApi {
  importJson: () => Promise<{ ok: true; import: ImportSummary } | { ok: false; message: string }>
  getImports: () => Promise<ImportSummary[]>
  getConversations: (importId?: number) => Promise<ChatConversation[]>
  getMessages: (filter: MessageFilter) => Promise<ChatMessage[]>
  deleteImport: (importId: number) => Promise<void>
  getSettings: () => Promise<Record<string, string>>
  saveSettings: (settings: Record<string, string>) => Promise<void>
  chooseStorageFolder: () => Promise<string | undefined>
  openStorageFolder: () => Promise<void>
  testAiConnection: () => Promise<{ ok: boolean; message: string }>
  startAnalysis: (input: { conversationId: string; startTime?: number; endTime?: number }) => Promise<number>
  getAnalysisTasks: () => Promise<AnalysisTask[]>
  getAnalysisExtractions: (taskId: number) => Promise<AnalysisExtraction[]>
  getAnalysisBatches: (taskId: number) => Promise<AnalysisBatchRecord[]>
  getAnalysisDetails: (taskId: number) => Promise<{
    task?: AnalysisTask
    batches: AnalysisBatchRecord[]
    extractions: AnalysisExtraction[]
    prompts: Record<string, { version: string; system: string }>
  }>
  getAnalysisReports: () => Promise<AnalysisReport[]>
  retryAnalysis: (taskId: number) => Promise<void>
  rerunAnalysisFromMerge: (taskId: number) => Promise<void>
  markAnalysisInterrupted: (taskId: number) => Promise<void>
  deleteAnalysisTask: (taskId: number) => Promise<void>
  deleteAnalysisReport: (reportId: number) => Promise<void>
  onAnalysisProgress: (callback: (progress: Record<string, unknown>) => void) => () => void
  discoverWechatAccounts: () => Promise<{ ok: boolean; accounts?: Array<{ id: string; accountDir: string; name: string }>; message?: string }>
  connectWechatAccount: (account: string) => Promise<{ ok: boolean; accountName?: string; conversations?: Array<{ id: string; name: string; kind: string }>; message?: string }>
  listWechatConversations: () => Promise<{ ok: boolean; conversations?: Array<{ id: string; name: string; kind: string }>; message?: string }>
  exportWechatChats: (input: {
    conversationIds: string[]
    output: string
    startDate?: string
    endDate?: string
  }) => Promise<{ ok: boolean; output?: string; count?: number; message?: string }>
  chooseWechatOutput: (defaultPath: string) => Promise<string | undefined>
  getWechatDesktopOutput: () => Promise<string>
  onWechatProgress: (callback: (progress: { current: number; total: number; message: string }) => void) => () => void
}

contextBridge.exposeInMainWorld('memoFlow', {
  importJson: () => ipcRenderer.invoke('import:json'),
  getImports: () => ipcRenderer.invoke('imports:list'),
  getConversations: (importId?: number) => ipcRenderer.invoke('conversations:list', importId),
  getMessages: (filter: MessageFilter) => ipcRenderer.invoke('messages:list', filter),
  deleteImport: (importId: number) => ipcRenderer.invoke('imports:delete', importId),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (settings: Record<string, string>) => ipcRenderer.invoke('settings:set', settings),
  chooseStorageFolder: () => ipcRenderer.invoke('storage:choose'),
  openStorageFolder: () => ipcRenderer.invoke('storage:open'),
  testAiConnection: () => ipcRenderer.invoke('ai:test'),
  startAnalysis: (input: { conversationId: string; startTime?: number; endTime?: number }) =>
    ipcRenderer.invoke('analysis:start', input),
  getAnalysisTasks: () => ipcRenderer.invoke('analysis:tasks'),
  getAnalysisExtractions: (taskId: number) => ipcRenderer.invoke('analysis:extractions', taskId),
  getAnalysisBatches: (taskId: number) => ipcRenderer.invoke('analysis:batches', taskId),
  getAnalysisDetails: (taskId: number) => ipcRenderer.invoke('analysis:details', taskId),
  getAnalysisReports: () => ipcRenderer.invoke('analysis:reports'),
  retryAnalysis: (taskId: number) => ipcRenderer.invoke('analysis:retry', taskId),
  rerunAnalysisFromMerge: (taskId: number) => ipcRenderer.invoke('analysis:rerun-from-merge', taskId),
  markAnalysisInterrupted: (taskId: number) => ipcRenderer.invoke('analysis:mark-interrupted', taskId),
  deleteAnalysisTask: (taskId: number) => ipcRenderer.invoke('analysis:delete-task', taskId),
  deleteAnalysisReport: (reportId: number) => ipcRenderer.invoke('analysis:delete-report', reportId),
  onAnalysisProgress: (callback: (progress: Record<string, unknown>) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, progress: Record<string, unknown>) => callback(progress)
    ipcRenderer.on('analysis:progress', listener)
    return () => ipcRenderer.removeListener('analysis:progress', listener)
  },
  discoverWechatAccounts: () => ipcRenderer.invoke('wechat:discover'),
  connectWechatAccount: (account: string) => ipcRenderer.invoke('wechat:connect', account),
  listWechatConversations: () => ipcRenderer.invoke('wechat:conversations'),
  exportWechatChats: (input) => ipcRenderer.invoke('wechat:export', input),
  chooseWechatOutput: (defaultPath: string) => ipcRenderer.invoke('wechat:choose-output', defaultPath),
  getWechatDesktopOutput: () => ipcRenderer.invoke('wechat:desktop-output'),
  onWechatProgress: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, progress: { current: number; total: number; message: string }) => callback(progress)
    ipcRenderer.on('wechat:progress', listener)
    return () => ipcRenderer.removeListener('wechat:progress', listener)
  },
} satisfies MemoFlowApi)
