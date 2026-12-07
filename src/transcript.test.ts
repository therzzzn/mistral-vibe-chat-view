// The mapping from the agent's `session/update` notifications to chat items.
import { assert, test } from 'orca/testing'
import { detailText, Transcript, contentText } from './transcript'

test('streams one assistant item per message id', () => {
  const transcript = new Transcript()
  transcript.apply({ sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text: 'Hel' } })
  transcript.apply({ sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text: 'lo' } })
  transcript.apply({ sessionUpdate: 'agent_message_chunk', messageId: 'm2', content: { type: 'text', text: 'again' } })

  assert.deepEqual(
    transcript.all.map((item) => [item.id, item.role, item.text]),
    [
      ['assistant:m1', 'assistant', 'Hello'],
      ['assistant:m2', 'assistant', 'again']
    ]
  )
})

test('keeps thoughts apart from answers', () => {
  const transcript = new Transcript()
  transcript.apply({ sessionUpdate: 'agent_thought_chunk', messageId: 't1', content: { type: 'text', text: 'hmm' } })
  transcript.apply({ sessionUpdate: 'agent_message_chunk', messageId: 'a1', content: { type: 'text', text: 'yes' } })

  assert.deepEqual(
    transcript.all.map((item) => item.role),
    ['thought', 'assistant']
  )
})

test('follows a tool call from running to done', () => {
  const transcript = new Transcript()
  transcript.apply({
    sessionUpdate: 'tool_call',
    toolCallId: 'c1',
    title: 'bash: ls',
    kind: 'execute',
    status: 'in_progress',
    rawInput: { command: 'ls' }
  })
  assert.deepEqual(transcript.all[0], {
    id: 'tool:c1',
    role: 'tool',
    toolCallId: 'c1',
    title: 'bash: ls',
    status: 'running',
    detail: 'ls'
  })

  transcript.apply({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'c1',
    status: 'completed',
    content: [{ type: 'content', content: { type: 'text', text: 'README.md\n' } }],
    rawOutput: { stdout: 'README.md\n', stderr: '' }
  })

  assert.equal(transcript.all.length, 1)
  assert.equal(transcript.all[0].status, 'done')
  assert.equal(transcript.all[0].detail, 'README.md')
})

test('replaces the plan each time the agent sends one', () => {
  const transcript = new Transcript()
  transcript.apply({
    sessionUpdate: 'plan',
    entries: [
      { content: 'Read the repo', status: 'completed', priority: 'high' },
      { content: 'Write the fix', status: 'in_progress', priority: 'high' }
    ]
  })
  transcript.apply({
    sessionUpdate: 'plan',
    entries: [{ content: 'Write the fix', status: 'completed', priority: 'high' }]
  })

  assert.equal(transcript.all.length, 1)
  assert.deepEqual(transcript.all[0].entries, [{ content: 'Write the fix', status: 'completed' }])
})

test('reports only what changed, so a panel redraw stays small', () => {
  const transcript = new Transcript()
  const first = transcript.apply({ sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text: 'one' } })
  assert.deepEqual(
    first.map((item) => item.text),
    ['one']
  )

  const unchanged = transcript.apply({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: '' } })
  assert.deepEqual(unchanged, [])

  const grown = transcript.apply({ sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text: ' two' } })
  assert.deepEqual(
    grown.map((item) => item.text),
    ['one two']
  )
})

test('adds the person’s turn and this plugin’s notes as items', () => {
  const transcript = new Transcript()
  transcript.addUser('hello')
  transcript.note('You stopped this turn.', 'info')

  assert.deepEqual(
    transcript.all.map((item) => [item.role, item.title, item.text]),
    [
      ['user', undefined, 'hello'],
      ['note', 'info', 'You stopped this turn.']
    ]
  )
})

test('restores a stored transcript without reusing local ids', () => {
  const transcript = new Transcript()
  transcript.load([
    { id: 'user:local-3', role: 'user', text: 'earlier' },
    { id: 'tool:c9', role: 'tool', title: 'bash', status: 'done' }
  ])
  transcript.addUser('later')

  assert.deepEqual(
    transcript.all.map((item) => item.id),
    ['user:local-3', 'tool:c9', 'user:local-4']
  )
})

test('reads text and json out of the shapes the agent uses', () => {
  assert.equal(contentText({ type: 'text', text: 'hi' }), 'hi')
  assert.equal(contentText([{ type: 'content', content: { type: 'text', text: 'a' } }, { type: 'content', content: { text: 'b' } }]), 'a\nb')
  assert.equal(contentText({ type: 'diff', path: '/tmp/x', newText: 'body' }), '/tmp/x\nbody')
  assert.equal(contentText({ type: 'image' }), '[image]')
  assert.equal(detailText({ command: 'ls -la', stdout: 'ok\n' }), 'ls -la\nok')
  assert.equal(detailText({ path: '/tmp/only' }), '/tmp/only')
  assert.equal(detailText({ some: 'json' }), '{\n  "some": "json"\n}')
})
