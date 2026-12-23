import { describe, expect, it, vi } from 'vitest';
import {
  MAX_CHAT_MESSAGES,
  MAX_PINE_REPAIRS,
  checkPineSource,
  isEmptyOutputResult,
  pineLineExcerpt,
  pineRepairFeedback,
  runPineProposalLoop,
} from '../../../src/features/chart-assistant/model/pine-repair.ts';
import type {
  ChatMessage,
  Proposal,
} from '../../../src/features/chart-assistant/model/types.ts';
import { PineSession } from '../../../src/features/pine/runtime/session.ts';
import { pineBars } from '../../../src/features/pine/runtime/bars.ts';
import type { PineResult } from '../../../src/features/pine/runtime/types.ts';

const BROKEN = '//@version=6\nindicator("AI Mean")\nplot(unknownSeries)';
const FIXED = '//@version=6\nindicator("AI Mean", overlay=true)\nplot(ta.sma(close, 7))';
const proposal = (source: string | null): Proposal => ({
  message: 'Draft',
  drawings: [],
  pine: source == null ? null : { source, title: 'AI Mean' },
});
/** Real Worker semantics on the main thread (tests only). */
const realCheck = async (source: string): Promise<PineResult> =>
  new PineSession().execute({
    rid: 1,
    type: 'compile',
    source,
    meta: { ticker: 'XAUUSD', tfSeconds: 900 },
  });
const user: ChatMessage[] = [{ role: 'user', content: 'Write a mean indicator' }];

describe('Zone AI Pine repair loop', () => {
  it('stops after at most two repair calls and never reports a failing script as ok', async () => {
    const ask = vi.fn(async () => ({ response: 'r', proposal: proposal(BROKEN) }));
    const attempts: number[] = [];
    const final = await runPineProposalLoop({
      messages: user,
      ask,
      check: realCheck,
      onAttempt: (attempt) => attempts.push(attempt.attempt),
    });
    expect(MAX_PINE_REPAIRS).toBe(2);
    expect(ask).toHaveBeenCalledTimes(1 + MAX_PINE_REPAIRS);
    expect(attempts).toEqual([0, 1, 2]);
    expect(final?.pine?.result.ok).toBe(false);
    expect(final?.attempt).toBe(2);
    // A larger requested limit is clamped to the documented two repairs.
    ask.mockClear();
    await runPineProposalLoop({ messages: user, ask, check: realCheck, maxRepairs: 9 });
    expect(ask).toHaveBeenCalledTimes(3);
    ask.mockClear();
    await runPineProposalLoop({ messages: user, ask, check: realCheck, maxRepairs: 0 });
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it('feeds the exact diagnostic and the failing line back, then accepts the repair', async () => {
    const seen: ChatMessage[][] = [];
    const ask = vi.fn(async (messages: ChatMessage[], attempt: number) => {
      seen.push(messages);

      return { response: attempt, proposal: proposal(attempt ? FIXED : BROKEN) };
    });
    const final = await runPineProposalLoop({ messages: user, ask, check: realCheck });
    expect(ask).toHaveBeenCalledTimes(2);
    expect(final).toMatchObject({ attempt: 1, response: 1 });
    expect(final?.pine?.result.ok).toBe(true);
    expect(final?.proposal.pine?.source).toBe(FIXED);
    expect(seen[0]).toEqual(user);
    const [, previous, feedback] = seen[1]!;
    expect(previous).toEqual({
      role: 'assistant',
      content: JSON.stringify(proposal(BROKEN)),
    });
    expect(feedback?.role).toBe('user');
    expect(feedback?.content).toContain('automatic repair 1 of 2');
    expect(feedback?.content).toContain('line 3');
    expect(feedback?.content).toContain('unknownSeries');
    expect(feedback?.content).toContain('> 3 | plot(unknownSeries)');
    // The caller's message list is not mutated.
    expect(user).toHaveLength(1);
  });

  it('applies deterministic pre-repair without spending a model call', async () => {
    const ask = vi.fn(async () => ({
      response: null,
      proposal: proposal('study("Old")\nplot(sma(close, 5))'),
    }));
    const final = await runPineProposalLoop({ messages: user, ask, check: realCheck });
    expect(ask).toHaveBeenCalledTimes(1);
    expect(final?.pine?.result.ok).toBe(true);
    expect(final?.pine?.fixes).toEqual(
      expect.arrayContaining(['v4-names', 'version-header']),
    );
    expect(final?.proposal.pine?.source).toBe(
      '//@version=5\nindicator("Old")\nplot(ta.sma(close, 5))',
    );
  });

  it('finishes immediately for proposals without Pine and stops when aborted', async () => {
    const check = vi.fn(realCheck);
    const ask = vi.fn(async () => ({ response: 0, proposal: proposal(null) }));
    const final = await runPineProposalLoop({ messages: user, ask, check });
    expect(final?.pine).toBeUndefined();
    expect(check).not.toHaveBeenCalled();
    let aborted = false;
    const failing = vi.fn(async () => {
      aborted = true;

      return { response: 0, proposal: proposal(BROKEN) };
    });
    expect(
      await runPineProposalLoop({
        messages: user,
        ask: failing,
        check,
        isAborted: () => aborted,
      }),
    ).toBeNull();
    expect(failing).toHaveBeenCalledTimes(1);
    expect(check).not.toHaveBeenCalled();
  });

  it('keeps the original text when only the original passes the check', async () => {
    const original = 'indicator("x")\nplot(close)';
    const check = vi.fn(async (source: string) =>
      source === original ? { ok: true } : { ok: false, errors: [{ message: 'no' }] },
    );
    expect(await checkPineSource(original, check)).toEqual({
      source: original,
      result: { ok: true },
      fixes: [],
    });
    expect(check).toHaveBeenCalledTimes(2);
  });

  it('keeps repair calls within Core’s 20-message cap for long histories', async () => {
    const history: ChatMessage[] = Array.from({ length: 18 }, (_, index) => ({
      role: index % 2 ? 'assistant' : 'user',
      content: `turn ${index}`,
    }));
    const question: ChatMessage = { role: 'user', content: 'Write a mean indicator' };
    const seen: ChatMessage[][] = [];
    await runPineProposalLoop({
      messages: [...history, question],
      ask: async (messages) => {
        seen.push(messages);

        return { response: 0, proposal: proposal(BROKEN) };
      },
      check: realCheck,
    });
    expect(seen).toHaveLength(3);
    for (const messages of seen) {
      expect(messages.length).toBeLessThanOrEqual(MAX_CHAT_MESSAGES);
      expect(messages[0]?.role).toBe('user');
      expect(messages).toContainEqual(question);
      expect(messages.at(-1)?.role).toBe('user');
    }
  });

  it('reports a clean run without visible output as a note, not a repair', async () => {
    const source =
      '//@version=6\nindicator("Long", overlay=true)\nplot(ta.sma(close, 500))';
    // Real Worker semantics: 180 snapshot bars cannot fill a 500-bar SMA.
    const candles = Array.from({ length: 180 }, (_, index) => ({
      time: 1_700_006_400 + index * 900,
      open: 2000 + index,
      high: 2002 + index,
      low: 1998 + index,
      close: 2001 + index,
      volume: 100,
    }));
    const empty = new PineSession().execute({
      rid: 3,
      type: 'validate',
      source,
      bars: pineBars(candles),
      meta: { ticker: 'XAUUSD', tickerid: 'XAUUSD', tfSeconds: 900 },
    });
    expect(empty.ok).toBe(false);
    expect(empty.errors?.[0]?.message).toContain('produced no plots');
    expect(isEmptyOutputResult(empty)).toBe(true);
    expect(isEmptyOutputResult({ ok: false, errors: [{ message: 'x', line: 2 }] })).toBe(
      false,
    );
    const ask = vi.fn(async () => ({ response: 0, proposal: proposal(source) }));
    const final = await runPineProposalLoop({
      messages: user,
      ask,
      check: async () => empty,
    });
    expect(ask).toHaveBeenCalledTimes(1);
    expect(final?.pine?.emptyOutput).toBe(true);
    expect(final?.pine?.result.ok).toBe(true);
    expect(final?.pine?.result.errors).toBeUndefined();
    expect(final?.pine?.result.decl).toBeDefined();
  });

  it('bounds feedback size and excerpts for the 4000-character trading question limit', () => {
    const source = Array.from(
      { length: 40 },
      (_, index) => `x${index} = ${'a'.repeat(300)}`,
    ).join('\n');
    const errors = Array.from({ length: 30 }, (_, index) => ({
      message: `Undeclared identifier ${'b'.repeat(500)}`,
      line: index + 1,
    }));
    const feedback = pineRepairFeedback(source, errors, 2);
    expect(feedback.length).toBeLessThan(4_000);
    expect(feedback).toContain('more errors omitted');
    expect(feedback).toContain('automatic repair 2 of 2');
    expect(pineRepairFeedback(BROKEN, [{ message: 'bad' }], 0)).toContain(
      'repair requested by the user',
    );
    expect(pineLineExcerpt('a\nb\nc', 2)).toBe('  1 | a\n> 2 | b\n  3 | c');
    expect(pineLineExcerpt('a\nb', 9)).toBe('');
  });
});
