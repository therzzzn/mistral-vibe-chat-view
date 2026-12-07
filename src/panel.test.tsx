// The chat view in Node: what it draws for a conversation, and what it sends when pressed.
import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'
import type { ChatItem, ChatSnapshot, ChatState } from './protocol'

const READY: ChatState = {
  agent: 'ready',
  detail: null,
  sessionId: 's1',
  title: 'Fix the build',
  cwd: '/repo',
  busy: false,
  agentName: 'Mistral Vibe 3.0.0',
  configs: [
    {
      id: 'model',
      name: 'Model',
      currentValue: 'fast',
      options: [
        { value: 'fast', name: 'Fast' },
        { value: 'big', name: 'Big' }
      ]
    },
    {
      id: 'thinking',
      name: 'Thinking',
      currentValue: 'low',
      options: [
        { value: 'off', name: 'Off' },
        { value: 'low', name: 'Low' }
      ]
    }
  ],
  commands: ['compact'],
  usage: { used: 1200, size: 400000, steps: 2, tokens: 1200 },
  permission: null,
  sessions: [{ sessionId: 's1', title: 'Fix the build', cwd: '/repo', updatedAt: '2026-12-07T10:00:00Z' }],
  error: null
}

const CONVERSATION: ChatItem[] = [
  { id: 'user:local-1', role: 'user', text: 'Why is the build red?' },
  { id: 'assistant:a1', role: 'assistant', text: 'The **types** do not match.' },
  { id: 'tool:c1', role: 'tool', title: 'bash: npm test', status: 'done', detail: '2 failing' }
]

/** A stand-in worker that records every request the panel makes. */
function workerWithConversation(
  state: Partial<ChatState> = {},
  options: { autoStart?: boolean } = {}
) {
  const asked: { name: string; input?: unknown }[] = []
  const snapshot: ChatSnapshot = { state: { ...READY, ...state }, items: CONVERSATION, seq: 3 }
  const host = mockHost({
    requests: {
      'vibe.snapshot': () => snapshot,
      'vibe.prompt': (input) => {
        asked.push({ name: 'vibe.prompt', input })
        return { ...snapshot.state, busy: true }
      },
      'vibe.cancel': () => {
        asked.push({ name: 'vibe.cancel' })
        return snapshot.state
      },
      'vibe.newSession': () => {
        asked.push({ name: 'vibe.newSession' })
        return snapshot.state
      },
      'vibe.load': (input) => {
        asked.push({ name: 'vibe.load', input })
        return snapshot.state
      },
      'vibe.config': (input) => {
        asked.push({ name: 'vibe.config', input })
        return {
          ...snapshot.state,
          configs: snapshot.state.configs.map((config) =>
            config.id === input.id ? { ...config, currentValue: input.value } : config
          )
        }
      },
      'vibe.permission': (input) => {
        asked.push({ name: 'vibe.permission', input })
        return snapshot.state
      },
      'vibe.sessions': () => ({ sessions: snapshot.state.sessions }),
      'vibe.restart': () => snapshot.state,
      'vibe.stop': () => snapshot.state
    },
    settings: { autoStart: options.autoStart ?? false }
  })
  return { host, asked }
}

test('draws the conversation the worker has', async () => {
  const view = await mount(panel, { host: workerWithConversation().host })

  assert.ok(view.find({ text: 'Fix the build' }))
  assert.ok(view.find({ text: 'Why is the build red?' }))
  assert.ok(view.find({ text: /types/ }))
  assert.ok(view.find({ text: 'Mistral Vibe 3.0.0 · 1k/400k context · 2 steps' }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('sends what the person types', async () => {
  const worker = workerWithConversation()
  const view = await mount(panel, { host: worker.host })

  await view.type({ label: 'Message Mistral Vibe' }, 'Add a test', { submit: true })

  assert.deepEqual(worker.asked, [{ name: 'vibe.prompt', input: { text: 'Add a test' } }])
  assert.ok(view.find({ text: 'Working' }))
  await view.unmount()
})

test('asks before a tool call runs, with the agent’s own options', async () => {
  const worker = workerWithConversation({
    busy: true,
    permission: {
      id: 1,
      title: 'bash: rm -rf build',
      kind: 'execute',
      options: [
        { optionId: 'no', name: 'Reject', kind: 'reject_once' },
        { optionId: 'yes', name: 'Allow', kind: 'allow_once' }
      ]
    }
  })
  const view = await mount(panel, { host: worker.host })

  const card = view.find({ label: 'Vibe needs your approval' })
  assert.ok(card)
  assert.equal(card?.props.description, 'bash: rm -rf build')

  await view.press({ text: 'Allow' })

  assert.deepEqual(worker.asked, [{ name: 'vibe.permission', input: { optionId: 'yes' } }])
  await view.unmount()
})

test('switches the model the agent runs on', async () => {
  const worker = workerWithConversation()
  const view = await mount(panel, { host: worker.host })

  await view.select({ label: 'Model' }, 'big')

  assert.deepEqual(worker.asked, [{ name: 'vibe.config', input: { id: 'model', value: 'big' } }])
  await view.unmount()
})

test('stops a running turn', async () => {
  const worker = workerWithConversation({ busy: true })
  const view = await mount(panel, { host: worker.host })

  await view.press({ text: 'Stop' })

  assert.deepEqual(worker.asked, [{ name: 'vibe.cancel' }])
  await view.unmount()
})

test('shows a failure instead of a conversation when the worker cannot answer', async () => {
  const view = await mount(panel, {
    host: mockHost({ requests: { 'vibe.snapshot': () => Promise.reject(new Error('the worker is gone')) } })
  })

  assert.ok(view.find({ text: 'the worker is gone' }))
  await view.unmount()
})

test('reconnects to the last conversation when the panel reopens', async () => {
  const worker = workerWithConversation({ agent: 'stopped' }, { autoStart: true })
  const view = await mount(panel, { host: worker.host })
  await view.settled()

  assert.deepEqual(worker.asked, [{ name: 'vibe.load', input: { sessionId: 's1' } }])
  await view.unmount()
})

test('leaves a stopped agent alone when reopening is turned off', async () => {
  const worker = workerWithConversation({ agent: 'stopped' }, { autoStart: false })
  const view = await mount(panel, { host: worker.host })
  await view.settled()

  assert.deepEqual(worker.asked, [])
  await view.unmount()
})

test('starts with an empty conversation and a way to begin', async () => {
  const view = await mount(panel, {
    host: mockHost({
      requests: {
        'vibe.snapshot': () => ({ state: { ...READY, agent: 'stopped', sessionId: null }, items: [], seq: 0 })
      },
      settings: { autoStart: true }
    })
  })

  assert.ok(view.find({ label: 'Chat with Mistral Vibe' }))
  await view.unmount()
})

test('lists earlier conversations and opens one', async () => {
  const worker = workerWithConversation()
  const view = await mount(panel, { host: worker.host })

  await view.toggle({ label: /More/ })
  await view.press({ label: 'Fix the build' })

  assert.equal(worker.asked.filter((call) => call.name === 'vibe.load').length, 1)
  await view.unmount()
})
