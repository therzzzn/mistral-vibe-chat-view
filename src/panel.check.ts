// `orca plugin check` renders the panel once per scenario here, each with the worker on a fresh
// stand-in host, so a bare folder and a real conversation both get drawn.
import { defineCheck } from 'orca/testing'

export default defineCheck({
  /** A folder with nothing behind it yet. */
  fresh: { settings: { autoStart: false } },
  /** A conversation mid-turn, with an approval waiting and a tool call finished. */
  conversation: {
    // Nothing here reaches a real agent: the scenario only supplies the conversation.
    settings: { autoStart: false },
    storage: {
      conversation: {
        sessionId: 'scenario-session',
        title: 'Fix the failing build',
        cwd: '/home/me/repo',
        items: [
          { id: 'user:local-1', role: 'user', text: 'Why is the build red?' },
          {
            id: 'assistant:a1',
            role: 'assistant',
            text: 'Two tests fail:\n\n- `args.test.ts` expects 3, gets 4\n- the fixture file is missing\n\nShall I fix the fixture first?'
          },
          { id: 'tool:c1', role: 'tool', title: 'bash: npm test', status: 'failed', detail: '2 failing' },
          { id: 'thought:t1', role: 'thought', text: 'The fixture is checked in twice; start there.' }
        ]
      }
    }
  }
})
