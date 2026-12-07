// The conversation: one Mistral Vibe ACP process, the session it is in, the transcript, and the
// patches the panel draws. Everything outside the process (the worker, the panels, tests) talks
// to this through the request handlers src/worker.ts registers.
import type { RpcCallbacks } from './acp'
import { AcpProcess } from './acp'
import type {
  AgentStatus,
  ChatItem,
  ChatPatch,
  ChatSnapshot,
  ChatState,
  ConfigOption,
  PermissionAsk,
  SessionRow
} from './protocol'
import { clip, Transcript } from './transcript'

const PROTOCOL_VERSION = 1
const SETTINGS_DEFAULTS: EngineSettings = { command: 'vibe-acp', wslDistro: '', autoStart: true }
const HANDSHAKE_MS = 20_000
const FLUSH_MS = 120
const STATE_MS = 200
const PERSIST_MS = 1500
const STORED_ITEMS = 120
const STORED_TEXT = 6000

export type EngineSettings = {
  /** How to start the ACP server, for example `vibe-acp` or a full path. */
  command: string
  /** A WSL distribution to run the command in; empty picks one from a WSL workspace path. */
  wslDistro: string
  /** Reopen the last conversation by itself when the panel opens. */
  autoStart: boolean
}

/** The slice of the agent process this engine drives, so a test can stand in for it. */
export type AgentProcess = {
  readonly alive: boolean
  start(): void
  request(method: string, params?: unknown, timeoutMs?: number): Promise<unknown>
  notify(method: string, params?: unknown): void
  kill(): void
}

export type EngineDeps = {
  postState(state: ChatState): void
  postPatch(patch: ChatPatch): void
  storage: { get(key: string): Promise<unknown>; set(key: string, value: unknown): Promise<void> }
  settings(): Promise<EngineSettings>
  /** The focused workspace's folder as Orca records it, or null when nothing is focused. */
  workspacePath(): Promise<string | null>
  log(message: string): void
  /** Test seam: how the agent process is created. */
  createProcess?(options: {
    command: string
    args: string[]
    cwd?: string
    callbacks: RpcCallbacks
  }): AgentProcess
}

type PendingPermission = {
  ask: PermissionAsk
  settle(result: unknown): void
}

/** How to reach the agent on this machine, given where the workspace lives. */
export type Launch = {
  command: string
  args: string[]
  /** The folder the process starts in; unset when that would be a path it cannot read. */
  cwd?: string
  /** The folder as the agent sees it: what a session opens in. */
  dir: string
  wsl: boolean
  /** The distribution, when this goes through wsl.exe. */
  distro?: string
  /** The agent command itself, kept apart from the wsl.exe wrapper that runs it. */
  inner?: { command: string; args: string[] }
}

export class ChatEngine {
  private readonly deps: EngineDeps
  private readonly transcript = new Transcript()
  private process: AgentProcess | null = null
  private status: AgentStatus = 'stopped'
  private detail: string | null = null
  private sessionId: string | null = null
  private title: string | null = null
  private cwd: string | null = null
  private busy = false
  /** The agent is running the session in `sessionId`, not just remembering it. */
  private sessionLive = false
  private agentName: string | null = null
  private configs: ConfigOption[] = []
  private commands: string[] = []
  private usage: ChatState['usage'] = null
  private sessions: SessionRow[] = []
  private error: string | null = null
  private permission: PendingPermission | null = null
  private permissionSeq = 1
  private seq = 0
  private started: Promise<void> | null = null
  /** The turn in flight, and a session switch in flight, so `idle()` can wait on both. */
  private turn: Promise<void> | null = null
  private work: Promise<void> | null = null
  /** Bumped by every start and stop, so a superseded start cannot touch the current process. */
  private generation = 0
  /** The last start failure was a command that could not be found, not an agent that refused. */
  private notFound = false
  private dirty: { reset: boolean; ids: Set<string>; sends: Map<string, ChatItem> } = emptyDirty()
  private lastSent = new Map<string, ChatItem>()
  private flushTimer: ReturnType<typeof setTimeout> | null = null
  private stateTimer: ReturnType<typeof setTimeout> | null = null
  private persistTimer: ReturnType<typeof setTimeout> | null = null

  constructor(deps: EngineDeps) {
    this.deps = deps
  }

  // ---------------------------------------------------------------- state

  async snapshot(requested?: string): Promise<ChatSnapshot> {
    if (this.transcript.all.length === 0 && !this.process) {
      const stored = await this.readStored()
      if (stored && (!requested || stored.sessionId === requested)) {
        this.transcript.load(stored.items)
        this.sessionId = stored.sessionId
        this.title = stored.title ?? null
        this.cwd = stored.cwd ?? null
        this.sessionLive = false
        this.clearSent()
      }
    }
    return { state: this.state(), items: this.transcript.all.map((item) => ({ ...item })), seq: this.seq }
  }

  state(): ChatState {
    return {
      agent: this.status,
      detail: this.detail,
      sessionId: this.sessionId,
      title: this.title,
      cwd: this.cwd,
      busy: this.busy,
      agentName: this.agentName,
      configs: this.configs.map((config) => ({ ...config, options: [...config.options] })),
      commands: [...this.commands],
      usage: this.usage,
      permission: this.permission ? { ...this.permission.ask, options: [...this.permission.ask.options] } : null,
      sessions: this.sessions,
      error: this.error
    }
  }

  // ---------------------------------------------------------------- requests

  async prompt(text: string): Promise<ChatState> {
    const trimmed = text.trim()
    if (!trimmed) return this.state()
    this.error = null
    await this.ensureStarted()
    if (!this.ready()) return this.state()
    if (this.busy) throw new Error('A turn is already running. Stop it before sending another.')
    // A session switch started by New chat, Restart or a click in the list must finish first,
    // or this would send a second session/load and replay the conversation twice.
    await this.settledSessionSwitch()
    // A fresh engine has no session; one that was stopped or restarted needs the saved
    // conversation replayed into the new process before it can continue it.
    if (!this.sessionId) await this.openSession(null)
    else if (!this.sessionLive) await this.openSession(this.sessionId)

    this.collect(this.transcript.addUser(trimmed))
    this.busy = true
    this.publish()
    // A turn outlives a panel request's 30 s deadline, so it reports itself through posts.
    this.turn = this.track(this.runTurn(trimmed))
    return this.state()
  }

  private async settledSessionSwitch(): Promise<void> {
    if (this.work) await this.work.catch(() => undefined)
  }

  /** Resolves once nothing is in flight: the answer a turn and a session switch end on. */
  async idle(): Promise<void> {
    while (this.turn || this.work) {
      const inFlight = [this.turn, this.work].filter((promise): promise is Promise<void> => promise !== null)
      await Promise.all(inFlight.map((promise) => promise.catch(() => undefined)))
    }
  }

  private async runTurn(text: string): Promise<void> {
    try {
      const answer = (await this.process?.request('session/prompt', {
        sessionId: this.sessionId,
        prompt: [{ type: 'text', text }]
      })) as { stopReason?: string } | undefined
      this.noteStopReason(answer?.stopReason)
    } catch (failure) {
      this.error = message(failure)
      this.collect(this.transcript.note(`The turn failed: ${this.error}`, 'warning'))
    } finally {
      this.busy = false
      this.settlePermission(null)
      this.publish()
      this.flush()
      await this.persist()
    }
  }

  /** Follows a promise so `idle()` can wait for it and a failure still reaches the panel. */
  private track(promise: Promise<void>): Promise<void> {
    const tracked = promise
      .catch((failure) => {
        this.error = message(failure)
        this.publish()
      })
      .finally(() => {
        if (this.turn === tracked) this.turn = null
        if (this.work === tracked) this.work = null
      })
    return tracked
  }

  async cancel(): Promise<ChatState> {
    if (this.busy && this.sessionId) {
      this.process?.notify('session/cancel', { sessionId: this.sessionId })
    }
    return this.state()
  }

  async newSession(): Promise<ChatState> {
    this.error = null
    await this.ensureStarted()
    if (!this.ready()) return this.state()
    this.work = this.track(this.openSession(null))
    return this.state()
  }

  async load(sessionId: string): Promise<ChatState> {
    if (!sessionId) return this.state()
    this.error = null
    await this.ensureStarted()
    if (!this.ready()) return this.state()
    if (this.sessionId === sessionId && this.transcript.all.length > 0 && this.sessionLive) {
      return this.state()
    }
    this.status = 'ready'
    this.work = this.track(this.openSession(sessionId))
    return this.state()
  }

  async setConfig(id: string, value: string): Promise<ChatState> {
    await this.ensureStarted()
    if (!this.ready() || !this.sessionId) return this.state()
    await this.settledSessionSwitch()
    if (!this.sessionLive) await this.openSession(this.sessionId)
    this.error = null
    try {
      const answer = (await this.process?.request('session/set_config_option', {
        sessionId: this.sessionId,
        configId: id,
        value
      })) as { configOptions?: unknown } | undefined
      this.configs = readConfigs(answer?.configOptions) ?? this.configs
    } catch (failure) {
      this.error = message(failure)
    }
    this.publish()
    return this.state()
  }

  async answerPermission(optionId: string | null): Promise<ChatState> {
    const pending = this.permission
    if (!pending) return this.state()
    this.permission = null
    this.publish()
    pending.settle(
      optionId
        ? { outcome: { outcome: 'selected', optionId } }
        : { outcome: { outcome: 'cancelled' } }
    )
    this.collect(
      this.transcript.note(
        allowed(pending.ask, optionId)
          ? `You allowed: ${pending.ask.title}`
          : `You refused: ${pending.ask.title}`,
        'info'
      )
    )
    return this.state()
  }

  async listSessions(): Promise<SessionRow[]> {
    await this.ensureStarted()
    if (!this.ready()) return this.sessions
    await this.refreshSessions()
    return this.sessions
  }

  async restart(): Promise<ChatState> {
    const session = this.sessionId
    const items = this.transcript.all.map((item) => ({ ...item }))
    this.stopProcess('restarting')
    this.error = null
    this.status = 'starting'
    if (session) {
      // Keep the picture while the agent replays the conversation it stored.
      this.sessionId = session
      this.transcript.load(items)
      this.clearSent()
    }
    this.publish()
    this.work = this.track(this.reopen(session))
    return this.state()
  }

  private async reopen(session: string | null): Promise<void> {
    await this.ensureStarted()
    if (!this.ready()) return
    await this.openSession(session)
  }

  async stop(): Promise<ChatState> {
    this.stopProcess('stopped by you')
    this.status = 'stopped'
    this.detail = null
    this.busy = false
    this.publish()
    return this.state()
  }

  dispose(): void {
    this.sessionLive = false
    if (this.flushTimer) clearTimeout(this.flushTimer)
    if (this.persistTimer) clearTimeout(this.persistTimer)
    if (this.stateTimer) clearTimeout(this.stateTimer)
    this.flushTimer = null
    this.persistTimer = null
    this.stateTimer = null
    this.stopProcess('the worker stopped')
  }

  // ---------------------------------------------------------------- lifecycle

  /**
   * True when the agent can take a request. When it cannot, its failure is put in `error` for the
   * panel to draw; a chat view shows the reason and a way to retry rather than throwing.
   */
  private ready(): boolean {
    if (this.process?.alive) return true
    this.error = this.detail ?? this.error ?? 'The agent is not running.'
    this.publish()
    return false
  }

  private ensureStarted(): Promise<void> {
    if (this.process?.alive && this.status === 'ready') return Promise.resolve()
    if (this.started) return this.started
    this.started = this.start().finally(() => {
      this.started = null
    })
    return this.started
  }

  private async start(): Promise<void> {
    const settings = { ...SETTINGS_DEFAULTS, ...(await this.deps.settings()) }
    const desktopCwd = (await this.deps.workspacePath()) ?? null
    const launch = resolveLaunch(settings, desktopCwd)
    const generation = ++this.generation
    this.status = 'starting'
    this.publish()

    if (await this.launch(launch, generation)) return

    // A GUI-launched Orca and `wsl.exe` both come with a bare PATH: `vibe-acp`, which a Vibe
    // install puts in ~/.local/bin, is found through the person's login shell instead. Only a
    // command that could not be found is worth that retry.
    const firstError = this.error
    const retry = this.notFound && generation === this.generation ? withLoginShell(launch) : null
    if (retry) {
      this.deps.log(`retrying ${launch.command} through a login shell`)
      if (await this.launch(retry, generation)) return
      // The shell's own failure would hide the reason the first attempt gave.
      if (generation === this.generation) this.error = firstError
    }

    if (generation !== this.generation) return
    this.status = 'error'
    this.detail = this.error
    this.publish()
  }

  /** Starts one command line and handshakes; false when it could not be reached. */
  private async launch(launch: Launch, generation: number): Promise<boolean> {
    this.notFound = false
    this.detail = launch.wsl ? `starting in WSL: ${launch.command} ${launch.args.join(' ')}` : null
    if (launch.wsl) this.publish()

    const callbacks: RpcCallbacks = {
      onNotification: (method, params) => this.onNotification(method, params),
      onRequest: (method, params) => this.onRequest(method, params),
      onExit: (reason) => this.onExit(reason),
      onLog: (line) => this.deps.log(line)
    }
    const process =
      this.deps.createProcess?.({ command: launch.command, args: launch.args, cwd: launch.cwd, callbacks }) ??
      new AcpProcess({
        command: launch.command,
        args: launch.args,
        cwd: launch.cwd,
        callbacks,
        requestTimeoutMs: 0
      })
    this.process = process
    this.cwd = launch.dir
    process.start()

    try {
      const handshake = (await process.request('initialize', {
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false
        },
        clientInfo: { name: 'orca-mistral-vibe-chat', title: 'Orca Mistral Vibe Chat', version: '0.1.0' }
      }, HANDSHAKE_MS)) as { agentInfo?: { name?: string; title?: string; version?: string } } | undefined
      if (generation !== this.generation) {
        // Stopped or restarted while the handshake ran: this child belongs to nobody.
        this.discard(process)
        return false
      }
      const info = handshake?.agentInfo
      this.agentName = info?.title ?? info?.name ?? 'Mistral Vibe'
      if (info?.version) this.agentName = `${this.agentName} ${info.version}`
      this.status = 'ready'
      this.detail = null
      this.error = null
      this.publish()
      return true
    } catch (failure) {
      if (generation !== this.generation) {
        this.discard(process)
        return false
      }
      this.error = message(failure)
      this.notFound = /ENOENT|ENOTFOUND|not found|could not start|no such file/i.test(this.error)
      this.discard(process)
      return false
    }
  }

  /** Ends one start attempt without touching a newer process or the generation counter. */
  private discard(process: AgentProcess): void {
    process.kill()
    if (this.process === process) this.process = null
    this.sessionLive = false
    this.started = null
    this.settlePermission(null)
  }

  /** Opens a fresh session, or replays an existing one when `sessionId` is given. */
  private async openSession(sessionId: string | null): Promise<void> {
    const process = this.process
    if (!process?.alive) throw new Error(this.error ?? 'The agent is not running.')
    this.sessionId = sessionId
    this.sessionLive = false
    this.settlePermission(null)
    this.transcript.clear()
    this.clearSent()
    this.configs = []
    this.commands = []
    this.usage = null
    this.title = null
    this.collectReset()
    this.publish()
    this.flush()

    const params = { cwd: this.cwd ?? '.', mcpServers: [] as unknown[] }
    let answer: { sessionId?: string; configOptions?: unknown } | undefined
    try {
      answer = (await process.request(
        sessionId ? 'session/load' : 'session/new',
        sessionId ? { ...params, sessionId } : params
      )) as { sessionId?: string; configOptions?: unknown } | undefined
    } catch (failure) {
      // The agent has no such session: leave nothing pointing at it, so the next turn starts
      // cleanly instead of retrying a conversation this process never loaded.
      this.sessionId = null
      this.sessionLive = false
      this.flush()
      this.publish()
      throw failure
    }

    if (!sessionId && answer?.sessionId) this.sessionId = answer.sessionId
    this.sessionLive = true
    this.configs = readConfigs(answer?.configOptions) ?? []
    this.flush()
    await this.persist()
    this.publish()
  }

  private stopProcess(reason: string): void {
    this.generation += 1
    this.sessionLive = false
    this.started = null
    this.settlePermission(null)
    const process = this.process
    this.process = null
    process?.kill()
    this.deps.log(`agent ${reason}`)
    if (this.status !== 'error') this.status = 'stopped'
    this.detail = null
    this.busy = false
  }

  private onExit(reason: string): void {
    this.process = null
    this.status = 'error'
    this.detail = reason
    this.error = reason
    this.busy = false
    this.settlePermission(null)
    this.publish()
  }

  // ---------------------------------------------------------------- agent messages

  private onNotification(method: string, params: Record<string, unknown>): void {
    if (method !== 'session/update') {
      this.deps.log(`agent notification ${method}`)
      return
    }
    const sessionId = typeof params.sessionId === 'string' ? params.sessionId : null
    if (sessionId && this.sessionId && sessionId !== this.sessionId) return
    const update = params.update
    if (!update || typeof update !== 'object') return
    this.collect(this.transcript.apply(update as Record<string, unknown>))
    this.noteUpdate(update as Record<string, unknown>)
    if (this.noteChanged) {
      this.noteChanged = false
      // Usage arrives with almost every chunk; coalesce it, the panel already has the transcript.
      this.publishSoon()
    }
  }

  private noteChanged = false

  /** What an update says about the session itself rather than its messages. */
  private noteUpdate(update: Record<string, unknown>): void {
    switch (update.sessionUpdate) {
      case 'session_info_update': {
        if (typeof update.title === 'string' && update.title !== this.title) {
          this.title = update.title
          this.noteChanged = true
        }
        break
      }
      case 'usage_update': {
        const meta = (update._meta ?? {}) as Record<string, unknown>
        this.usage = {
          used: number(update.used),
          size: number(update.size),
          steps: number(meta.steps),
          tokens: number(meta.totalTokens)
        }
        this.noteChanged = true
        break
      }
      case 'available_commands_update': {
        const list = Array.isArray(update.availableCommands) ? update.availableCommands : []
        this.commands = list
          .map((entry) => (entry && typeof entry === 'object' ? String((entry as { name?: unknown }).name ?? '') : ''))
          .filter(Boolean)
        this.noteChanged = true
        break
      }
      case 'current_mode_update':
      case 'config_option_update': {
        const configs = readConfigs(update.configOptions)
        if (configs) this.configs = configs
        else if (typeof update.currentModeId === 'string') this.setConfigValue('mode', update.currentModeId)
        this.noteChanged = true
        break
      }
      default:
        break
    }
  }

  private setConfigValue(id: string, value: string): void {
    this.configs = this.configs.map((config) => (config.id === id ? { ...config, currentValue: value } : config))
  }

  private async onRequest(method: string, params: Record<string, unknown>): Promise<unknown> {
    if (method === 'session/request_permission') return this.ask(params)
    this.deps.log(`agent asked for ${method}, which this plugin does not answer`)
    throw Object.assign(new Error(`this plugin does not support ${method}`), { code: -32601 })
  }

  /** Holds the agent's turn until the person answers in the panel. */
  private ask(params: Record<string, unknown>): Promise<unknown> {
    const toolCall = (params.toolCall ?? {}) as Record<string, unknown>
    const options = Array.isArray(params.options) ? params.options : []
    const ask: PermissionAsk = {
      id: this.permissionSeq++,
      title: typeof toolCall.title === 'string' ? toolCall.title : 'Tool call',
      kind: typeof toolCall.kind === 'string' ? toolCall.kind : 'other',
      options: options.map((option) => {
        const row = (option ?? {}) as Record<string, unknown>
        return {
          optionId: String(row.optionId ?? ''),
          name: String(row.name ?? 'Allow'),
          kind: String(row.kind ?? 'allow_once')
        }
      })
    }
    return new Promise<unknown>((resolve) => {
      // Vibe asks one at a time; if a second arrives, the first is refused rather than left
      // hanging, which would wedge the turn it belongs to.
      this.settlePermission(null)
      this.permission = { ask, settle: resolve }
      this.publish()
    })
  }

  private settlePermission(optionId: string | null): void {
    const pending = this.permission
    if (!pending) return
    this.permission = null
    pending.settle(
      optionId ? { outcome: { outcome: 'selected', optionId } } : { outcome: { outcome: 'cancelled' } }
    )
  }

  private noteStopReason(reason: string | undefined): void {
    if (!reason || reason === 'end_turn') return
    if (reason === 'cancelled') {
      this.collect(this.transcript.note('You stopped this turn.', 'info'))
      return
    }
    this.collect(this.transcript.note(`The turn ended: ${reason.replace(/_/g, ' ')}.`, 'warning'))
  }

  private async refreshSessions(): Promise<void> {
    if (!this.process?.alive) return
    try {
      const answer = (await this.process.request('session/list', {})) as { sessions?: unknown } | undefined
      const rows = Array.isArray(answer?.sessions) ? answer.sessions : []
      this.sessions = rows
        .map((row) => readSession(row))
        .filter((row): row is SessionRow => row !== null)
        .slice(0, 30)
    } catch (failure) {
      this.deps.log(`session/list failed: ${message(failure)}`)
    }
  }

  // ---------------------------------------------------------------- drawing

  private collect(items: ChatItem[]): void {
    for (const item of items) {
      this.dirty.ids.add(item.id)
      this.dirty.sends.set(item.id, item)
    }
    if (items.length > 0) this.publishPatchSoon()
  }

  /** Tells the panel the transcript is gone, before a replay fills it in. */
  private collectReset(): void {
    this.dirty.reset = true
    this.dirty.sends.clear()
    this.dirty.ids.clear()
    this.lastSent.clear()
    this.publishPatchSoon()
  }

  private publishPatchSoon(): void {
    if (this.flushTimer) return
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null
      this.flush()
    }, FLUSH_MS)
  }

  /** Sends what changed since the last patch: whole items, and the new characters of a message. */
  flush(): void {
    const dirty = this.dirty
    if (!dirty.reset && dirty.ids.size === 0) return
    this.dirty = emptyDirty()
    const upserts: ChatItem[] = []
    const appends: { id: string; text: string }[] = []
    for (const id of dirty.ids) {
      const item = dirty.sends.get(id)
      if (!item) continue
      const previous = this.lastSent.get(id)
      const grown = previous && typeof previous.text === 'string' && typeof item.text === 'string'
        ? item.text.startsWith(previous.text)
          ? item.text.slice(previous.text.length)
          : null
        : null
      const sameShape = previous !== undefined && sameExceptText(previous, item)
      if (previous && grown !== null && sameShape) {
        if (grown) appends.push({ id, text: grown })
        this.lastSent.set(id, { ...item })
        continue
      }
      upserts.push({ ...item })
      this.lastSent.set(id, { ...item })
    }
    if (!dirty.reset && upserts.length === 0 && appends.length === 0) return
    this.seq += 1
    this.deps.postPatch({ seq: this.seq, reset: dirty.reset, upserts, appends })
    this.schedulePersist()
  }

  private clearSent(): void {
    this.lastSent.clear()
    this.dirty = emptyDirty()
  }

  /** Posts the state now: for a turn starting or ending, or an approval to show. */
  private publish(): void {
    if (this.stateTimer) clearTimeout(this.stateTimer)
    this.stateTimer = null
    this.deps.postState(this.state())
  }

  /** Posts the state at most every `STATE_MS`, for updates that ride along with a turn. */
  private publishSoon(): void {
    if (this.stateTimer) return
    this.stateTimer = setTimeout(() => {
      this.stateTimer = null
      this.deps.postState(this.state())
    }, STATE_MS)
  }

  // ---------------------------------------------------------------- storage

  private schedulePersist(): void {
    if (this.persistTimer) return
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null
      void this.persist()
    }, PERSIST_MS)
  }

  private async persist(): Promise<void> {
    const items = this.transcript.all
      .slice(-STORED_ITEMS)
      .map((item) => ({ ...item, text: item.text ? clip(item.text, STORED_TEXT) : item.text }))
    try {
      await this.deps.storage.set('conversation', {
        sessionId: this.sessionId,
        title: this.title,
        cwd: this.cwd,
        items
      })
    } catch (failure) {
      this.deps.log(`could not save the conversation: ${message(failure)}`)
    }
  }

  private async readStored(): Promise<{ sessionId: string; title: string | null; cwd: string | null; items: ChatItem[] } | null> {
    try {
      const stored = (await this.deps.storage.get('conversation')) as Record<string, unknown> | null
      if (!stored || typeof stored.sessionId !== 'string' || !Array.isArray(stored.items)) return null
      return {
        sessionId: stored.sessionId,
        title: typeof stored.title === 'string' ? stored.title : null,
        cwd: typeof stored.cwd === 'string' ? stored.cwd : null,
        items: stored.items as ChatItem[]
      }
    } catch {
      return null
    }
  }
}

/** Whether the answer the person gave allows the tool call, judged by the option they picked. */
function allowed(ask: PermissionAsk, optionId: string | null): boolean {
  if (!optionId) return false
  const option = ask.options.find((choice) => choice.optionId === optionId)
  return option ? option.kind.startsWith('allow') : true
}

function sameExceptText(a: ChatItem, b: ChatItem): boolean {
  return (
    a.title === b.title &&
    a.status === b.status &&
    a.detail === b.detail &&
    a.role === b.role &&
    JSON.stringify(a.entries ?? null) === JSON.stringify(b.entries ?? null)
  )
}

function emptyDirty(): { reset: boolean; ids: Set<string>; sends: Map<string, ChatItem> } {
  return { reset: false, ids: new Set(), sends: new Map() }
}

/** Reads the agent's config options, which `session/new` and `set_config_option` both return. */
export function readConfigs(value: unknown): ConfigOption[] | null {
  if (!Array.isArray(value)) return null
  const configs: ConfigOption[] = []
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') continue
    const row = entry as Record<string, unknown>
    if (typeof row.id !== 'string') continue
    const options = Array.isArray(row.options)
      ? row.options.map((option) => {
          const choice = (option ?? {}) as Record<string, unknown>
          return {
            value: String(choice.value ?? ''),
            name: String(choice.name ?? choice.value ?? ''),
            description: typeof choice.description === 'string' ? choice.description : undefined
          }
        })
      : []
    configs.push({
      id: row.id,
      name: typeof row.name === 'string' ? row.name : row.id,
      currentValue: String(row.currentValue ?? ''),
      options
    })
  }
  return configs
}

function readSession(value: unknown): SessionRow | null {
  if (!value || typeof value !== 'object') return null
  const row = value as Record<string, unknown>
  if (typeof row.sessionId !== 'string') return null
  return {
    sessionId: row.sessionId,
    title: typeof row.title === 'string' && row.title ? row.title : 'Untitled conversation',
    cwd: typeof row.cwd === 'string' ? row.cwd : '',
    updatedAt: typeof row.updatedAt === 'string' ? row.updatedAt : ''
  }
}

/**
 * Where and how to start the agent. A workspace that Orca records as a WSL path (the plugin
 * worker runs on the desktop machine, the workspace does not) starts the agent inside that
 * distribution, with the folder translated to its Linux path.
 */
export function resolveLaunch(
  settings: EngineSettings,
  workspacePath: string | null,
  on: string = platform()
): Launch {
  const parts = splitCommand(settings.command || SETTINGS_DEFAULTS.command)
  const command = parts[0] ?? SETTINGS_DEFAULTS.command
  const args = parts.slice(1)
  const wslPath = workspacePath ? asWslPath(workspacePath) : null
  const distro = settings.wslDistro.trim() || wslPath?.distro || ''
  if (on !== 'win32' || !distro) {
    const dir = workspacePath || process.cwd()
    return { command, args, cwd: dir, dir, wsl: false }
  }
  // Inside WSL the folder must be a Linux path: a WSL share keeps its own, a Windows drive
  // becomes /mnt/<drive>/….
  const dir =
    wslPath && wslPath.distro === distro
      ? wslPath.path
      : (workspacePath ? asWslMountPath(workspacePath) : null) ?? workspacePath ?? '.'
  return {
    command: 'wsl.exe',
    args: ['-d', distro, '--cd', dir, '--', command, ...args],
    dir,
    wsl: true,
    distro,
    inner: { command, args }
  }
}

/**
 * The same command line, run through a login shell so it sees the PATH the person sees:
 * `bash -lc 'exec "$@"' _ <command> <args…>` passes the command as arguments, so nothing is
 * re-quoted and the shell is replaced by the agent.
 */
export function withLoginShell(launch: Launch): Launch | null {
  const agent = launch.inner ?? { command: launch.command, args: launch.args }
  const shell = ['bash', '-lc', 'exec "$@"', '_', agent.command, ...agent.args]
  if (launch.wsl) {
    if (!launch.distro) return null
    return { ...launch, args: ['-d', launch.distro, '--cd', launch.dir, '--', ...shell] }
  }
  return { ...launch, command: 'bash', args: shell.slice(1) }
}

/** `C:\Users\me\repo` as `/mnt/c/Users/me/repo`, the path the same folder has inside WSL. */
export function asWslMountPath(path: string): string | null {
  const match = /^([A-Za-z]):[\\/](.*)$/.exec(path)
  if (!match) return null
  const rest = match[2].replace(/\\/g, '/').replace(/\/+$/, '')
  return `/mnt/${match[1].toLowerCase()}/${rest}`.replace(/\/+$/, '')
}

/** `\\wsl.localhost\Ubuntu\home\me\repo` as `{ distro: 'Ubuntu', path: '/home/me/repo' }`. */
export function asWslPath(path: string): { distro: string; path: string } | null {
  const match = /^[\\/]{2}(?:wsl\$|wsl\.localhost)[\\/]([^\\/]+)[\\/]?(.*)$/i.exec(path)
  if (!match) return null
  const rest = match[2].replace(/\\/g, '/').replace(/\/+$/, '')
  return { distro: match[1], path: `/${rest}`.replace(/\/+$/, '') || '/' }
}

/** Splits a command line the way a shell would for quotes, without running a shell. */
export function splitCommand(line: string): string[] {
  const parts: string[] = []
  let current = ''
  let quote: '"' | "'" | null = null
  let has = false
  for (const char of line) {
    if (quote) {
      if (char === quote) quote = null
      else current += char
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      has = true
      continue
    }
    if (char === ' ' || char === '\t') {
      if (has || current) {
        parts.push(current)
        current = ''
        has = false
      }
      continue
    }
    current += char
  }
  if (has || current) parts.push(current)
  return parts
}

function platform(): string {
  return typeof process === 'undefined' ? 'linux' : process.platform
}

function message(failure: unknown): string {
  if (failure instanceof Error) return failure.message
  return String(failure)
}

function number(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}
