// A JSON-RPC 2.0 client over an agent's stdio, framed as one JSON object per line: the
// transport Agent Client Protocol (https://agentclientprotocol.com) is spoken over, and what
// Mistral Vibe's `vibe-acp` mode answers on.
import { spawn, type ChildProcess } from 'node:child_process'

export type RpcId = string | number

export type RpcCallbacks = {
  /** A notification the agent sent: no answer expected. */
  onNotification(method: string, params: Record<string, unknown>): void
  /** A request the agent sent: answer it, or throw to refuse it with the error's message. */
  onRequest(method: string, params: Record<string, unknown>): Promise<unknown>
  /** The agent process ended, by itself or through `kill()`. */
  onExit(reason: string): void
  /** One line from the agent's stderr, for `orca plugin logs`. */
  onLog(line: string): void
}

export type AcpOptions = {
  command: string
  args?: string[]
  cwd?: string
  env?: Record<string, string | undefined>
  callbacks: RpcCallbacks
  /** Milliseconds a single request may take; the default suits prompts of any length. */
  requestTimeoutMs?: number
}

type Pending = {
  method: string
  resolve(value: unknown): void
  reject(error: Error): void
  timer: ReturnType<typeof setTimeout> | null
}

export class AcpError extends Error {
  readonly code: number
  readonly data: unknown

  constructor(method: string, code: number, message: string, data?: unknown) {
    super(`${method}: ${message}`)
    this.name = 'AcpError'
    this.code = code
    this.data = data
  }
}

export class AcpProcess {
  private child: ChildProcess | null = null
  private buffer = ''
  private nextId = 1
  private pending = new Map<string, Pending>()
  private stopped = false
  private exited = false
  private readonly options: AcpOptions

  constructor(options: AcpOptions) {
    this.options = options
  }

  get alive(): boolean {
    return this.child !== null && !this.exited && !this.stopped
  }

  start(): void {
    if (this.child) return
    const child = spawn(this.options.command, this.options.args ?? [], {
      cwd: this.options.cwd,
      env: { ...process.env, ...this.options.env },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    })
    this.child = child
    this.exited = false
    this.stopped = false
    child.stdout.on('data', (chunk) => this.consume(chunk.toString()))
    child.stderr.on('data', (chunk) => this.onStderr(chunk.toString()))
    // A pipe to a process that just died raises EPIPE on write; without a listener that is an
    // uncaught error event, which would take the whole worker down mid-turn.
    child.stdin.on('error', (error) => this.finish(`the agent's stdin failed: ${error.message}`))
    child.on('error', (error) => this.finish(`could not start ${this.options.command}: ${error.message}`))
    child.on('exit', (code, signal) => {
      this.finish(signal ? `${this.options.command} exited on ${signal}` : `${this.options.command} exited with code ${code}`)
    })
  }

  /** Sends a request and resolves with the agent's result. */
  request(method: string, params?: unknown, timeoutMs?: number): Promise<unknown> {
    if (!this.alive) return Promise.reject(new Error(`${method}: the agent is not running`))
    const id = String(this.nextId++)
    const timeout = timeoutMs ?? this.options.requestTimeoutMs ?? 0
    return new Promise<unknown>((resolve, reject) => {
      const timer =
        timeout > 0
          ? setTimeout(() => {
              this.pending.delete(id)
              reject(new Error(`${method}: no answer in ${timeout} ms`))
            }, timeout)
          : null
      this.pending.set(id, { method, resolve, reject, timer })
      this.write({ jsonrpc: '2.0', id, method, params: params ?? {} })
    })
  }

  /** Sends a notification: the agent will not answer it. */
  notify(method: string, params?: unknown): void {
    if (!this.alive) return
    this.write({ jsonrpc: '2.0', method, params: params ?? {} })
  }

  kill(): void {
    this.stopped = true
    const child = this.child
    this.child = null
    if (!child) return
    try {
      child.stdin.end()
    } catch {
      // The pipe is already gone; killing below is what matters.
    }
    child.kill()
    this.rejectAll('the agent was stopped')
  }

  private write(message: Record<string, unknown>): void {
    const child = this.child
    if (!child) return
    try {
      child.stdin.write(`${JSON.stringify(message)}\n`)
    } catch (error) {
      this.options.callbacks.onLog(`write failed: ${(error as Error).message}`)
    }
  }

  private consume(chunk: string): void {
    // Lines still buffered when the process was killed must not reach the transcript of the
    // conversation that replaced it.
    if (this.stopped || !this.child) return
    this.buffer += chunk
    let index = this.buffer.indexOf('\n')
    while (index >= 0) {
      const line = this.buffer.slice(0, index).trim()
      this.buffer = this.buffer.slice(index + 1)
      if (line) this.handleLine(line)
      index = this.buffer.indexOf('\n')
    }
  }

  /** Vibe can print a banner before its JSON; anything unparsable is logged, not fatal. */
  private handleLine(line: string): void {
    if (this.stopped || !this.child) return
    let message: Record<string, unknown>
    try {
      message = JSON.parse(line) as Record<string, unknown>
    } catch {
      this.options.callbacks.onLog(line.length > 400 ? `${line.slice(0, 400)}…` : line)
      return
    }
    const id = message.id as RpcId | undefined
    const method = typeof message.method === 'string' ? message.method : null
    if (method && id !== undefined && id !== null) {
      void this.answer(id, method, asParams(message.params))
      return
    }
    if (method) {
      this.options.callbacks.onNotification(method, asParams(message.params))
      return
    }
    if (id !== undefined && id !== null) {
      const pending = this.pending.get(String(id))
      if (!pending) return
      this.pending.delete(String(id))
      if (pending.timer) clearTimeout(pending.timer)
      const error = message.error as { code?: number; message?: string; data?: unknown } | undefined
      if (error) {
        pending.reject(new AcpError(pending.method, error.code ?? -32000, error.message ?? 'failed', error.data))
        return
      }
      pending.resolve(message.result)
    }
  }

  private async answer(id: RpcId, method: string, params: Record<string, unknown>): Promise<void> {
    try {
      const result = await this.options.callbacks.onRequest(method, params)
      this.write({ jsonrpc: '2.0', id, result: result ?? {} })
    } catch (error) {
      const failure = error as { code?: number; message?: string }
      this.write({
        jsonrpc: '2.0',
        id,
        error: { code: failure.code ?? -32603, message: failure.message ?? 'failed' }
      })
    }
  }

  private onStderr(chunk: string): void {
    for (const line of chunk.split('\n')) {
      if (line.trim()) this.options.callbacks.onLog(line.trim().slice(0, 400))
    }
  }

  private finish(reason: string): void {
    if (!this.child) return
    this.child = null
    this.exited = true
    this.rejectAll(reason)
    if (!this.stopped) this.options.callbacks.onExit(reason)
  }

  private rejectAll(reason: string): void {
    const pending = [...this.pending.values()]
    this.pending.clear()
    for (const entry of pending) {
      if (entry.timer) clearTimeout(entry.timer)
      entry.reject(new Error(`${entry.method}: ${reason}`))
    }
  }
}

function asParams(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
}
