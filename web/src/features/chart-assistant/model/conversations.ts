import { useEffect, useState, useSyncExternalStore } from 'react';
import { sessionStore } from '../../auth/session.ts';
import type { AssistantTurn, ChatMessage } from './types.ts';
import type { DrawingLine } from '../../terminal/pages/trading/constants.ts';
import type { CandleRange } from './drawings.ts';
import type { MarketFact } from './market-facts.ts';

export type ConversationTurn = AssistantTurn & {
  scope: string;
  paneId?: string;
  before: DrawingLine[];
  sourceBefore?: string;
  candleRanges?: CandleRange[];
  /** Candle-verified facts of the target pane captured with this request. */
  facts?: MarketFact[];
};
type Archive = { id: string; title: string; turns: ConversationTurn[] };
type Conversation = { turns: ConversationTurn[]; archives: Archive[] };
const cache = new Map<string, Conversation>();
const ownerId = () => sessionStore.getSnapshot()?.user.id ?? 'guest';
let owner = ownerId();
sessionStore.subscribe(() => {
  if (owner !== ownerId()) {
    owner = ownerId();
    cache.clear();
  }
});

export function conversationMessages(
  turns: readonly ConversationTurn[],
  limit: number,
  unavailableMessage: string,
): ChatMessage[] {
  return turns.slice(-limit).flatMap((turn) => [
    { role: 'user' as const, content: turn.prompt },
    {
      role: 'assistant' as const,
      content: JSON.stringify(
        turn.proposal ?? {
          message: unavailableMessage,
          pine: null,
          drawings: [],
        },
      ),
    },
  ]);
}

export function useAssistantOwner() {
  return useSyncExternalStore(sessionStore.subscribe, ownerId);
}

export function useConversation(identity: string) {
  const [conversation, setConversation] = useState<Conversation>(
    () => cache.get(identity) ?? { turns: [], archives: [] },
  );
  useEffect(() => {
    cache.delete(identity);
    cache.set(identity, conversation);
    while (cache.size > 8) {
      cache.delete(cache.keys().next().value!);
    }
  }, [identity, conversation]);
  const setTurns = (
    update: ConversationTurn[] | ((previous: ConversationTurn[]) => ConversationTurn[]),
  ) => {
    setConversation((previous) => ({
      ...previous,
      turns: (typeof update === 'function' ? update(previous.turns) : update).slice(-10),
    }));
  };

  return {
    ...conversation,
    setTurns,
    startNew: () =>
      setConversation((previous) => ({
        turns: [],
        archives: previous.turns.length
          ? [
              {
                id: crypto.randomUUID(),
                title: previous.turns[0]!.prompt.slice(0, 70),
                turns: previous.turns,
              },
              ...previous.archives,
            ].slice(0, 3)
          : previous.archives,
      })),
    openArchive: (id: string) =>
      setConversation((previous) => {
        const archive = previous.archives.find((item) => item.id === id);
        if (!archive) {
          return previous;
        }
        const remaining = previous.archives.filter((item) => item.id !== id);
        if (previous.turns.length) {
          remaining.unshift({
            id: crypto.randomUUID(),
            title: previous.turns[0]!.prompt.slice(0, 70),
            turns: previous.turns,
          });
        }

        return { turns: archive.turns, archives: remaining.slice(0, 3) };
      }),
  };
}
