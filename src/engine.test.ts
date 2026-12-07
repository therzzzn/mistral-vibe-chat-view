// The engine against a stand-in agent process: turn flow, streaming patches, approvals,
// replays and what it leaves in storage.
import { assert, mockHost, test } from 'orca/testing'
import type { RpcCallbacks } from './acp'
import {
  ChatEngine,
  asWslPath,
  readConfigs,
  resolveLaunch,
  splitCommand,
  withLoginShell,
  type AgentProcess,
  type EngineDeps
} from './engine'
import type { ChatPatch, ChatState } from './protocol'

type Script = Record<string, (params: Record<string, unknown>) => unknown>

class FakeAgent implements AgentProcess {
  alive = true
  readonly requests: { method: string; params: Record<string, unknown> }[] = []
  readonly notifications: { method: string; params: Record<string, unknown> }[] = []
  private readonly callbacks: RpcCallbacks
  private readonly script: Script
  killed = false

  constructor(callbacks: RpcCallbacks, script: Script) {
    this.callbacks = callbacks
    this.script = script
  }

  start(): void {
    this.alive = true
  }

  request(method: string, params?: unknown): Promise<unknown> {
    const given = (params ?? {}) as Record<string, unknown>
    this.requests.push({ method, params: given })
    const handler = this.script[method]
    if (!handler) return Promise.reject(new Error(`no script for ${method}`))
    return Promise.resolve(handler(given))
  }

  notify(method: string, params?: unknown): void {
    this.notifications.push({ method, params: (params ?? {}) as Record<string, unknown> })
  }

  kill(): void {
    this.killed = true
    this.alive = false
  }

  /** What the agent sends the client: a `session/update` or anything else. */
  emit(method: string, params: Record<string, unknown>): void {
    this.callbacks.onNotification(method, params)
  }

  /** What the agent asks the client, such as a permission request. */
  ask(method: string, params: Record<string, unknown>): Promise<unknown> {
    return this.callbacks.onRequest(method, params)
  }
}

function harness(script: Script) {
  const states: ChatState[] = []
  const patches: ChatPatch[] = []
  const storage = new Map<string, unknown>()
  let agent: FakeAgent | null = null
  const deps: EngineDeps = {
    postState: (state) => states.push(state),
    postPatch: (patch) => patches.push(patch),
    storage: {
      get: async (key) => storage.get(key) ?? null,
      set: async (key, value) => {
        storage.set(key, value)
      }
    },
    settings: async () => ({ command: 'vibe-acp', wslDistro: '', autoStart: true }),
    workspacePath: async () => '/repo',
    log: () => {},
    createProcess: (options) => {
      agent = new FakeAgent(options.callbacks, script)
      return agent
    }
  }
  const engine = new ChatEngine(deps)
  return {
    engine,
    deps,
    states,
    patches,
    storage,
    agent: () => {
      if (!agent) throw new Error('the agent was never created')
      return agent
    },
    /** Every item the panel would draw, as the patches left it. */
    drawn: () => {
      let items = patches.reduce<{ id: string; text?: string; role: string; status?: string }[]>((list, patch) => {
        if (patch.reset) return patch.upserts.map((item) => ({ ...item }))
        const next = [...list]
        const byId = new Map(next.map((item, position) => [item.id, position]))
        for (const item of patch.upserts) {
          const position = byId.get(item.id)
          if (position === undefined) {
            byId.set(item.id, next.length)
            next.push({ ...item })
          } else {
            next[position] = { ...item }
          }
        }
        for (const append of patch.appends) {
          const position = byId.get(append.id)
          if (position === undefined) continue
          next[position] = { ...next[position], text: (next[position].text ?? '') + append.text }
        }
        return next
      }, [])
      return items
    }
  }
}

const HANDSHAKE = {
  initialize: () => ({ agentInfo: { name: '@mistralai/mistral-vibe', title: 'Mistral Vibe', version: '3.0.0' }, agentCapabilities: {} }),
  'session/new': () => ({
    sessionId: 's1',
    configOptions: [
      {
        id: 'model',
        name: 'Model',
        currentValue: 'fast',
        options: [
          { value: 'fast', name: 'Fast' },
          { value: 'big', name: 'Big' }
        ]
      }
    ]
  })
}

test('runs a turn: the person’s message, streamed answer and a tool call', async () => {
  const run = harness({
    ...HANDSHAKE,
    'session/prompt': (params) => {
      const sessionId = String(params.sessionId)
      const agent = run.agent()
      agent.emit('session/update', {
        sessionId,
        update: { sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text: 'Hel' } }
      })
      agent.emit('session/update', {
        sessionId,
        update: { sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text: 'lo' } }
      })
      agent.emit('session/update', {
        sessionId,
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'c1',
          title: 'bash: ls',
          kind: 'execute',
          status: 'in_progress',
          rawInput: { command: 'ls' }
        }
      })
      return { stopReason: 'end_turn' }
    }
  })

  const sent = await run.engine.prompt('say hello')
  // The request answers at once: a turn can outlast a panel request's deadline.
  assert.equal(sent.busy, true)
  await run.engine.idle()
  run.engine.flush()

  const state = run.engine.state()
  assert.equal(state.agent, 'ready')
  assert.equal(state.sessionId, 's1')
  assert.equal(state.busy, false)
  assert.deepEqual(
    run.drawn().map((item) => [item.role, item.text ?? item.status]),
    [
      ['user', 'say hello'],
      ['assistant', 'Hello'],
      ['tool', 'running']
    ]
  )
  assert.equal(run.states.at(-1)?.busy, false)
  assert.equal(run.agent().requests[0].method, 'initialize')
  assert.deepEqual(run.agent().requests[1], { method: 'session/new', params: { cwd: '/repo', mcpServers: [] } })
  run.engine.dispose()
})

test('sends a streaming answer as the new characters only', async () => {
  const run = harness({
    ...HANDSHAKE,
    'session/prompt': () => {
      const agent = run.agent()
      agent.emit('session/update', {
        sessionId: 's1',
        update: { sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text: 'first ' } }
      })
      run.engine.flush()
      agent.emit('session/update', {
        sessionId: 's1',
        update: { sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text: 'second' } }
      })
      return { stopReason: 'end_turn' }
    }
  })

  await run.engine.prompt('go')
  await run.engine.idle()
  run.engine.flush()

  const appends = run.patches.flatMap((patch) => patch.appends)
  assert.deepEqual(appends, [{ id: 'assistant:m1', text: 'second' }])
  assert.equal(run.drawn().find((item) => item.id === 'assistant:m1')?.text, 'first second')
  run.engine.dispose()
})

test('holds the turn until the person answers the approval', async () => {
  let asked: Promise<unknown> | null = null
  const run = harness({
    ...HANDSHAKE,
    'session/prompt': (params) => {
      const agent = run.agent()
      asked = agent.ask('session/request_permission', {
        sessionId: 's1',
        toolCall: { toolCallId: 'c1', title: 'bash: rm -rf build', kind: 'execute' },
        options: [
          { optionId: 'no', name: 'Reject', kind: 'reject_once' },
          { optionId: 'yes', name: 'Allow', kind: 'allow_once' }
        ]
      })
      return asked
    }
  })

  void run.engine.prompt('clean the build')
  await new Promise((resolve) => setTimeout(resolve, 10))

  const waiting = run.engine.state()
  assert.equal(waiting.permission?.title, 'bash: rm -rf build')
  assert.deepEqual(
    waiting.permission?.options.map((option) => option.kind),
    ['reject_once', 'allow_once']
  )

  await run.engine.answerPermission('no')
  await run.engine.idle()
  run.engine.flush()

  assert.deepEqual(await asked, { outcome: { outcome: 'selected', optionId: 'no' } })
  assert.equal(run.engine.state().permission, null)
  assert.equal(
    run.drawn().some((item) => item.role === 'note' && item.text === 'You refused: bash: rm -rf build'),
    true
  )
  run.engine.dispose()
})

test('refuses a tool call as cancelled when the person dismisses it', async () => {
  let answer: Promise<unknown> | null = null
  const run = harness({
    ...HANDSHAKE,
    'session/prompt': () => {
      answer = run.agent().ask('session/request_permission', {
        sessionId: 's1',
        toolCall: { title: 'Write file', kind: 'edit' },
        options: [{ optionId: 'ok', name: 'Allow', kind: 'allow_once' }]
      })
      return answer
    }
  })

  void run.engine.prompt('write it')
  await new Promise((resolve) => setTimeout(resolve, 10))
  await run.engine.answerPermission(null)
  await run.engine.idle()

  assert.deepEqual(await answer, { outcome: { outcome: 'cancelled' } })
  run.engine.dispose()
})

test('reopens the conversation after the agent was stopped', async () => {
  const run = harness({
    ...HANDSHAKE,
    'session/prompt': () => ({ stopReason: 'end_turn' }),
    'session/load': () => ({})
  })

  await run.engine.prompt('first')
  await run.engine.idle()
  await run.engine.stop()
  await run.engine.prompt('second')
  await run.engine.idle()

  // The new process starts, replays the saved conversation, then takes the next turn.
  assert.deepEqual(
    run.agent().requests.map((call) => call.method),
    ['initialize', 'session/load', 'session/prompt']
  )
  await run.engine.dispose()
})

test('replays a stored session when the panel comes back', async () => {
  const run = harness({
    ...HANDSHAKE,
    'session/load': (params) => {
      const agent = run.agent()
      agent.emit('session/update', {
        sessionId: String(params.sessionId),
        update: { sessionUpdate: 'user_message_chunk', messageId: 'u1', content: { type: 'text', text: 'earlier question' } }
      })
      agent.emit('session/update', {
        sessionId: String(params.sessionId),
        update: { sessionUpdate: 'agent_message_chunk', messageId: 'a1', content: { type: 'text', text: 'earlier answer' } }
      })
      return {}
    }
  })
  run.storage.set('conversation', {
    sessionId: 's9',
    title: 'Earlier',
    cwd: '/repo',
    items: [{ id: 'user:local-1', role: 'user', text: 'stored' }]
  })

  const snapshot = await run.engine.snapshot()
  assert.equal(snapshot.state.sessionId, 's9')
  assert.deepEqual(
    snapshot.items.map((item) => item.text),
    ['stored']
  )

  await run.engine.load('s9')
  await run.engine.idle()
  run.engine.flush()

  assert.equal(run.engine.state().agent, 'ready')
  assert.deepEqual(
    run.drawn().map((item) => item.text),
    ['earlier question', 'earlier answer']
  )
  run.engine.dispose()
})

test('changes a model and reports the agent’s fresh options', async () => {
  const run = harness({
    ...HANDSHAKE,
    'session/set_config_option': () => ({
      configOptions: [{ id: 'model', name: 'Model', currentValue: 'big', options: [{ value: 'big', name: 'Big' }] }]
    })
  })

  await run.engine.newSession()
  await run.engine.idle()
  const state = await run.engine.setConfig('model', 'big')

  assert.equal(state.configs[0].currentValue, 'big')
  assert.deepEqual(run.agent().requests.at(-1), {
    method: 'session/set_config_option',
    params: { sessionId: 's1', configId: 'model', value: 'big' }
  })
  run.engine.dispose()
})

test('tells the person why the agent could not start', async () => {
  const run = harness({
    initialize: () => {
      throw new Error("spawn vibe-acp ENOENT")
    }
  })

  await run.engine.newSession()

  const state = run.engine.state()
  assert.equal(state.agent, 'error')
  assert.equal(state.error, 'spawn vibe-acp ENOENT')
  assert.equal(state.detail, 'spawn vibe-acp ENOENT')
  run.engine.dispose()
})

test('keeps the conversation so a stopped agent costs nothing', async () => {
  const run = harness({
    ...HANDSHAKE,
    'session/prompt': () => ({ stopReason: 'end_turn' })
  })

  await run.engine.prompt('remember this')
  await run.engine.idle()
  await run.engine.stop()

  assert.equal(run.engine.state().agent, 'stopped')
  assert.deepEqual(run.engine.state().sessionId, 's1')
  const saved = run.storage.get('conversation') as { sessionId: string; items: { text?: string }[] }
  assert.equal(saved.sessionId, 's1')
  assert.equal(saved.items[0].text, 'remember this')
  run.engine.dispose()
})

test('cancels a running turn by notification', async () => {
  const run = harness({
    ...HANDSHAKE,
    'session/prompt': () => ({ stopReason: 'cancelled' })
  })

  await run.engine.newSession()
  await run.engine.idle()
  await run.engine.cancel()
  await run.engine.prompt('long one')
  await run.engine.idle()
  run.engine.flush()

  assert.equal(
    run.drawn().some((item) => item.text === 'You stopped this turn.'),
    true
  )
  run.engine.dispose()
})

test('reopens the conversation before changing a model it never loaded', async () => {
  const run = harness({
    ...HANDSHAKE,
    'session/prompt': () => ({ stopReason: 'end_turn' }),
    'session/load': () => ({}),
    'session/set_config_option': () => ({
      configOptions: [{ id: 'model', name: 'Model', currentValue: 'big', options: [{ value: 'big', name: 'Big' }] }]
    })
  })

  await run.engine.prompt('hello')
  await run.engine.idle()
  await run.engine.stop()
  const state = await run.engine.setConfig('model', 'big')

  assert.equal(state.configs[0].currentValue, 'big')
  assert.deepEqual(
    run.agent().requests.map((call) => call.method),
    ['initialize', 'session/load', 'session/set_config_option']
  )
  await run.engine.dispose()
})

test('forgets a session the agent no longer has', async () => {
  const run = harness({
    ...HANDSHAKE,
    'session/load': () => {
      throw new Error('session/load: no such session')
    }
  })

  await run.engine.load('gone')
  await run.engine.idle()
  run.engine.flush()

  const state = run.engine.state()
  assert.equal(state.sessionId, null)
  assert.match(state.error ?? '', /no such session/)
  assert.deepEqual(run.drawn(), [])
  await run.engine.dispose()
})

test('refuses a waiting approval when the conversation moves on', async () => {
  let answer: Promise<unknown> | null = null
  const run = harness({
    ...HANDSHAKE,
    'session/prompt': () => {
      answer = run.agent().ask('session/request_permission', {
        sessionId: 's1',
        toolCall: { title: 'Write file', kind: 'edit' },
        options: [{ optionId: 'ok', name: 'Allow', kind: 'allow_once' }]
      })
      return answer
    },
    'session/load': () => ({})
  })

  void run.engine.prompt('write it')
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(run.engine.state().permission?.title, 'Write file')

  await run.engine.newSession()
  await run.engine.idle()

  assert.deepEqual(await answer, { outcome: { outcome: 'cancelled' } })
  assert.equal(run.engine.state().permission, null)
  await run.engine.dispose()
})

test('reads the agent’s config options', () => {
  assert.deepEqual(readConfigs([{ id: 'thinking', name: 'Thinking', currentValue: 'low', options: [{ value: 'low', name: 'Low' }] }]), [
    { id: 'thinking', name: 'Thinking', currentValue: 'low', options: [{ value: 'low', name: 'Low', description: undefined }] }
  ])
  assert.equal(readConfigs(undefined), null)
  assert.deepEqual(readConfigs([{ nope: true }]), [])
})

test('splits a command line without a shell', () => {
  assert.deepEqual(splitCommand('vibe-acp'), ['vibe-acp'])
  assert.deepEqual(splitCommand('/usr/bin/env vibe-acp --model "big model"'), [
    '/usr/bin/env',
    'vibe-acp',
    '--model',
    'big model'
  ])
  assert.deepEqual(splitCommand("  wsl.exe  -d 'Ubuntu 24.04' -- vibe-acp "), ['wsl.exe', '-d', 'Ubuntu 24.04', '--', 'vibe-acp'])
})

test('reads a WSL workspace path', () => {
  assert.deepEqual(asWslPath('\\\\wsl.localhost\\Ubuntu\\home\\me\\repo'), { distro: 'Ubuntu', path: '/home/me/repo' })
  assert.deepEqual(asWslPath('//wsl$/Ubuntu/home/me/repo/'), { distro: 'Ubuntu', path: '/home/me/repo' })
  assert.equal(asWslPath('/home/me/repo'), null)
})

test('starts the agent in the workspace folder', () => {
  const launch = resolveLaunch({ command: 'vibe-acp --model big', wslDistro: '', autoStart: true }, '/repo')
  assert.deepEqual(launch, { command: 'vibe-acp', args: ['--model', 'big'], cwd: '/repo', dir: '/repo', wsl: false })
})

test('runs Vibe inside the WSL distribution a workspace lives in', () => {
  const launch = resolveLaunch(
    { command: 'vibe-acp', wslDistro: '', autoStart: true },
    '\\\\wsl.localhost\\Ubuntu\\home\\me\\repo',
    'win32'
  )
  assert.deepEqual(launch, {
    command: 'wsl.exe',
    args: ['-d', 'Ubuntu', '--cd', '/home/me/repo', '--', 'vibe-acp'],
    dir: '/home/me/repo',
    wsl: true,
    distro: 'Ubuntu',
    inner: { command: 'vibe-acp', args: [] }
  })
})

test('translates a Windows folder for a WSL distribution set by hand', () => {
  const launch = resolveLaunch({ command: 'vibe-acp', wslDistro: 'Ubuntu', autoStart: true }, 'C:\\work\\repo', 'win32')
  assert.deepEqual(launch.args, ['-d', 'Ubuntu', '--cd', '/mnt/c/work/repo', '--', 'vibe-acp'])
  assert.equal(launch.dir, '/mnt/c/work/repo')
})

test('wraps a bare command through a login shell', () => {
  const launch = resolveLaunch({ command: 'vibe-acp --model big', wslDistro: '', autoStart: true }, '/repo')
  assert.deepEqual(withLoginShell(launch), {
    command: 'bash',
    args: ['-lc', 'exec "$@"', '_', 'vibe-acp', '--model', 'big'],
    cwd: '/repo',
    dir: '/repo',
    wsl: false
  })
})

test('wraps a WSL command through a login shell in that distribution', () => {
  const launch = resolveLaunch(
    { command: 'vibe-acp', wslDistro: '', autoStart: true },
    '\\\\wsl.localhost\\Ubuntu\\home\\me\\repo',
    'win32'
  )
  assert.deepEqual(withLoginShell(launch)?.args, [
    '-d',
    'Ubuntu',
    '--cd',
    '/home/me/repo',
    '--',
    'bash',
    '-lc',
    'exec "$@"',
    '_',
    'vibe-acp'
  ])
})

test('finds the agent through a login shell when a bare PATH cannot', async () => {
  const launched: string[] = []
  const storage = new Map<string, unknown>()
  const host = mockHost()
  const deps: EngineDeps = {
    postState: () => {},
    postPatch: () => {},
    storage: {
      get: async (key) => storage.get(key) ?? null,
      set: async (key, value) => {
        storage.set(key, value)
      }
    },
    settings: async () => ({ command: 'vibe-acp', wslDistro: '', autoStart: true }),
    workspacePath: async () => '/repo',
    log: () => {},
    createProcess: (options) => {
      launched.push(`${options.command} ${options.args.join(' ')}`.trim())
      // The first attempt cannot find the command; the login shell can.
      const found = launched.length > 1
      return {
        alive: true,
        start: () => {},
        notify: () => {},
        kill: () => {},
        request: async (method: string) => {
          if (!found) throw new Error(`could not start vibe-acp: ENOENT`)
          if (method === 'initialize') return { agentInfo: { title: 'Mistral Vibe', version: '3.0.0' } }
          if (method === 'session/new') return { sessionId: 's1' }
          return {}
        }
      }
    }
  }

  const engine = new ChatEngine(deps)
  await engine.newSession()
  await engine.idle()

  assert.deepEqual(launched, ['vibe-acp', 'bash -lc exec "$@" _ vibe-acp'])
  assert.equal(engine.state().agent, 'ready')
  assert.equal(engine.state().agentName, 'Mistral Vibe 3.0.0')
  // The first attempt's failure is not left on screen once the retry worked.
  assert.equal(engine.state().error, null)
  engine.dispose()
})

test('does not reach for a login shell when the agent itself failed', async () => {
  const launched: string[] = []
  const deps: EngineDeps = {
    postState: () => {},
    postPatch: () => {},
    storage: { get: async () => null, set: async () => {} },
    settings: async () => ({ command: 'vibe-acp', wslDistro: '', autoStart: true }),
    workspacePath: async () => '/repo',
    log: () => {},
    createProcess: (options) => {
      launched.push(options.command)
      return {
        alive: true,
        start: () => {},
        notify: () => {},
        kill: () => {},
        request: async () => {
          throw new Error('initialize: the agent refused the handshake')
        }
      }
    }
  }

  const engine = new ChatEngine(deps)
  await engine.newSession()
  await engine.idle()

  assert.deepEqual(launched, ['vibe-acp'])
  assert.match(engine.state().error ?? '', /refused the handshake/)
  engine.dispose()
})

test('a start a stop overtook cannot disturb the one that replaced it', async () => {
  let release: () => void = () => {}
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const created: { killed: boolean; handshakes: number }[] = []
  let attempt = 0
  const deps: EngineDeps = {
    postState: () => {},
    postPatch: () => {},
    storage: { get: async () => null, set: async () => {} },
    settings: async () => ({ command: 'vibe-acp', wslDistro: '', autoStart: true }),
    workspacePath: async () => '/repo',
    log: () => {},
    createProcess: () => {
      const index = attempt++
      const agent = {
        killed: false,
        handshakes: 0,
        alive: true,
        start: () => {},
        notify: () => {},
        kill: () => {
          agent.killed = true
          agent.alive = false
        },
        request: async (method: string) => {
          if (method === 'initialize') {
            agent.handshakes += 1
            // The first attempt answers only after it has been overtaken.
            if (index === 0) await gate
            return { agentInfo: { title: 'Mistral Vibe', version: '3.0.0' } }
          }
          if (method === 'session/new') return { sessionId: 's1' }
          return {}
        }
      }
      created.push(agent)
      return agent
    }
  }

  const engine = new ChatEngine(deps)
  void engine.newSession()
  await new Promise((resolve) => setTimeout(resolve, 5))
  await engine.stop()
  await engine.newSession()
  await engine.idle()
  release()
  await new Promise((resolve) => setTimeout(resolve, 5))

  assert.equal(created.length, 2)
  assert.equal(created[0].killed, true)
  assert.equal(engine.state().agent, 'ready')
  assert.equal(engine.state().error, null)
  engine.dispose()
})

test('leaves a Windows-only setup alone', () => {
  const launch = resolveLaunch({ command: 'vibe-acp', wslDistro: '', autoStart: true }, 'C:\\work\\repo', 'win32')
  assert.deepEqual(launch, { command: 'vibe-acp', args: [], cwd: 'C:\\work\\repo', dir: 'C:\\work\\repo', wsl: false })
})
