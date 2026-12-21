// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import type { VoiceLiveHandlers } from '@/lib/voice-live'

import { useVoiceLiveConversation } from './use-voice-live-conversation'

// GPT-Live's transport gives up on a reading the voice never started (voice-live-commentary.ts) and
// says so (`onSpeechUnheard`): Hermes' finished answer must not be lost with it, nor said twice over.

const transport = vi.hoisted(() => ({
  handlers: [] as VoiceLiveHandlers[],
  sessions: [] as { speak: ReturnType<typeof vi.fn> }[]
}))

vi.mock('@/lib/voice-live', async importOriginal => {
  const actual = (await importOriginal()) as Record<string, unknown>

  return {
    ...actual,
    VoiceLiveSession: class {
      activeDelegationId: null | string = null
      close = vi.fn()
      connected = true
      instruct = vi.fn()
      progress = vi.fn()
      sessionId: null | string = null
      setMuted = vi.fn()
      speak = vi.fn()
      think = vi.fn()
      wrapUp = vi.fn()

      contextWindow = () => []

      constructor(handlers: VoiceLiveHandlers) {
        transport.handlers.push(handlers)
        transport.sessions.push(this)
      }

      async start(): Promise<void> {}
    }
  }
})

interface VoiceReply {
  bubbles: { correction: number; id: string; text: string }[]
  corrections: number
  id: string
  pending: boolean
  text: string
}

const voiceReply = (pending: boolean, [id, text]: [string, string]): VoiceReply => ({
  bubbles: [{ correction: 0, id, text }],
  corrections: 0,
  id,
  pending,
  text
})

beforeEach(() => {
  transport.handlers.length = 0
  transport.sessions.length = 0
  vi.useFakeTimers()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

it('a finished answer the voice never started reading is offered once more, and never a third time', async () => {
  let reply: null | VoiceReply = null
  const hook = renderHook(({ busy }) =>
    useVoiceLiveConversation({
      busy,
      consumePendingResponse: () => {
        reply = null
      },
      enabled: true,
      onSubmit: vi.fn(),
      pendingResponse: () => reply,
      seedHistory: () => []
    }), { initialProps: { busy: false } }
  )
  const wait = (ms: number) => act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })

  await act(async () => {
    await hook.result.current.start()
  })
  const handlers = transport.handlers.at(-1)!
  const session = transport.sessions.at(-1)!
  act(() => {
    void handlers.onDelegation('d1', [{ endMs: 1, speaker: 'user', startMs: 0, text: 'weather in Lisbon' }])
  })
  hook.rerender({ busy: true })
  await wait(3_000)
  reply = voiceReply(false, ['a1', 'Lisbon is 14 degrees and clear.'])
  hook.rerender({ busy: false })
  await wait(2_000)
  expect(session.speak.mock.calls.filter(([id]) => id === 'd1')).toHaveLength(1)

  // The transport gave up on that reading: the voice produced nothing for it.
  act(() => handlers.onSpeechUnheard?.('d1', 'Lisbon is 14 degrees and clear.'))
  await wait(400)
  act(() => handlers.onSpeechUnheard?.('d1', 'Lisbon is 14 degrees and clear.'))
  await wait(2_000)

  expect(session.speak.mock.calls.filter(([id]) => id === 'd1')).toEqual([
    ['d1', 'Lisbon is 14 degrees and clear.'],
    ['d1', 'Lisbon is 14 degrees and clear.']
  ])
})
