// The few Node APIs this plugin uses, declared here so the plugin type-checks without
// @types/node (Orca's generated tsconfig carries no `node` types). Only what src/acp.ts calls.
/** The worker runs in Node; Orca's generated tsconfig carries no Node types. */
declare const process: {
  env: Record<string, string | undefined>
  cwd(): string
  platform: string
}

declare module 'node:child_process' {
  export type Readable = { on(event: 'data', listener: (chunk: { toString(): string }) => void): void }
  export type Writable = {
    write(chunk: string): boolean
    end(): void
    on(event: 'error', listener: (error: Error) => void): void
  }
  export type ChildProcess = {
    stdout: Readable
    stderr: Readable
    stdin: Writable
    pid?: number
    killed: boolean
    kill(signal?: string): boolean
    on(event: 'exit', listener: (code: number | null, signal: string | null) => void): void
    on(event: 'error', listener: (error: Error) => void): void
  }
  export function spawn(
    command: string,
    args?: readonly string[],
    options?: {
      cwd?: string
      env?: Record<string, string | undefined>
      stdio?: readonly string[]
      windowsHide?: boolean
    }
  ): ChildProcess
}
