import type { ChatMessage } from '@/lib/chat-messages'

/** A chat's turns by their user rows. A row `continuesTurn` accepts (a voice aside or steer joining
 *  the running turn) starts none. A request queued behind a running turn has no row until it runs
 *  (a queued admission shows no optimistic bubble), so the next row is where its turn begins. */
export function userTurnCount(messages: readonly ChatMessage[], continuesTurn: (message: ChatMessage) => boolean): number {
  return messages.reduce((count, message) => count + (message.role === 'user' && !continuesTurn(message) ? 1 : 0), 0)
}

/** The chat through turn `turn` (1-based): everything before the user row that starts turn `turn + 1`. */
export function throughTurn(
  messages: ChatMessage[],
  turn: number,
  continuesTurn: (message: ChatMessage) => boolean
): ChatMessage[] {
  let seen = 0

  const next = messages.findIndex(
    message => message.role === 'user' && !continuesTurn(message) && ++seen > turn
  )

  return next < 0 ? messages : messages.slice(0, next)
}
