// Turns the agent's `session/update` notifications into chat items: one item per message, per
// thought and per tool call, so the panel draws a conversation rather than a log.
import type { ChatItem } from './protocol'

/** The cap on one item's text, so one huge tool output cannot crowd out the rest. */
export const MAX_TEXT = 24_000
/** The cap on one tool's input/output block. */
export const MAX_DETAIL = 8_000

export type TranscriptChange = {
  /** The transcript was replaced, so the panel draws `upserts` alone. */
  reset: boolean
  upserts: ChatItem[]
  appends: { id: string; text: string }[]
}

const NO_CHANGE: TranscriptChange = { reset: false, upserts: [], appends: [] }

/** The conversation the agent has shown so far, keyed the way the agent keys it. */
export class Transcript {
  private items: ChatItem[] = []
  private index = new Map<string, ChatItem>()
  private planId: string | null = null
  private localUser = 0
  private localNote = 0

  get all(): ChatItem[] {
    return this.items
  }

  /** Drops everything: a new session, or a replay starting over. */
  clear(): void {
    this.items = []
    this.index = new Map()
    this.planId = null
  }

  /** Draws a transcript saved earlier, keeping the item ids an update would target. */
  load(items: ChatItem[]): void {
    this.items = []
    this.index = new Map()
    for (const item of items) this.put({ ...item })
    this.planId = this.index.has('plan') ? 'plan' : null
    // Keep new local ids clear of the ones the stored transcript already used.
    this.localUser = highest(items, 'user:local-')
    this.localNote = highest(items, 'note:local-')
  }

  /** Adds what the person sent. Vibe echoes a turn only when it replays a session. */
  addUser(text: string): TranscriptChange {
    this.localUser += 1
    return this.upsert({ id: `user:local-${this.localUser}`, role: 'user', text })
  }

  /** Adds a line this plugin wrote, such as a refusal or a failure. */
  note(text: string, tone: 'info' | 'warning'): TranscriptChange {
    this.localNote += 1
    return this.upsert({ id: `note:local-${this.localNote}`, role: 'note', title: tone, text })
  }

  /** Applies one `session/update`. Returns what the panel must redraw. */
  apply(update: Record<string, unknown>): TranscriptChange {
    switch (update.sessionUpdate) {
      case 'user_message_chunk':
        return this.appendText(update, 'user', 'user')
      case 'agent_message_chunk':
        return this.appendText(update, 'assistant', 'assistant')
      case 'agent_thought_chunk':
        return this.appendText(update, 'thought', 'thought')
      case 'tool_call':
        return this.upsert(this.toolCall(update))
      case 'tool_call_update':
        return this.toolCallUpdate(update)
      case 'plan':
        return this.plan(update)
      default:
        return NO_CHANGE
    }
  }

  private appendText(update: Record<string, unknown>, role: ChatItem['role'], prefix: string): TranscriptChange {
    const text = contentText(update.content)
    if (!text) return NO_CHANGE
    const messageId = typeof update.messageId === 'string' && update.messageId ? update.messageId : role
    const id = `${prefix}:${messageId}`
    const existing = this.index.get(id)
    if (!existing) {
      return this.upsert({ id, role, text: clip(text, MAX_TEXT) })
    }
    const grown = clip((existing.text ?? '') + text, MAX_TEXT)
    if (grown === existing.text) return NO_CHANGE
    existing.text = grown
    return { reset: false, upserts: [{ ...existing }], appends: [{ id, text: grown }] }
  }

  private toolCall(update: Record<string, unknown>): ChatItem {
    const toolCallId = String(update.toolCallId ?? 'tool')
    const meta = (update._meta ?? {}) as Record<string, unknown>
    const title = typeof update.title === 'string' && update.title ? update.title : String(meta.tool_name ?? 'Tool')
    return {
      id: `tool:${toolCallId}`,
      role: 'tool',
      toolCallId,
      title,
      status: toolStatus(update.status),
      detail: clip(detailText(update.rawInput) || contentText(update.content), MAX_DETAIL)
    }
  }

  private toolCallUpdate(update: Record<string, unknown>): TranscriptChange {
    const toolCallId = String(update.toolCallId ?? 'tool')
    const id = `tool:${toolCallId}`
    const existing = this.index.get(id)
    const meta = (update._meta ?? {}) as Record<string, unknown>
    const status = toolStatus(update.status) ?? existing?.status
    const detail = clip(
      detailText(update.rawOutput) || contentText(update.content) || contentText(update.rawInput),
      MAX_DETAIL
    )
    const title =
      typeof update.title === 'string' && update.title
        ? update.title
        : (existing?.title ?? String(meta.tool_name ?? 'Tool'))
    const next: ChatItem = {
      id,
      role: 'tool',
      toolCallId,
      title,
      status: status ?? 'done',
      detail: detail || existing?.detail
    }
    return this.upsert(next)
  }

  private plan(update: Record<string, unknown>): TranscriptChange {
    const entries = Array.isArray(update.entries) ? update.entries : []
    const view = entries.map((entry) => {
      const row = (entry ?? {}) as Record<string, unknown>
      const status = row.status === 'completed' || row.status === 'in_progress' ? row.status : 'pending'
      return { content: String(row.content ?? ''), status }
    }) as ChatItem['entries']
    const item: ChatItem = { id: this.planId ?? 'plan', role: 'plan', title: 'Plan', entries: view }
    this.planId = item.id
    return this.upsert(item)
  }

  private upsert(item: ChatItem): TranscriptChange {
    const existing = this.index.get(item.id)
    const merged: ChatItem = existing ? { ...existing, ...item } : item
    if (existing && sameItem(existing, merged)) return NO_CHANGE
    this.put(merged)
    return { reset: false, upserts: [{ ...merged }], appends: [] }
  }

  private put(item: ChatItem): void {
    const existing = this.index.get(item.id)
    if (existing) {
      Object.assign(existing, item)
      return
    }
    this.index.set(item.id, item)
    this.items.push(item)
  }
}

/** The highest N among ids shaped `<prefix>N`, so new local ids never reuse one. */
function highest(items: ChatItem[], prefix: string): number {
  let found = 0
  for (const item of items) {
    if (!item.id.startsWith(prefix)) continue
    const value = Number(item.id.slice(prefix.length))
    if (Number.isFinite(value) && value > found) found = value
  }
  return found
}

function sameItem(a: ChatItem, b: ChatItem): boolean {
  return (
    a.text === b.text &&
    a.title === b.title &&
    a.status === b.status &&
    a.detail === b.detail &&
    JSON.stringify(a.entries ?? null) === JSON.stringify(b.entries ?? null)
  )
}

function toolStatus(status: unknown): ChatItem['status'] | undefined {
  switch (status) {
    case 'pending':
      return 'pending'
    case 'in_progress':
      return 'running'
    case 'completed':
      return 'done'
    case 'failed':
      return 'failed'
    default:
      return undefined
  }
}

/** The text of an ACP content block or an array of tool call content blocks. */
export function contentText(content: unknown, depth = 0): string {
  if (content == null || depth > 4) return ''
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((entry) => contentText(entry, depth + 1))
      .filter(Boolean)
      .join('\n')
  }
  if (typeof content !== 'object') return ''
  const block = content as Record<string, unknown>
  if (typeof block.text === 'string') return block.text
  if (typeof block.newText === 'string') {
    const path = typeof block.path === 'string' ? block.path : 'file'
    return `${path}\n${block.newText}`
  }
  if (block.content !== undefined) return contentText(block.content, depth + 1)
  if (block.type === 'image' || block.type === 'audio') return `[${String(block.type)}]`
  return ''
}

/** A tool's input or output as readable text, whichever shape the agent used. */
export function detailText(value: unknown): string {
  if (value == null) return ''
  if (typeof value === 'string') return value
  if (typeof value !== 'object') return String(value)
  const record = value as Record<string, unknown>
  const parts: string[] = []
  if (typeof record.command === 'string') parts.push(record.command)
  if (typeof record.stdout === 'string' && record.stdout.trim()) parts.push(record.stdout.trimEnd())
  if (typeof record.stderr === 'string' && record.stderr.trim()) parts.push(record.stderr.trimEnd())
  if (typeof record.output === 'string' && record.output.trim()) parts.push(record.output.trimEnd())
  if (parts.length > 0) return parts.join('\n')
  if (record.path !== undefined && record.newText === undefined && record.command === undefined) {
    return String(record.path)
  }
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return ''
  }
}

export function clip(text: string, limit: number): string {
  if (text.length <= limit) return text
  return `${text.slice(0, limit)}\n… (${text.length - limit} more characters)`
}
