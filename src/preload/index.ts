import { contextBridge, ipcRenderer } from 'electron'
import type {
  AnalysisReport,
  AnalysisTask,
  AnalysisExtraction,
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
  testAiConnection: () => Promise<{ ok: boolean; message: string }>
  startAnalysis: (input: { conversationId: string; startTime?: number; endTime?: number }) => Promise<number>
  getAnalysisTasks: () => Promise<AnalysisTask[]>
  getAnalysisExtractions: (taskId: number) => Promise<AnalysisExtraction[]>
  getAnalysisReports: () => Promise<AnalysisReport[]>
  retryAnalysis: (taskId: number) => Promise<void>
  onAnalysisProgress: (callback: (progress: Record<string, unknown>) => void) => () => void
}

contextBridge.exposeInMainWorld('memoFlow', {
  importJson: () => ipcRenderer.invoke('import:json'),
  getImports: () => ipcRenderer.invoke('imports:list'),
  getConversations: (importId?: number) => ipcRenderer.invoke('conversations:list', importId),
  getMessages: (filter: MessageFilter) => ipcRenderer.invoke('messages:list', filter),
  deleteImport: (importId: number) => ipcRenderer.invoke('imports:delete', importId),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (settings: Record<string, string>) => ipcRenderer.invoke('settings:set', settings),
  testAiConnection: () => ipcRenderer.invoke('ai:test'),
  startAnalysis: (input: { conversationId: string; startTime?: number; endTime?: number }) =>
    ipcRenderer.invoke('analysis:start', input),
  getAnalysisTasks: () => ipcRenderer.invoke('analysis:tasks'),
  getAnalysisExtractions: (taskId: number) => ipcRenderer.invoke('analysis:extractions', taskId),
  getAnalysisReports: () => ipcRenderer.invoke('analysis:reports'),
  retryAnalysis: (taskId: number) => ipcRenderer.invoke('analysis:retry', taskId),
  onAnalysisProgress: (callback: (progress: Record<string, unknown>) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, progress: Record<string, unknown>) => callback(progress)
    ipcRenderer.on('analysis:progress', listener)
    return () => ipcRenderer.removeListener('analysis:progress', listener)
  },
} satisfies MemoFlowApi)
