// The real thing: this drives the Mistral Vibe ACP server the plugin starts, over the same
// engine the worker uses. It costs model calls, so it only runs when asked:
//
//   VIBE_CHAT_E2E=1 orca plugin test .
//
// It needs `vibe-acp` on PATH (or VIBE_ACP naming one) and a signed-in Vibe.
import { assert, test } from 'orca/testing'
import { ChatEngine, type EngineDeps } from './engine'
import type { ChatItem, ChatPatch, ChatState, PermissionAsk } from './protocol'

function harness(cwd: string) {
  const patches: ChatPatch[] = []
  const states: ChatState[] = []
  const storage = new Map<string, unknown>()
  const logs: string[] = []
  const deps: EngineDeps = {
    postState: (state) => states.push(state),
    postPatch: (patch) => patches.push(patch),
    storage: {
      get: async (key) => storage.get(key) ?? null,
      set: async (key, value) => {
        storage.set(key, value)
      }
    },
    settings: async () => ({
      command: process.env.VIBE_ACP ?? 'vibe-acp',
      wslDistro: '',
      autoStart: true
    }),
    workspacePath: async () => cwd,
    log: (message) => logs.push(message)
  }
  const engine = new ChatEngine(deps)
  return { engine, patches, states, storage, logs }
}

/** What the panel would show, from the patches alone. */
function drawn(patches: ChatPatch[]): ChatItem[] {
  let items: ChatItem[] = []
  for (const patch of patches) {
    if (patch.reset) {
      items = patch.upserts.map((item) => ({ ...item }))
      continue
    }
    for (const item of patch.upserts) {
      const at = items.findIndex((entry) => entry.id === item.id)
      if (at < 0) items.push({ ...item })
      else items[at] = { ...item }
    }
    for (const append of patch.appends) {
      const at = items.findIndex((entry) => entry.id === append.id)
      if (at >= 0) items[at] = { ...items[at], text: (items[at].text ?? '') + append.text }
    }
  }
  return items
}

/**
 * Stands in for the person: answers every approval the agent asks for while it works, so a turn
 * is never left waiting on a panel nobody is looking at.
 */
function autoApprove(engine: ChatEngine): () => Promise<void> {
  let answering = true
  const loop = (async () => {
    while (answering) {
      const ask: PermissionAsk | null = engine.state().permission
      if (ask) {
        const option = ask.options.find((choice) => choice.kind === 'allow_once') ?? ask.options[0]
        await engine.answerPermission(option.optionId)
      }
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
  })()
  return async () => {
    answering = false
    await loop
  }
}

if (process.env.VIBE_CHAT_E2E) {
  test('talks to the real agent, twice in one session', async () => {
    const run = harness(process.cwd())
    const snapshot = await run.engine.snapshot()
    assert.equal(snapshot.state.agent, 'stopped')

    const state = await run.engine.prompt('Reply with exactly: pong')
    await run.engine.idle()
    assert.equal(state.agent, 'ready')
    assert.equal(state.sessionId?.length, 36)
    assert.ok(state.agentName?.includes('Mistral Vibe'))
    assert.ok(state.configs.some((config) => config.id === 'model'))

    const first = drawn(run.patches)
    assert.equal(first[0]?.role, 'user')
    const answer = first
      .filter((item) => item.role === 'assistant')
      .map((item) => item.text ?? '')
      .join('')
    assert.match(answer.toLowerCase(), /pong/)

    // A second turn proves the session survives between prompts.
    const second = await run.engine.prompt('Reply with exactly: pong two')
    await run.engine.idle()
    assert.equal(run.engine.state().busy, false)
    assert.equal(second.sessionId, state.sessionId)

    const saved = run.storage.get('conversation') as { sessionId?: string; items?: ChatItem[] } | undefined
    assert.equal(saved?.sessionId, state.sessionId)
    assert.ok((saved?.items ?? []).length >= 2)

    run.engine.dispose()
  })

  test('runs a tool call through the panel’s item stream', async () => {
    const run = harness(process.cwd())
    await run.engine.newSession()
    await run.engine.idle()

    // Ask mode makes a tool call wait for the person — unless this workspace is already trusted,
    // or the Vibe config lets the call run, which is why the approval handshake is also covered
    // by src/engine.test.ts with a scripted agent.
    const asked = await run.engine.setConfig('mode', 'ask')
    assert.equal(asked.configs.find((config) => config.id === 'mode')?.currentValue, 'ask')

    const stopAnswering = autoApprove(run.engine)
    await run.engine.prompt('Use your shell tool to run: echo hello-from-orca')
    await run.engine.idle()
    await stopAnswering()
    const shown = drawn(run.patches)
    assert.ok(shown.some((item) => item.role === 'tool'))
    assert.equal(run.engine.state().busy, false)
    run.engine.dispose()
  })
}
