import { create } from 'zustand'
import type { ChatConversation, ChatMessage, ImportSummary } from '../../shared/types'

interface AppState {
  imports: ImportSummary[]
  conversations: ChatConversation[]
  messages: ChatMessage[]
  selectedImportId?: number
  selectedConversationId?: string
  loading: boolean
  refresh: () => Promise<void>
  selectImport: (importId?: number) => Promise<void>
  selectConversation: (conversationId: string, startTime?: number, endTime?: number) => Promise<void>
  importJson: () => Promise<{ ok: boolean; message?: string }>
  deleteImport: (importId: number) => Promise<void>
}

export const useAppStore = create<AppState>((set, get) => ({
  imports: [],
  conversations: [],
  messages: [],
  loading: false,
  refresh: async () => {
    set({ loading: true })
    try {
      if (!window.memoFlow) throw new Error('Electron 通信桥接未加载，请使用桌面窗口启动')
      const imports = await window.memoFlow.getImports()
      set({ imports, loading: false })
    } catch {
      set({ loading: false })
    }
  },
  selectImport: async (importId) => {
    set({ loading: true, selectedImportId: importId })
    try {
      if (!window.memoFlow) throw new Error('Electron 通信桥接未加载')
      const conversations = await window.memoFlow.getConversations(importId)
      set({ conversations, messages: [], selectedConversationId: undefined, loading: false })
    } catch {
      set({ loading: false })
    }
  },
  selectConversation: async (conversationId, startTime, endTime) => {
    set({ loading: true, selectedConversationId: conversationId })
    try {
      if (!window.memoFlow) throw new Error('Electron 通信桥接未加载')
      const messages = await window.memoFlow.getMessages({
        conversationId,
        startTime,
        endTime,
        limit: 5000,
      })
      set({ messages, loading: false })
    } catch {
      set({ loading: false })
    }
  },
  importJson: async () => {
    set({ loading: true })
    try {
      if (!window.memoFlow) {
        return { ok: false, message: 'Electron 通信桥接未加载，请退出浏览器或开发服务器后重新打开桌面窗口' }
      }
      const result = await window.memoFlow.importJson()
      if (result.ok) {
        await get().refresh()
        await get().selectImport(result.import.id)
      }
      set({ loading: false })
      return result.ok ? { ok: true } : { ok: false, message: result.message }
    } catch (error) {
      set({ loading: false })
      return {
        ok: false,
        message: error instanceof Error ? error.message : '打开文件或导入数据失败',
      }
    }
  },
  deleteImport: async (importId) => {
    await window.memoFlow.deleteImport(importId)
    await get().refresh()
    const selected = get().selectedImportId
    if (selected === importId) {
      set({ selectedImportId: undefined, conversations: [], messages: [] })
    }
  },
}))
