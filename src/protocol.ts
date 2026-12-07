// The panel <-> worker contract for the Vibe chat view, declared once.
// src/panel.tsx and src/worker.ts both include this file, so every request name, its input and
// its answer are typed on both sides.

export {}

/** How the agent process is doing right now. */
export type AgentStatus = 'stopped' | 'starting' | 'ready' | 'error'

/** One option of a select the agent offers (model, mode, thinking level). */
export type ConfigChoice = { value: string; name: string; description?: string }

/** One select the agent offers, as `session/new` and `session/config_option` report it. */
export type ConfigOption = {
  id: string
  name: string
  currentValue: string
  options: ConfigChoice[]
}

/** A past conversation the agent knows about, for the session picker. */
export type SessionRow = { sessionId: string; title: string; cwd: string; updatedAt: string }

/**
 * What the worker draws. Items are keyed by id and replaced as the agent streams, so the panel
 * stays a pure function of these values.
 */
export type ChatItem = {
  id: string
  role: 'user' | 'assistant' | 'thought' | 'tool' | 'note' | 'plan'
  /** Markdown for user, assistant, thought and note items. */
  text?: string
  /** Tool name for tool items, the reason for a note. */
  title?: string
  /** Tool or plan status: what the agent last said about it. */
  status?: 'pending' | 'running' | 'done' | 'failed'
  /** Tool input or output, shown in a code block. */
  detail?: string
  /** Plan entries, for plan items. */
  entries?: { content: string; status: 'pending' | 'in_progress' | 'completed' }[]
  /** A tool call id, so an update finds the item it belongs to. */
  toolCallId?: string
}

/** A tool call waiting on the person's decision. */
export type PermissionAsk = {
  id: number
  title: string
  kind: string
  options: { optionId: string; name: string; kind: string }[]
}

/** Everything about the conversation except the messages. */
export type ChatState = {
  agent: AgentStatus
  /** Why the agent is in its current state, when it is not `ready`. */
  detail: string | null
  sessionId: string | null
  title: string | null
  /** The folder the conversation runs in, as the agent sees it. */
  cwd: string | null
  /** A turn is running. */
  busy: boolean
  /** The agent's own name and version, once handshaken. */
  agentName: string | null
  configs: ConfigOption[]
  /** Slash commands the agent offers in this session. */
  commands: string[]
  usage: { used: number; size: number; steps: number; tokens: number } | null
  permission: PermissionAsk | null
  sessions: SessionRow[]
  /** The last failure, until the next request clears it. */
  error: string | null
}

/** What a paused/stopped panel shows: the agent's state plus the transcript it should draw. */
export type ChatSnapshot = { state: ChatState; items: ChatItem[]; seq: number }

/**
 * What the worker pushes while a turn runs. `upserts` replaces items by id and `appends` adds
 * text to an item already drawn, so a streaming answer travels as the new characters only.
 */
export type ChatPatch = {
  seq: number
  /** The transcript was replaced: draw `upserts` alone. */
  reset: boolean
  upserts: ChatItem[]
  appends: { id: string; text: string }[]
}

declare module 'orca' {
  interface PluginRequests {
    /** The conversation as it stands, for the first draw or after a reload. */
    'vibe.snapshot': { input: { sessionId?: string }; output: ChatSnapshot }
    /** Sends one turn. Starts the agent and opens a session when needed. */
    'vibe.prompt': { input: { text: string }; output: ChatState }
    /** Asks the agent to stop the turn it is running. */
    'vibe.cancel': { output: ChatState }
    /** Starts a fresh conversation in the workspace folder. */
    'vibe.newSession': { output: ChatState }
    /** Opens a past conversation, replaying its transcript. */
    'vibe.load': { input: { sessionId: string }; output: ChatState }
    /** Changes one of the agent's options (model, mode, thinking level). */
    'vibe.config': { input: { id: string; value: string }; output: ChatState }
    /** Answers the tool call the agent is waiting on; null refuses it. */
    'vibe.permission': { input: { optionId: string | null }; output: ChatState }
    /** Asks the agent for its recent conversations. */
    'vibe.sessions': { output: { sessions: SessionRow[] } }
    /** Restarts the agent process, keeping the conversation. */
    'vibe.restart': { output: ChatState }
    /** Stops the agent process; the conversation stays in storage. */
    'vibe.stop': { output: ChatState }
  }
  interface PluginPanelEvents {
    /** The conversation's status changed: busy, config, usage, permission, sessions. */
    'vibe.state': ChatState
    /** The transcript grew. */
    'vibe.patch': ChatPatch
  }
}
