// The worker's wiring: every handler the panel asks for exists, and asking for the conversation
// before anything ran needs no agent process.
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'

test('answers the panel before an agent is started', async () => {
  const host = mockHost()
  const worker = await mountWorker(main, { host })

  const snapshot = await worker.request('vibe.snapshot')
  assert.equal(snapshot.state.agent, 'stopped')
  assert.deepEqual(snapshot.items, [])
  assert.equal(snapshot.state.sessionId, null)

  const stopped = await worker.request('vibe.stop')
  assert.equal(stopped.agent, 'stopped')
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('draws the conversation it saved last time', async () => {
  const host = mockHost({
    storage: {
      conversation: {
        sessionId: 's1',
        title: 'Earlier work',
        cwd: '/repo',
        items: [{ id: 'user:local-1', role: 'user', text: 'hello' }]
      }
    }
  })
  const worker = await mountWorker(main, { host })

  const snapshot = await worker.request('vibe.snapshot')
  assert.equal(snapshot.state.sessionId, 's1')
  assert.equal(snapshot.state.title, 'Earlier work')
  assert.deepEqual(
    snapshot.items.map((item) => item.text),
    ['hello']
  )
  await worker.deactivate()
})

test('refuses a request it does not answer', async () => {
  const host = mockHost()
  const worker = await mountWorker(main, { host })
  await assert.rejects(() => worker.request('vibe.nonsense', {}), /no panel handler named vibe\.nonsense/)
  await worker.deactivate()
})
