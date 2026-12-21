import type { ClientSessionState } from '@/app/types'
import type { ChatMessage } from '@/lib/chat-messages'
import { $sessionStates } from '@/store/session-states'

/** Where a turn begins: the last message on screen when its `message.start` arrived. `rowId` is that
 *  message's durable row, learned as soon as it is bound, so the boundary survives the chat being
 *  re-read from the transcript (new message ids, same rows). */
export interface TurnAnchor {
  id: string
  rowId?: number
}

/** A turn the chat's owner started: the admission stamped on its `message.start` and its anchor
 *  (`turnAnchorAdmissionId` / `turnAnchorId`, set together there). Everything after the anchor,
 *  up to the next start's anchor, is that turn's. */
export interface TurnStart {
  admissionId: string
  anchor: null | TurnAnchor
}

/** One turn's messages: after `after` (null: the chat's start), through `through` (null: the end). */
export interface TurnWindow {
  after: null | TurnAnchor
  through: null | TurnAnchor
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

  return { over: Boolean(next), started: true, window: { after: starts[index].anchor, through: next?.anchor ?? null } }
}

const sourceRows = (message: ChatMessage) =>
  message.parts.map(part => (part as { sourceRowId?: number }).sourceRowId).filter(row => row !== undefined)

/** `anchor`'s index in `messages` (by id, else by its durable row), or null when it is not there. */
function locate(messages: ChatMessage[], anchor: TurnAnchor): null | number {
  const byId = messages.findIndex(message => message.id === anchor.id)

  if (byId >= 0) {
    anchor.rowId ??= messages[byId].rowId

    return byId
  }

  const row = anchor.rowId

  if (row === undefined) {
    return null
  }

  const byRow = messages.findLastIndex(message => message.rowId === row || sourceRows(message).includes(row))

  return byRow < 0 ? null : byRow
}

/** `messages` inside `window` (absent: the whole chat, a legacy gateway's read). A boundary that can
 *  no longer be found yields nothing, never more; a next turn's anchor that is its own prompt row is
 *  that turn's, not this one's. */
export function inTurnWindow(messages: ChatMessage[], window: TurnWindow | undefined): ChatMessage[] {
  if (!window) {
    return messages
  }

  const after = window.after ? locate(messages, window.after) : -1
  const through = window.through ? locate(messages, window.through) : messages.length

  if (after === null || through === null) {
    return []
  }

  const end = through < messages.length && messages[through].role === 'user' ? through : through + 1

  return messages.slice(after + 1, Math.min(end, messages.length))
}

/** The earliest start a request may still need: its own once recorded, else any recorded after
 *  `after` (the newest start when it was sent; none then, or one since pruned: all of them). */
export function neededFrom(
  starts: readonly TurnStart[],
  admission: null | string | undefined,
  after: null | TurnStart | undefined
): number {
  const own = admission ? starts.findIndex(start => start.admissionId === admission) : -1

  if (own >= 0) {
    return own
  }

  return after ? starts.indexOf(after) + 1 : 0
}

/** Drop the starts no outstanding request needs (`needed`: each one's `neededFrom`). A request's
 *  own start and every later one (its window's end) stay; with none outstanding only the newest
 *  does. */
export function pruneTurnStarts(starts: TurnStart[], needed: readonly number[]): void {
  const keepFrom = needed.length ? Math.min(...needed) : starts.length - 1

  if (keepFrom > 0) {
    starts.splice(0, keepFrom)
  }
}

/** Record every turn start of runtime session `sessionId` into `starts` until the returned stop,
 *  beginning with the one already stamped (a fresh draft's chat gets its id after its first send,
 *  whose start may land before this watch attaches). */
export function watchTurnStarts(sessionId: string, starts: TurnStart[]): () => void {
  const anchorOf = (state: ClientSessionState | undefined): null | TurnAnchor => {
    const id = state?.turnAnchorId

    return id ? { id, rowId: state?.messages.find(message => message.id === id)?.rowId } : null
  }

  const current = $sessionStates.get()[sessionId]
  let last = current?.turnAnchorAdmissionId ?? null

  if (last && !starts.some(start => start.admissionId === last)) {
    starts.push({ admissionId: last, anchor: anchorOf(current) })
  }

  return $sessionStates.listen(states => {
    const state = states[sessionId]
    const admission = state?.turnAnchorAdmissionId ?? null

    // A re-sent start of the same admission (a reconnect replay) is the turn already recorded.
    if (admission && admission !== last) {
      starts.push({ admissionId: admission, anchor: anchorOf(state) })
    }

    last = admission ?? last
  })
}
