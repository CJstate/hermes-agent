import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { COMMENTARY_START_MS, LiveCommentaryQueue } from './voice-live-commentary'

describe('LiveCommentaryQueue', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('reports a reading the voice never started, with all it was handed, and not one it voiced', () => {
    const send = vi.fn()
    const abandoned = vi.fn()
    const started = vi.fn()
    const queue = new LiveCommentaryQueue(send, () => false, abandoned, started)

    queue.say('d1', 'You have seven open tasks.')
    queue.say('d1', 'Two are due today.')
    vi.advanceTimersByTime(COMMENTARY_START_MS + 200)

    expect(send).toHaveBeenCalledTimes(2)
    expect(abandoned.mock.calls).toEqual([['d1', 'You have seven open tasks. Two are due today.']])

    queue.say('d2', 'Lisbon is 14 degrees.')
    queue.voiceHeard()
    // Handed while that reading is voiced: queued, not part of the reading that started.
    queue.say('d2', 'Clear skies.')
    queue.voiceHeard()
    vi.advanceTimersByTime(COMMENTARY_START_MS + 200)

    expect(abandoned).toHaveBeenCalledTimes(1)
    expect(started.mock.calls).toEqual([['d2', 'Lisbon is 14 degrees.']])
  })
})
