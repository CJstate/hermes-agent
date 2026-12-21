// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { VoiceLiveHandlers } from '@/lib/voice-live'

import { useVoiceLiveConversation } from './use-voice-live-conversation'

// #142410: under display.busy_input_mode steer/queue a newer spoken request never kills the
// running turn (and its tool call): steer joins it, queue waits behind it. Gemini Live is the
// transport (its hand-offs carry the explicit request).

const transport = vi.hoisted(() => ({ handlers: [] as VoiceLiveHandlers[] }))

vi.mock('@/lib/gemini-live', () => ({
  GeminiLiveSession: class {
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
    }

    async start(): Promise<void> {}
  }
}))

describe('Live voice: busy_input_mode keeps a running turn for a newer request', () => {
  beforeEach(() => {
    transport.handlers.length = 0
  })
  afterEach(cleanup)

  /** A call whose voice handed off `Run the slow build`, now running (busy). */
  async function runningCall(busyInputMode: 'queue' | 'steer', accepted: boolean) {
    const onSubmit = vi.fn()
    const onInterrupt = vi.fn()
    const onSteer = vi.fn(() => accepted)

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

    const handOff = (id: string) =>
      act(async () => {
        void handlers.onDelegation(id, heard, { action: 'ask', request: 'And also run the linter' })
        await Promise.resolve()
      })

    return { handOff, onInterrupt, onSteer, onSubmit }
  }

  // A refused steer is a fresh request, still without the interrupt.
  it.each([
    ['steer', true, 1, 1],
    ['steer', false, 1, 2],
    ['queue', true, 0, 2]
  ] as const)('busy_input_mode %s (steer accepted: %s) never interrupts the running turn', async (mode, accepted, steers, submits) => {
    const { handOff, onInterrupt, onSteer, onSubmit } = await runningCall(mode, accepted)
    await handOff('del-2')

    expect(onInterrupt).not.toHaveBeenCalled()
    expect(onSteer).toHaveBeenCalledTimes(steers)

    if (steers) {
      expect(onSteer).toHaveBeenCalledWith('And also run the linter', 'steer')
    }

    expect(onSubmit).toHaveBeenCalledTimes(submits)
  })

  // Gemini can hand one request off twice: the steered follow-up is the running request then.
  it('a repeated hand-off of a steered request is not steered twice', async () => {
    const { handOff, onInterrupt, onSteer, onSubmit } = await runningCall('steer', true)
    await handOff('del-2')
    await handOff('del-3')

    expect(onSteer).toHaveBeenCalledTimes(1)
    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(onInterrupt).not.toHaveBeenCalled()
  })
})
