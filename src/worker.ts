// The plugin's worker: it owns the agent process and answers the panel. Orca starts it on the
// panel's first request and stops it when idle; the conversation lives in the agent's own session
// store and in `orca.storage`, so a restart costs nothing.
import type { OrcaWorkerApi } from 'orca/worker'
import { ChatEngine, type EngineSettings } from './engine'

const DEFAULTS: EngineSettings = { command: 'vibe-acp', wslDistro: '', autoStart: true }

/** The running engine, so `deactivate` can stop the agent it started. */
let engine: ChatEngine | null = null

export default function activate(orca: OrcaWorkerApi): void {
  const chat = new ChatEngine({
    postState: (state) => orca.panels.post('vibe.state', state),
    postPatch: (patch) => orca.panels.post('vibe.patch', patch),
    storage: {
      get: (key) => orca.storage.get(key),
      set: (key, value) => orca.storage.set(key, value as never)
    },
    settings: async () => {
      const [command, wslDistro, autoStart] = await Promise.all([
        orca.settings.get('command'),
        orca.settings.get('wslDistro'),
        orca.settings.get('autoStart')
      ])
      return {
        command: typeof command === 'string' && command.trim() ? command.trim() : DEFAULTS.command,
        wslDistro: typeof wslDistro === 'string' ? wslDistro.trim() : DEFAULTS.wslDistro,
        autoStart: typeof autoStart === 'boolean' ? autoStart : DEFAULTS.autoStart
      }
    },
    workspacePath: () => focusedFolder(orca),
    log: (message) => orca.log(message)
  })
  engine = chat

  orca.panels.handle('vibe.snapshot', async (input) => chat.snapshot(input?.sessionId))
  orca.panels.handle('vibe.prompt', async (input) => chat.prompt(input.text))
  orca.panels.handle('vibe.cancel', async () => chat.cancel())
  orca.panels.handle('vibe.newSession', async () => chat.newSession())
  orca.panels.handle('vibe.load', async (input) => chat.load(input.sessionId))
  orca.panels.handle('vibe.config', async (input) => chat.setConfig(input.id, input.value))
  orca.panels.handle('vibe.permission', async (input) => chat.answerPermission(input.optionId ?? null))
  orca.panels.handle('vibe.sessions', async () => ({ sessions: await chat.listSessions() }))
  orca.panels.handle('vibe.restart', async () => chat.restart())
  orca.panels.handle('vibe.stop', async () => chat.stop())

  orca.log('Mistral Vibe chat ready')
}

/**
 * The folder of the workspace Orca shows, which is the folder a conversation opens in. A plugin
 * worker runs on the desktop machine, so this is the desktop's own path for it.
 */
async function focusedFolder(orca: OrcaWorkerApi): Promise<string | null> {
  try {
    const context = (await orca.host.call('workspace.readContext', {})) as { workspaceId?: string } | null
    const workspaceId = context?.workspaceId
    if (!workspaceId) return null
    const listed = (await orca.host.call('workspace.list', {})) as {
      workspaces?: { id?: string; path?: string }[]
    }
    const match = (listed.workspaces ?? []).find((row) => row.id === workspaceId)
    return match?.path ?? null
  } catch (failure) {
    orca.log(`could not read the workspace folder: ${(failure as Error).message}`)
    return null
  }
}

export function deactivate(): void {
  // Orca stops the worker when it has been idle: take the agent process with it, so nothing is
  // left running behind a panel nobody is looking at.
  engine?.dispose()
  engine = null
}
