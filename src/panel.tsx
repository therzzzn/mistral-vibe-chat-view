// The chat view: one panel that is a conversation with Mistral Vibe, drawn with Orca's own
// controls. It reads the worker's posts (a patch per change) and sends requests back.
import {
  atom,
  Badge,
  Box,
  Button,
  Callout,
  Card,
  CodeView,
  Collapsible,
  EmptyState,
  Heading,
  IconButton,
  List,
  ListItem,
  Markdown,
  plugin,
  read,
  Row,
  Select,
  Separator,
  set,
  settings,
  Spinner,
  Stack,
  Text,
  Textarea,
  update,
  type PanelContext
} from 'orca'
import type { ChatItem, ChatPatch, ChatSnapshot, ChatState } from './protocol'

const EMPTY_STATE: ChatState = {
  agent: 'stopped',
  detail: null,
  sessionId: null,
  title: null,
  cwd: null,
  busy: false,
  agentName: null,
  configs: [],
  commands: [],
  usage: null,
  permission: null,
  sessions: [],
  error: null
}

const state = atom<ChatState>(EMPTY_STATE)
const messages = atom<ChatItem[]>([])
const patchSeq = atom(0)
/** Keyed, so a half-typed message survives a reload of the panel while it is developed. */
const draft = atom('draft', '')

export function setup(ctx: PanelContext): void {
  // Per run, so each time the panel opens it reconnects exactly once.
  const run: Run = { resumed: false }
  ctx.subscriptions.push(plugin.on('vibe.state', (next) => set(state, next)))
  ctx.subscriptions.push(
    plugin.on('vibe.patch', (patch) => {
      const seen = read(patchSeq)
      if (patch.seq <= seen) return
      set(patchSeq, patch.seq)
      applyPatch(patch)
      // A patch was lost: redraw from the worker rather than leave a hole in the conversation.
      if (seen > 0 && patch.seq > seen + 1) void refresh(run)
    })
  )
  void refresh(run)
}

type Run = { resumed: boolean }

/** Draws the conversation as it stands; also the recovery path when a patch went missing. */
async function refresh(run: Run): Promise<void> {
  const snapshot = await snapshotNow()
  set(state, snapshot.state)
  set(messages, snapshot.items)
  set(patchSeq, snapshot.seq)
  await resume(run, snapshot)
}

async function snapshotNow(): Promise<ChatSnapshot> {
  try {
    return await plugin.request('vibe.snapshot', {})
  } catch (failure) {
    return {
      state: { ...EMPTY_STATE, error: reason(failure) },
      items: [],
      seq: 0
    }
  }
}

/**
 * Reopens the conversation the plugin last drew, once, when the panel comes back: the agent
 * replays it, which also reconnects the person to a running turn.
 */
async function resume(run: Run, snapshot: ChatSnapshot): Promise<void> {
  if (run.resumed) return
  run.resumed = true
  if (snapshot.state.agent !== 'stopped' || !snapshot.state.sessionId) return
  let autoStart = true
  try {
    const value = await settings.get('autoStart')
    if (typeof value === 'boolean') autoStart = value
  } catch {
    // Without the setting, reopening is the friendlier default.
  }
  if (!autoStart) return
  void plugin.request('vibe.load', { sessionId: snapshot.state.sessionId }).catch((failure) => {
    set(state, { ...read(state), error: reason(failure) })
  })
}

function applyPatch(patch: ChatPatch): void {
  if (patch.reset) {
    set(messages, patch.upserts)
    return
  }
  if (patch.upserts.length === 0 && patch.appends.length === 0) return
  update(messages, (list) => {
    const next = [...list]
    const index = new Map(next.map((item, position) => [item.id, position]))
    for (const item of patch.upserts) {
      const position = index.get(item.id)
      if (position === undefined) {
        index.set(item.id, next.length)
        next.push(item)
      } else {
        next[position] = item
      }
    }
    for (const append of patch.appends) {
      const position = index.get(append.id)
      if (position === undefined) continue
      const current = next[position]
      next[position] = { ...current, text: (current.text ?? '') + append.text }
    }
    return next
  })
}

async function send(): Promise<void> {
  const text = read(draft).trim()
  if (!text) return
  set(draft, '')
  await run(() => plugin.request('vibe.prompt', { text }))
}

async function run(call: () => Promise<ChatState>): Promise<void> {
  try {
    set(state, await call())
  } catch (failure) {
    set(state, { ...read(state), error: reason(failure) })
  }
}

function sendValue(value: string): void {
  const text = value.trim()
  if (!text) return
  set(draft, '')
  void run(() => plugin.request('vibe.prompt', { text }))
}

async function openConversation(sessionId: string): Promise<void> {
  await run(() => plugin.request('vibe.load', { sessionId }))
}

async function refreshSessions(): Promise<void> {
  try {
    const answer = await plugin.request('vibe.sessions')
    set(state, { ...read(state), sessions: answer.sessions })
  } catch (failure) {
    set(state, { ...read(state), error: reason(failure) })
  }
}

export default function Panel() {
  const view = read(state)
  const items = read(messages)
  const text = read(draft)
  const permission = view.permission
  const ready = view.agent === 'ready'
  const model = view.configs.find((config) => config.id === 'model')
  const other = view.configs.filter((config) => config.id !== 'model' && config.id !== 'agent')

  return (
    <Stack gap="sm">
      <Heading level={3}>{view.title ?? 'Mistral Vibe'}</Heading>
      <Row gap="xs" align="center" justify="between">
        <Text size="xs" muted truncate>
          {view.cwd ?? 'No folder open — open a workspace to chat in it'}
        </Text>
        <Row gap="xs" align="center">
          <StatusBadge state={view} />
          <IconButton icon="add" label="New chat" tooltip="New chat" onPress={() => void run(newChat)} />
          <IconButton
            icon="refresh"
            label="Restart agent"
            tooltip="Restart the Vibe process and replay this conversation"
            onPress={() => void run(() => plugin.request('vibe.restart'))}
          />
        </Row>
      </Row>

      {permission ? (
        <PermissionCard ask={permission} />
      ) : null}

      {view.error ? (
        <Callout tone="danger" title="Mistral Vibe" icon="warning">
          <Text size="sm">{view.error}</Text>
        </Callout>
      ) : null}

      <Box grow scroll="y" minHeight={220} padding="xs" radius="md" border>
        {items.length === 0 ? (
          <EmptyState
            title="Chat with Mistral Vibe"
            description={
              ready
                ? 'Ask a question or describe the change you want. Tools run in this workspace.'
                : 'Send a message to start the agent in this workspace.'
            }
            icon="agent"
          />
        ) : (
          <Stack gap="sm">
            {items.map((item) => (
              <Message key={item.id} item={item} />
            ))}
          </Stack>
        )}
      </Box>

      {view.busy ? (
        <Row gap="xs" align="center">
          <Spinner label="Vibe is working" labelHidden />
          <Text size="xs" muted>
            Working…
          </Text>
        </Row>
      ) : null}

      <Textarea
        label="Message Mistral Vibe"
        labelHidden
        placeholder={
          ready ? 'Message Vibe — ⌘/Ctrl+Enter sends, Enter adds a line' : 'Send to start the agent'
        }
        rows={3}
        value={text}
        onChange={(value) => set(draft, value)}
        onSubmit={sendValue}
      />
      <Row gap="xs" align="center" justify="between">
        <Row gap="xs" align="center">
          <Button icon="next" onPress={() => void send()} disabled={view.busy || text.trim().length === 0}>
            Send
          </Button>
          <Button
            variant="ghost"
            tone="danger"
            icon="stop"
            onPress={() => void run(() => plugin.request('vibe.cancel'))}
            disabled={!view.busy}
            tooltip="Stop this turn"
          >
            Stop
          </Button>
        </Row>
        {model ? (
          <Select
            label="Model"
            labelHidden
            value={model.currentValue}
            options={model.options.map((choice) => ({ value: choice.value, label: choice.name }))}
            onChange={(value) => void run(() => plugin.request('vibe.config', { id: 'model', value }))}
          />
        ) : null}
      </Row>

      <Collapsible
        title="More"
        description="Mode, thinking and past conversations"
        onChange={(open) => {
          if (open) void refreshSessions()
        }}
      >
        <Stack gap="sm">
          {other.map((config) => (
            <Select
              key={config.id}
              label={config.name}
              value={config.currentValue}
              options={config.options.map((choice) => ({ value: choice.value, label: choice.name }))}
              onChange={(value) => void run(() => plugin.request('vibe.config', { id: config.id, value }))}
            />
          ))}
          {view.commands.length > 0 ? (
            <Text size="xs" muted>
              Vibe's commands here: {view.commands.map((name) => `/${name}`).join(' ')}
            </Text>
          ) : null}
          <Separator />
          <Row gap="xs" align="center" justify="between">
            <Text size="sm" weight="medium">
              Conversations
            </Text>
            <IconButton icon="refresh" label="Refresh conversations" onPress={() => void refreshSessions()} />
          </Row>
          {view.sessions.length === 0 ? (
            <Text size="xs" muted>
              No earlier conversations on this machine yet.
            </Text>
          ) : (
            <List label="Earlier conversations">
              {view.sessions.map((session) => (
                <ListItem
                  key={session.sessionId}
                  title={session.title}
                  description={session.cwd}
                  icon={session.sessionId === view.sessionId ? 'check' : 'file'}
                  current={session.sessionId === view.sessionId}
                  onPress={() => void openConversation(session.sessionId)}
                />
              ))}
            </List>
          )}
        </Stack>
      </Collapsible>

      <Row gap="xs" align="center" justify="between">
        <Text size="xs" muted>
          {view.agentName ?? 'vibe-acp'}
          {view.usage ? ` · ${formatTokens(view.usage.used)}/${formatTokens(view.usage.size)} context` : ''}
          {view.usage && view.usage.steps > 0 ? ` · ${view.usage.steps} steps` : ''}
        </Text>
        <Button
          variant="ghost"
          size="xs"
          onPress={() => void run(() => plugin.request('vibe.stop'))}
          disabled={view.agent === 'stopped'}
          tooltip="Stop the Vibe process; the conversation stays saved"
        >
          Stop agent
        </Button>
      </Row>
    </Stack>
  )
}

function StatusBadge({ state: view }: { state: ChatState }) {
  if (view.busy) return <Badge tone="accent">Working</Badge>
  switch (view.agent) {
    case 'ready':
      return <Badge tone="success">Ready</Badge>
    case 'starting':
      return <Badge tone="warning">Starting</Badge>
    case 'error':
      return <Badge tone="danger">Failed</Badge>
    default:
      return <Badge tone="neutral">Stopped</Badge>
  }
}

function PermissionCard({ ask }: { ask: NonNullable<ChatState['permission']> }) {
  return (
    <Card title="Vibe needs your approval" description={ask.title}>
      <Stack gap="xs">
        <Text size="xs" muted>
          {ask.kind === 'execute' ? 'A command' : `A ${ask.kind} action`} waits for your answer.
        </Text>
        <Row gap="xs" wrap>
          {ask.options.map((option) => (
            <Button
              key={option.optionId}
              size="sm"
              variant={option.kind.startsWith('allow') ? 'solid' : 'ghost'}
              tone={option.kind.startsWith('reject') ? 'danger' : 'neutral'}
              onPress={() => void run(() => plugin.request('vibe.permission', { optionId: option.optionId }))}
            >
              {option.name}
            </Button>
          ))}
          <Button
            size="sm"
            variant="ghost"
            onPress={() => void run(() => plugin.request('vibe.permission', { optionId: null }))}
          >
            Refuse
          </Button>
        </Row>
      </Stack>
    </Card>
  )
}

function Message({ item }: { item: ChatItem }) {
  switch (item.role) {
    case 'user':
      return (
        <Box background="muted" padding="sm" radius="md">
          <Text size="sm" weight="medium">
            {item.text ?? ''}
          </Text>
        </Box>
      )
    case 'assistant':
      return <Markdown content={item.text ?? ''} />
    case 'thought':
      return (
        <Collapsible title="Thinking">
          <Box padding="xs">
            <Markdown content={item.text ?? ''} />
          </Box>
        </Collapsible>
      )
    case 'tool':
      return (
        <Collapsible title={item.title ?? 'Tool'} description={toolStatus(item.status ?? 'running')}>
          <Stack gap="xs">
            <Row gap="xs" align="center">
              <Badge tone={item.status === 'failed' ? 'danger' : item.status === 'done' ? 'success' : 'accent'}>
                {toolStatus(item.status ?? 'running')}
              </Badge>
            </Row>
            {item.detail ? <CodeView code={item.detail} label="Details" maxHeight="md" wrap /> : null}
          </Stack>
        </Collapsible>
      )
    case 'plan':
      return (
        <Card title={item.title ?? 'Plan'}>
          <List label="Plan">
            {(item.entries ?? []).map((entry, position) => (
              <ListItem
                key={`${position}-${entry.content}`}
                title={entry.content}
                icon={entry.status === 'completed' ? 'check' : entry.status === 'in_progress' ? 'play' : 'next'}
              />
            ))}
          </List>
        </Card>
      )
    default:
      return <Callout tone={item.title === 'warning' ? 'warning' : 'neutral'}>{item.text ?? ''}</Callout>
  }
}

function toolStatus(status: ChatItem['status']): string {
  switch (status) {
    case 'pending':
      return 'Waiting for approval'
    case 'running':
      return 'Running'
    case 'failed':
      return 'Failed'
    default:
      return 'Done'
  }
}

async function newChat(): Promise<ChatState> {
  const next = await plugin.request('vibe.newSession')
  set(messages, [])
  return next
}

function formatTokens(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`
  if (value >= 1_000) return `${Math.round(value / 1000)}k`
  return String(value)
}

function reason(failure: unknown): string {
  if (failure instanceof Error) return failure.message
  return String(failure)
}

