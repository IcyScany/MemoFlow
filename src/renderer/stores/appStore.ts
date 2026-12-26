import { create } from 'zustand'
import type { ChatConversation, ChatMessage, ImportSummary } from '../../shared/types'

interface AppState {
  imports: ImportSummary[]
  conversations: ChatConversation[]
  messages: ChatMessage[]
  selectedImportId?: number
  selectedConversationId?: string
  loading: boolean
  messagesOffset: number
  hasMoreMessages: boolean
  messageStartTime?: number
  messageEndTime?: number
  refresh: () => Promise<void>
  selectImport: (importId?: number) => Promise<void>
  selectConversation: (conversationId: string, startTime?: number, endTime?: number) => Promise<void>
  loadMoreMessages: () => Promise<void>
  importJson: () => Promise<{ ok: boolean; message?: string }>
  deleteImport: (importId: number) => Promise<void>
}

export const useAppStore = create<AppState>((set, get) => ({
  imports: [],
  conversations: [],
  messages: [],
  loading: false,
  messagesOffset: -1,
  hasMoreMessages: false,
  messageStartTime: undefined,
  messageEndTime: undefined,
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
        limit: 100,
        offset: -1,
      })
      set({
        messages,
        loading: false,
        messagesOffset: -1,
        hasMoreMessages: messages.length === 100,
        messageStartTime: startTime,
        messageEndTime: endTime,
      })
    } catch {
      set({ loading: false })
    }
  },
  loadMoreMessages: async () => {
    const state = get()
    if (!state.selectedConversationId || !state.hasMoreMessages || state.loading) return
    set({ loading: true })
    try {
      const nextOffset = -(state.messages.length + 1)
      const older = await window.memoFlow.getMessages({
        conversationId: state.selectedConversationId,
        limit: 100,
        offset: nextOffset,
        startTime: state.messageStartTime,
        endTime: state.messageEndTime,
      })
      set({
        messages: [...older, ...state.messages],
        messagesOffset: nextOffset,
        hasMoreMessages: older.length === 100,
        loading: false,
      })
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
