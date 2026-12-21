import { describe, expect, it } from 'vitest'

import type { ClientSessionState } from '@/app/types'
import { $sessionStates } from '@/store/session-states'

import { admissionTurn, type TurnStart, watchTurnStarts } from './live-voice-admissions'

const state = (turnAnchorAdmissionId: null | string, turnAnchorId: null | string, turnAdmissionId = turnAnchorAdmissionId) =>
  ({ turnAdmissionId, turnAnchorAdmissionId, turnAnchorId }) as unknown as ClientSessionState

// `message.start` sets `turnAnchorId` and the admission stamped on it in one update
// (use-message-stream/gateway-event/message-stream.ts). Another stamped frame of the next admission
// before its start (`turnAdmissionId` alone) begins no turn.
describe('watchTurnStarts', () => {
  it('records each admission turn start with its anchor, and bounds the turn before it', () => {
    $sessionStates.set({ s1: state(null, null) })
    const starts: TurnStart[] = []
    const stop = watchTurnStarts('s1', starts)

    $sessionStates.set({ s1: state('adm-a', 'u-a') })
    $sessionStates.set({ s1: state('adm-a', 'u-a') })
    $sessionStates.set({ s1: state('adm-a', 'u-a', 'adm-b') })
    $sessionStates.set({ s1: state('adm-b', 'a-1') })
    stop()
    $sessionStates.set({ s1: state('adm-c', 'b-1') })

    expect(starts).toEqual([
      { admissionId: 'adm-a', anchorId: 'u-a' },
      { admissionId: 'adm-b', anchorId: 'a-1' }
    ])
    expect(admissionTurn(starts, 'adm-a')).toEqual({ over: true, started: true, window: { after: 'u-a', through: 'a-1' } })
    expect(admissionTurn(starts, 'adm-c')).toEqual({ over: false, started: false })
  })

  // A fresh draft's chat gets its runtime id after its first send: that turn's start may already be
  // stamped when the watch attaches.
  it('records the start already stamped when it attaches', () => {
    $sessionStates.set({ s2: state('adm-a', 'u-a') })
    const starts: TurnStart[] = []
    const stop = watchTurnStarts('s2', starts)
    $sessionStates.set({ s2: state('adm-b', 'a-1') })
    stop()

    expect(starts).toEqual([
      { admissionId: 'adm-a', anchorId: 'u-a' },
      { admissionId: 'adm-b', anchorId: 'a-1' }
    ])
  })
})
