import type { ChatMessage } from '@/lib/chat-messages'
import { $sessionStates } from '@/store/session-states'

/** A turn the chat's owner started: the admission stamped on its `message.start` and the last message
 *  on screen when it arrived (`turnAnchorAdmissionId` / `turnAnchorId`, set together there).
 *  Everything after the anchor, up to the next start's anchor, is that turn's. */
export interface TurnStart {
  admissionId: string
  anchorId: null | string
}

/** One turn's messages: after `after`, through `through` (null: to the end). */
export interface TurnWindow {
  after: null | string
  through: null | string
}

/** What a live delegation's submit came back with: refused (`false`), or the owner admission it got
 *  (null: accepted by a gateway whose ack names none). */
export type LiveAdmission = false | { admissionId: null | string }

/** Where `admission`'s turn stands among the session's observed `starts`. */
export function admissionTurn(
  starts: readonly TurnStart[],
  admission: null | string | undefined
): { over: boolean; started: boolean; window?: TurnWindow } {
  const index = admission ? starts.findIndex(start => start.admissionId === admission) : -1

  if (index < 0) {
    return { over: false, started: false }
  }

  const next = starts[index + 1]

  return { over: Boolean(next), started: true, window: { after: starts[index].anchorId, through: next?.anchorId ?? null } }
}

/** `messages` inside `window`. An anchor no longer on screen (the chat was re-read) bounds nothing;
 *  a next turn's anchor that is its own prompt row is that turn's, not this one's. */
export function inTurnWindow(messages: ChatMessage[], window: TurnWindow | undefined): ChatMessage[] {
  if (!window) {
    return messages
  }

  const after = window.after ? messages.findIndex(message => message.id === window.after) : -1
  const through = window.through ? messages.findIndex(message => message.id === window.through) : -1
  const end = through < 0 ? messages.length : messages[through].role === 'user' ? through : through + 1

  return messages.slice(after + 1, end)
}

/** Record every turn start of runtime session `sessionId` into `starts` until the returned stop,
 *  beginning with the one already stamped (a fresh draft's chat gets its id after its first send,
 *  whose start may land before this watch attaches). */
export function watchTurnStarts(sessionId: string, starts: TurnStart[]): () => void {
  const current = $sessionStates.get()[sessionId]
  let last = current?.turnAnchorAdmissionId ?? null

  if (last && !starts.some(start => start.admissionId === last)) {
    starts.push({ admissionId: last, anchorId: current?.turnAnchorId ?? null })
  }

  return $sessionStates.listen(states => {
    const state = states[sessionId]
    const admission = state?.turnAnchorAdmissionId ?? null

    // A re-sent start of the same admission (a reconnect replay) is the turn already recorded.
    if (admission && admission !== last) {
      starts.push({ admissionId: admission, anchorId: state?.turnAnchorId ?? null })
    }

    last = admission ?? last
  })
}
