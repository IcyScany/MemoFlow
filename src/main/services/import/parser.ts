import type { ChatConversation, ChatMessage } from '../../../shared/types'

type JsonRecord = Record<string, unknown>

function text(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number') return String(value)
  if (value == null) return ''
  return ''
}

function number(value: unknown): number {
  if (typeof value === 'number') return value
  if (typeof value === 'string') {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return 0
}

function timestamp(value: unknown): number {
  const numeric = number(value)
  if (numeric > 1e12) return Math.floor(numeric / 1000)
  if (numeric > 0) return numeric
  if (typeof value === 'string') {
    const parsed = Date.parse(value)
    if (!Number.isNaN(parsed)) return Math.floor(parsed / 1000)
  }
  return 0
}

function first(record: JsonRecord, keys: string[]): unknown {
  for (const key of keys) {
    if (record[key] != null) return record[key]
  }
  return undefined
}

function findRecords(value: unknown): JsonRecord[] {
  if (Array.isArray(value)) {
    return value.filter((item): item is JsonRecord => typeof item === 'object' && item !== null)
  }
  if (typeof value !== 'object' || value === null) return []
  const record = value as JsonRecord
  for (const key of ['conversations']) {
    if (Array.isArray(record[key])) {
      return record[key].filter((item): item is JsonRecord => typeof item === 'object' && item !== null)
        .flatMap((conversation) => findRecords(conversation))
    }
  }
  for (const key of ['messages', 'msgList', 'records', 'list', 'chatLogs', 'chat_log']) {
    if (Array.isArray(record[key])) return record[key] as JsonRecord[]
  }
  const nestedArrays = Object.values(record).filter(Array.isArray)
  return nestedArrays.flatMap((item) => findRecords(item))
}

function messageType(record: JsonRecord): ChatMessage['type'] {
  const raw = text(first(record, ['type', 'msgType', 'messageType', 'typeName'])).toLowerCase()
  if (raw.includes('image') || raw === '1' || raw.includes('图片')) return 'image'
  if (raw.includes('voice') || raw.includes('audio') || raw.includes('语音')) return 'voice'
  if (raw.includes('video') || raw.includes('视频')) return 'video'
  if (raw.includes('file') || raw.includes('文件')) return 'file'
  if (raw.includes('system') || raw.includes('系统')) return 'system'
  if (raw.includes('text') || raw === '') return 'text'
  return 'unknown'
}

export function parseChatJson(input: unknown, sourceName: string) {
  const root = typeof input === 'object' && input !== null ? input as JsonRecord : {}
  const conversations: ChatConversation[] = []
  const messages: ChatMessage[] = []

  let roots: JsonRecord[]
  if (Array.isArray(root.conversations)) {
    roots = root.conversations.filter((item): item is JsonRecord => typeof item === 'object' && item !== null)
  } else if (Array.isArray(input)) {
    if (input.every((item) => typeof item === 'object' && item !== null && (
      'content' in item || 'message' in item || 'msg' in item || 'text' in item
    ))) {
      roots = [{ name: '导入聊天', messages: input }]
    } else {
      roots = input.map((item) => item as JsonRecord)
    }
  } else {
    roots = [root]
  }

  for (const [rootIndex, chat] of roots.entries()) {
    const name = text(first(chat, ['conversationName', 'chatName', 'name', 'displayName', 'nickname', 'roomName', 'title'])) ||
      text(first(chat, ['senderName', 'selfName'])) ||
      `聊天 ${rootIndex + 1}`
    const conversationId = text(first(chat, ['conversationId', 'chatId', 'roomId', 'roomid', 'wxid', 'id'])) ||
      `chat-${rootIndex + 1}-${name}`
    const members = first(chat, ['members', 'participants', 'memberList'])
    const kind = text(first(chat, ['kind', 'type', 'chatType']))
    const type = kind === 'group' || kind === 'room' || (Array.isArray(members) && members.length > 1)
      ? 'group'
      : 'private'
    const records = findRecords(chat)

    const normalized: ChatMessage[] = records.map((record, index) => {
      const id = text(first(record, ['id', 'msgId', 'messageId', 'localId', 'clientMsgId'])) ||
        `${conversationId}-${index + 1}`
      const senderId = text(first(record, ['senderId', 'fromUser', 'sender', 'wxid', 'from'])) || 'unknown'
      const senderName = text(first(record, ['senderName', 'fromName', 'nickname', 'from_nickname', 'sender'])) ||
        (senderId === 'unknown' ? '未知用户' : senderId)
      const content = text(first(record, ['content', 'message', 'msg', 'text', 'body']))
      const time = timestamp(first(record, ['timestamp', 'createTime', 'time', 'msgTime', 'date']))
      const isSelfValue = first(record, ['isSelf', 'isSender', 'fromMe', 'is_outgoing'])
      const isSelf = isSelfValue === true || isSelfValue === 1 || isSelfValue === '1'
      return {
        id,
        conversationId,
        senderId,
        senderName,
        content,
        timestamp: time,
        type: messageType(record),
        isSelf,
        raw: record,
      }
    })

    const times = normalized.map((item) => item.timestamp).filter((item) => item > 0)
    conversations.push({
      id: conversationId,
      name,
      type,
      source: sourceName,
      messageCount: normalized.length,
      startTime: times.length ? Math.min(...times) : null,
      endTime: times.length ? Math.max(...times) : null,
    })
    messages.push(...normalized)
  }

  if (conversations.length === 0) {
    conversations.push({
      id: 'chat-1',
      name: '导入聊天',
      type: 'private',
      source: sourceName,
      messageCount: 0,
      startTime: null,
      endTime: null,
    })
  }

  return { conversations, messages }
}
