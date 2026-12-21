// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { type ChatMessage, collectUnspokenTurnSpeech } from '@/lib/chat-messages'
import type { VoiceLiveHandlers } from '@/lib/voice-live'

import { throughTurn, userTurnCount } from './live-voice-turns'
import { useVoiceLiveConversation } from './use-voice-live-conversation'

// #142410: under display.busy_input_mode steer/queue a newer spoken request never kills the
// running turn (and its tool call): steer joins it, queue waits behind it. Gemini Live is the
// transport (its hand-offs carry the explicit request).

const transport = vi.hoisted(() => ({
  handlers: [] as VoiceLiveHandlers[],
  speak: [] as [null | string, string][]
}))

vi.mock('@/lib/gemini-live', () => ({
  GeminiLiveSession: class {
    activeDelegationId: null | string = null
    close = vi.fn()
    connected = true
    instruct = vi.fn()
    progress = vi.fn()
    sessionId: null | string = null
    setMuted = vi.fn()
    speak = vi.fn((id: null | string, text: string) => transport.speak.push([id, text]))
    think = vi.fn()
    wrapUp = vi.fn()
    contextWindow = () => []

    constructor(handlers: VoiceLiveHandlers) {
      transport.handlers.push(handlers)
    }

    async start(): Promise<void> {}
  }
}))

describe('Live voice: busy_input_mode keeps a running turn for a newer request', () => {
  beforeEach(() => {
    transport.handlers.length = 0
    transport.speak.length = 0
  })
  afterEach(cleanup)

  /** A call whose voice handed off `Run the slow build`, now running (busy). */
  async function runningCall(
    busyInputMode: 'queue' | 'steer',
    steerResult: (() => Promise<boolean>) | boolean | Promise<boolean>
  ) {
    const onSubmit = vi.fn()
    const onInterrupt = vi.fn()
    const onSteer = vi.fn(() => (typeof steerResult === 'function' ? steerResult() : steerResult))

    const hook = renderHook(
      ({ busy }: { busy: boolean }) =>
        useVoiceLiveConversation({
          busy,
          busyInputMode,
          consumePendingResponse: vi.fn(),
          enabled: true,
          mode: 'gemini-live',
          onInterrupt,
          onSteer,
          onSubmit,
          pendingResponse: () => null,
          seedHistory: () => []
        }),
      { initialProps: { busy: false } }
    )

    await act(async () => {
      await hook.result.current.start()
    })
    const handlers = transport.handlers[0]
    const heard = [{ endMs: 1_000, speaker: 'user' as const, startMs: 0, text: 'Run the slow build' }]

    act(() => {
      void handlers.onDelegation('del-1', heard, { action: 'ask', request: 'Run the slow build' })
    })
    hook.rerender({ busy: true })

    const handOff = (id: string, action?: 'ask') =>
      act(async () => {
        void handlers.onDelegation(id, heard, { action, request: 'And also run the linter' })
        await Promise.resolve()
      })

    return { handOff, onInterrupt, onSteer, onSubmit }
  }

  // A refused steer is a fresh request, still without the interrupt.
  // A hand-off with no action (GPT-Live's ordinary one) is a request too.
  it.each([
    ['steer', true, 'ask', 1, 1],
    ['steer', true, undefined, 1, 1],
    ['steer', false, 'ask', 1, 2],
    ['queue', true, 'ask', 0, 2]
  ] as const)('busy_input_mode %s (steer accepted: %s, action %s) never interrupts the running turn', async (mode, accepted, action, steers, submits) => {
    const { handOff, onInterrupt, onSteer, onSubmit } = await runningCall(mode, accepted)
    await handOff('del-2', action)

    expect(onInterrupt).not.toHaveBeenCalled()
    expect(onSteer).toHaveBeenCalledTimes(steers)

    if (steers) {
      expect(onSteer).toHaveBeenCalledWith('And also run the linter', 'steer')
    }

    expect(onSubmit).toHaveBeenCalledTimes(submits)
  })

  // Gemini can hand one request off twice: the steered follow-up is the running request then, and
  // a refusal landing after the repeat still submits it once.
  it('a repeated hand-off of a steered request is not steered twice, nor lost when refused', async () => {
    let refuse = (_accepted: boolean) => {}
    const pending = new Promise<boolean>(resolve => (refuse = resolve))
    const { handOff, onInterrupt, onSteer, onSubmit } = await runningCall('steer', pending)
    await handOff('del-2', 'ask')
    await handOff('del-3', 'ask')
    await act(async () => {
      refuse(false)
      await pending
      await Promise.resolve()
    })

    expect(onSteer).toHaveBeenCalledTimes(1)
    expect(onSubmit).toHaveBeenCalledTimes(2)
    expect(onInterrupt).not.toHaveBeenCalled()
  })

  // A queued request never takes the running turn's answer, nor settles before its own turn runs:
  // A answers after B queued (then a quiet gap, or B's turn at once), then B answers.
  it.each(['a quiet gap', 'no gap'])('each queued turn is spoken under its own delegation (%s)', async gap => {
    vi.useFakeTimers()

    try {
      const continuesTurn = (message: ChatMessage) => message.voiceAside === true
      const chat = { messages: [] as ChatMessage[], spoken: null as null | string }
      const row = (id: string, role: 'assistant' | 'user', text: string) =>
        ({ id, parts: [{ text, type: 'text' }], role }) as ChatMessage
      const slice = (turn?: number) => (turn === undefined ? chat.messages : throughTurn(chat.messages, turn, continuesTurn))
      const onSubmit = vi.fn()
      const onInterrupt = vi.fn()

      const hook = renderHook(
        ({ busy }: { busy: boolean }) =>
          useVoiceLiveConversation({
            busy,
            busyInputMode: 'queue',
            consumePendingResponse: turn => {
              chat.spoken = slice(turn).findLast(message => message.role === 'assistant')?.id ?? chat.spoken
            },
            enabled: true,
            mode: 'gemini-live',
            onInterrupt,
            onSubmit,
            pendingResponse: turn => collectUnspokenTurnSpeech(slice(turn), chat.spoken, continuesTurn),
            seedHistory: () => [],
            turnCount: () => userTurnCount(chat.messages, continuesTurn)
          }),
        { initialProps: { busy: false } }
      )

      await act(async () => {
        await hook.result.current.start()
      })
      const handlers = transport.handlers[0]
      const heard = [{ endMs: 1_000, speaker: 'user' as const, startMs: 0, text: 'Run the slow build' }]
      const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms))

      act(() => {
        void handlers.onDelegation('del-1', heard, { action: 'ask', request: 'Run the slow build' })
      })
      chat.messages.push(row('u-a', 'user', 'Run the slow build'))
      hook.rerender({ busy: true })
      await wait(500)
      await act(async () => {
        void handlers.onDelegation('del-2', heard, { action: 'ask', request: 'And also run the linter' })
        await Promise.resolve()
      })
      await wait(500)

      chat.messages.push(row('a-1', 'assistant', 'The build passed.'))

      if (gap === 'a quiet gap') {
        hook.rerender({ busy: false })
        await wait(3_000)
      }

      // B's queued turn runs: its row, then its answer.
      chat.messages.push(row('u-b', 'user', 'And also run the linter'))
      hook.rerender({ busy: true })
      await wait(3_000)
      chat.messages.push(row('b-1', 'assistant', 'The linter is clean.'))
      hook.rerender({ busy: false })
      await wait(5_000)

      expect(onInterrupt).not.toHaveBeenCalled()
      expect(onSubmit).toHaveBeenCalledTimes(2)
      const said = (id: string) => transport.speak.filter(([to]) => to === id).map(([, text]) => text).join(' ')
      expect(said('del-1')).toContain('The build passed.')
      expect(said('del-1')).not.toContain('linter')
      expect(said('del-2')).toContain('The linter is clean.')
      expect(said('del-2')).not.toContain('build passed')
    } finally {
      vi.useRealTimers()
    }
  })

  // An ambiguous steer failure (a timeout: it may have landed) is never sent again as a request.
  it('a steer that fails ambiguously is not resent', async () => {
    const { handOff, onInterrupt, onSteer, onSubmit } = await runningCall('steer', () => Promise.reject(new Error('timeout')))
    await handOff('del-2', 'ask')
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(onSteer).toHaveBeenCalledTimes(1)
    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(onInterrupt).not.toHaveBeenCalled()
  })
})
