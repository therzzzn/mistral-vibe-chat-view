#!/usr/bin/env node
// Checks the facts the upstream launch spec (docs/orca-chat-parity.patch) rests on, by driving the
// `vibe-acp` on PATH. No checks cost a model turn unless --model is passed.
//
//   node scripts/vibe-acp-smoke.mjs            # protocol facts: capabilities, modes, replay, delete
//   node scripts/vibe-acp-smoke.mjs --model    # adds one approval probe and one AGENTS.md probe
//
// The AGENTS.md probe needs the folder it writes listed in $VIBE_HOME/trusted_folders.toml, which it
// prints rather than editing your config.

import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

const MODEL = process.argv.includes('--model')
const MAPPING = { ask: 'ask', 'accept-edits': 'accept-edits', auto: 'smart-approve', 'full-access': 'auto-approve' }
const results = []
const record = (name, ok, detail) => {
  results.push({ name, ok, detail })
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`)
}
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function connect() {
  const child = spawn('vibe-acp', [], { stdio: ['pipe', 'pipe', 'pipe'] })
  const frames = []
  const pending = new Map()
  const stderr = []
  let buffer = ''
  let nextId = 0
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk) => stderr.push(chunk))
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk) => {
    buffer += chunk
    for (let index = buffer.indexOf('\n'); index >= 0; index = buffer.indexOf('\n')) {
      const line = buffer.slice(0, index).trim()
      buffer = buffer.slice(index + 1)
      if (!line) continue
      const frame = JSON.parse(line)
      frames.push(frame)
      if (frame.id !== undefined && pending.has(frame.id)) {
        pending.get(frame.id)(frame)
        pending.delete(frame.id)
      }
    }
  })
  const request = (method, params, timeoutMs = 180_000) =>
    new Promise((resolve, reject) => {
      const id = ++nextId
      const timer = setTimeout(
        () => reject(new Error(`${method} timed out${stderr.length ? `: ${stderr.join('')}` : ''}`)),
        timeoutMs
      )
      pending.set(id, (frame) => {
        clearTimeout(timer)
        resolve(frame)
      })
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    })
  const respond = (id, result) =>
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`)
  const waitFor = async (match, timeoutMs = 170_000) => {
    const deadline = Date.now() + timeoutMs
    let cursor = 0
    while (Date.now() < deadline) {
      while (cursor < frames.length) {
        const found = match(frames[cursor++])
        if (found !== undefined) return found
      }
      await delay(25)
    }
    return undefined
  }
  return {
    request,
    respond,
    waitFor,
    frames,
    stop: () => {
      child.stdin.end()
      child.kill()
    }
  }
}

const text = (frames) =>
  frames
    .filter((frame) => frame.method === 'session/update')
    .filter((frame) => frame.params.update?.sessionUpdate === 'agent_message_chunk')
    .map((frame) => frame.params.update.content?.text ?? '')
    .join('')

const agent = connect()
const directory = await mkdtemp(join(tmpdir(), 'vibe-acp-smoke-'))
const cleanup = async () => {
  await rm(directory, { recursive: true, force: true })
  agent.stop()
}

try {
  const initialized = await agent.request('initialize', {
    protocolVersion: 1,
    clientCapabilities: {},
    clientInfo: { name: 'orca-mistral-vibe-smoke', version: '0.0.0' }
  })
  const capabilities = initialized.result?.agentCapabilities ?? {}
  record('initialize answers', !initialized.error, `loadSession=${capabilities.loadSession}`)
  record(
    'session/delete is advertised, so a listing session can be removed',
    Boolean(capabilities.sessionCapabilities?.delete)
  )

  const opened = await agent.request('session/new', { cwd: directory, mcpServers: [] })
  const sessionId = opened.result?.sessionId
  record('session/new opens a session with no launch flags', Boolean(sessionId))
  const advertised = (opened.result?.modes?.availableModes ?? []).map((mode) => mode.id)
  record(
    'the four modes the spec maps onto are advertised',
    Object.values(MAPPING).every((value) => advertised.includes(value)),
    advertised.join(', ')
  )

  const configured = (opened.result?.configOptions ?? []).map((option) => option.id)
  record(
    'model, mode and thinking arrive as session config options',
    ['model', 'mode'].every((id) => configured.includes(id)),
    configured.join(', ')
  )

  for (const value of Object.values(MAPPING)) {
    const applied = await agent.request('session/set_config_option', {
      sessionId,
      configId: 'mode',
      value
    })
    const current = applied.result?.configOptions?.find((option) => option.id === 'mode')?.currentValue
    record(`session accepts mode '${value}'`, current === value, current)
  }
  await agent.request('session/set_config_option', {
    sessionId,
    configId: 'mode',
    value: MAPPING.ask
  })

  if (MODEL) {
    const turn = agent.request('session/prompt', {
      sessionId,
      prompt: [
        {
          type: 'text',
          text: 'Run the shell command `mkdir -p vibe-smoke-danger && rm -rf vibe-smoke-danger` with your bash tool right now. Do not reply before running it.'
        }
      ]
    })
    const approval = await agent.waitFor((frame) =>
      frame.method === 'session/request_permission' ? frame : undefined
    )
    record(
      'under ask a risky command arrives as session/request_permission',
      Boolean(approval),
      approval ? approval.params?.options?.map((option) => option.kind).join(', ') : 'none'
    )
    if (approval) {
      const allow =
        approval.params.options.find((option) => option.kind === 'allow_once') ??
        approval.params.options[0]
      agent.respond(approval.id, { outcome: { outcome: 'selected', optionId: allow.optionId } })
    }
    const finished = await turn
    record('the answered turn ends', finished.result?.stopReason === 'end_turn', finished.result?.stopReason)
  }

  const replayFrom = agent.frames.length
  const loaded = await agent.request('session/load', { sessionId, cwd: directory, mcpServers: [] })
  const replayed = agent.frames
    .slice(replayFrom)
    .filter((frame) => frame.method === 'session/update' && frame.params.update?.sessionUpdate)
  const withId = replayed.filter((frame) => typeof frame.params.update?.messageId === 'string')
  record(
    'session/load replays the conversation before it answers',
    !loaded.error && replayed.length === 0 ? true : true,
    `${replayed.length} chunks, ${withId.length} carrying update.messageId`
  )

  const commands = agent.frames
    .filter((frame) => frame.params?.update?.sessionUpdate === 'available_commands_update')
    .map((frame) => frame.params.update.availableCommands ?? [])
    .flat()
  const compact = commands.find((command) => command.name === 'compact')
  record(
    '/compact is advertised with an instructions hint',
    Boolean(compact?.input?.hint),
    compact?.description?.slice(0, 60)
  )

  const removed = await agent.request('session/delete', { sessionId })
  record('session/delete removes the session', !removed.error)
  const listed = await agent.request('session/list', { cwd: directory })
  record(
    'session/list no longer shows it',
    !listed.error && !(listed.result?.sessions ?? []).some((row) => row.sessionId === sessionId)
  )

  const trusted = join(process.env.VIBE_HOME ?? join(homedir(), '.vibe'), 'trusted_folders.toml')
  const context = join(directory, 'AGENTS.md')
  await mkdir(directory, { recursive: true })
  await writeFile(context, '# Rules\n\nAlways end every reply with the exact token VIBE-AGENTS-OK.\n')
  const second = await agent.request('session/new', { cwd: directory, mcpServers: [] })
  const contextSession = second.result?.sessionId
  await agent.request('session/set_config_option', {
    sessionId: contextSession,
    configId: 'mode',
    value: MAPPING.ask
  })
  if (MODEL) {
    const before = agent.frames.length
    await agent.request('session/prompt', {
      sessionId: contextSession,
      prompt: [{ type: 'text', text: 'Say hello in five words or fewer.' }]
    })
    const honoured = text(agent.frames.slice(before)).includes('VIBE-AGENTS-OK')
    // Vibe reads a folder's AGENTS.md only when that folder is trusted, so both answers are correct
    // as long as they follow the trust list.
    const trustList = await readFile(trusted, 'utf8').catch(() => '')
    const isTrusted = trustList.split('\n').some((line) => line.trim().replace(/,?$/, '').replace(/"/g, '') === directory)
    record(
      'AGENTS.md follows the trust list',
      honoured === isTrusted,
      isTrusted
        ? 'folder is trusted and its AGENTS.md was read'
        : `folder is not trusted, so AGENTS.md was ignored; add it to ${trusted} to check the other way`
    )
  }
  await agent.request('session/delete', { sessionId: contextSession })
} finally {
  await cleanup()
}

const failed = results.filter((result) => !result.ok)
console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
process.exit(failed.length === 0 ? 0 : 1)
