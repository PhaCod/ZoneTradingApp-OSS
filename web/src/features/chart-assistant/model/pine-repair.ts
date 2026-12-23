/**
 * Zone AI's Pine generation loop: every proposed script is cleaned by the deterministic
 * pre-repair pass, checked in the bounded Pine Worker and, when it fails, sent back to
 * the model with the exact diagnostics and line excerpts. At most MAX_PINE_REPAIRS model
 * calls are made; a script that still fails is shown with its errors and never applied.
 */
import type { PineDiagnostic, PineResult } from '../../pine/runtime/types.ts';
import { preRepairPineSource, type PinePreRepairFix } from './pine-pre-repair.ts';
import type { ChatMessage, Proposal } from './types.ts';

/** Documented limit (docs/architecture/chart-assistant.md): two automatic repair calls. */
export const MAX_PINE_REPAIRS = 2;
/** Core's chat bodies (personal relay and Trading AI) accept at most 20 messages. */
export const MAX_CHAT_MESSAGES = 20;
/** Trading AI bounds the current question to 4000 characters; stay well inside it. */
const FEEDBACK_LIMIT = 3_400;
const MAX_ERRORS = 6;
const EXCERPT_WIDTH = 160;

export interface PineCheck {
  /** Source that was checked: the pre-repaired text, or the original when only it passes. */
  source: string;
  result: PineResult;
  fixes: PinePreRepairFix[];
  /**
   * The script compiled and ran without errors but drew nothing on the bounded candle
   * snapshot (at most a few hundred bars). Long lookbacks or rare signals legitimately do
   * that, so it is reported as a note instead of a failure and never sent for repair.
   */
  emptyOutput?: boolean;
}

/**
 * A failed `validate` result that still carries the declaration compiled and ran
 * cleanly: only the Worker's "produced no visible output" verdict failed it. Compile and
 * runtime errors never include `decl`.
 */
export function isEmptyOutputResult(result: PineResult): boolean {
  return !result.ok && !!result.decl;
}

function relaxEmptyOutput(result: PineResult): { result: PineResult; empty: boolean } {
  if (!isEmptyOutputResult(result)) {
    return { result, empty: false };
  }
  const relaxed: PineResult = { ...result, ok: true };
  delete relaxed.errors;

  return { result: relaxed, empty: true };
}

/**
 * Pre-repair, then check. The original text is kept when the repaired one fails but the
 * original passes, so a deterministic pass can never make a working script worse.
 */
export async function checkPineSource(
  source: string,
  check: (source: string) => Promise<PineResult>,
): Promise<PineCheck> {
  const checked = async (text: string) => relaxEmptyOutput(await check(text));
  const repaired = preRepairPineSource(source);
  const first = await checked(repaired.source);
  const done = (
    text: string,
    value: { result: PineResult; empty: boolean },
    fixes: PinePreRepairFix[],
  ): PineCheck => ({
    source: text,
    result: value.result,
    fixes,
    ...(value.empty ? { emptyOutput: true } : {}),
  });
  if (first.result.ok || repaired.source === source) {
    return done(repaired.source, first, repaired.fixes);
  }
  const original = await checked(source);

  return original.result.ok
    ? done(source, original, [])
    : done(repaired.source, first, repaired.fixes);
}

const clip = (text: string, width: number) =>
  text.length > width ? `${text.slice(0, width - 3)}...` : text;

/** The diagnostic line with one line of context on each side, numbered like the editor. */
export function pineLineExcerpt(source: string, line: number | null | undefined): string {
  const lines = source.split('\n');
  if (!line || line < 1 || line > lines.length) {
    return '';
  }
  const width = String(Math.min(lines.length, line + 1)).length;

  return lines
    .slice(Math.max(0, line - 2), Math.min(lines.length, line + 1))
    .map((text, offset) => {
      const number = Math.max(1, line - 1) + offset;

      return `${number === line ? '>' : ' '} ${String(number).padStart(width)} | ${clip(text, EXCERPT_WIDTH)}`;
    })
    .join('\n');
}

/** Compact repair request: exact Worker diagnostics plus the failing line excerpts. */
export function pineRepairFeedback(
  source: string,
  errors: readonly PineDiagnostic[],
  attempt: number,
  maxRepairs = MAX_PINE_REPAIRS,
): string {
  const head =
    'The Pine script in your last pine.source failed the ZoneTrading Pine check ' +
    (attempt > 0
      ? `(automatic repair ${attempt} of ${maxRepairs}).`
      : '(repair requested by the user).');
  const tail =
    'Return the same JSON object with a corrected COMPLETE pine.source: fix only these ' +
    'errors, keep the requested behaviour and //@version=6, and use only constructs from ' +
    'the Pine generation guide. Line numbers refer to the script you returned.';
  const items: string[] = [];
  let used = head.length + tail.length + 40;
  const list = errors.length ? errors : [{ message: 'Unknown Pine error.' }];
  for (const [index, error] of list.slice(0, MAX_ERRORS).entries()) {
    const where = error.line ? `line ${error.line}` : 'no line';
    const excerpt = pineLineExcerpt(source, error.line);
    const item =
      `${index + 1}. ${where}${error.bar != null ? `, bar ${error.bar}` : ''}: ` +
      clip(error.message, 400) +
      (excerpt ? `\n${excerpt}` : '');
    if (used + item.length > FEEDBACK_LIMIT) {
      break;
    }
    items.push(item);
    used += item.length + 1;
  }
  if (list.length > items.length) {
    items.push(`(${list.length - items.length} more errors omitted)`);
  }

  return `${head}\nErrors:\n${items.join('\n')}\n${tail}`;
}

export interface ProposalAttempt<R> {
  response: R;
  /** Parsed proposal; pine.source is replaced by the checked (pre-repaired) source. */
  proposal: Proposal;
  pine?: PineCheck;
  /** 0 for the first answer, then the number of repair calls used. */
  attempt: number;
}

/**
 * Ask, check and repair. `ask` receives the full message list for every call; repair
 * calls append the previous answer and the compiler feedback. Proposals without Pine
 * finish immediately. Never more than `maxRepairs` (clamped to MAX_PINE_REPAIRS) repair
 * calls are made.
 */
export async function runPineProposalLoop<R>({
  messages,
  ask,
  check,
  onAttempt,
  onCheck,
  isAborted = () => false,
  maxRepairs = MAX_PINE_REPAIRS,
}: {
  messages: readonly ChatMessage[];
  ask: (
    messages: ChatMessage[],
    attempt: number,
  ) => Promise<{ response: R; proposal: Proposal }>;
  check: (source: string) => Promise<PineResult>;
  onAttempt?: (attempt: ProposalAttempt<R>) => void;
  /** Called before the Worker check starts. */
  onCheck?: (attempt: number) => void;
  isAborted?: () => boolean;
  maxRepairs?: number;
}): Promise<ProposalAttempt<R> | null> {
  const limit = Math.max(0, Math.min(MAX_PINE_REPAIRS, Math.floor(maxRepairs)));
  const conversation = [...messages];
  let last: ProposalAttempt<R> | null = null;
  for (let attempt = 0; attempt <= limit; attempt++) {
    const { response, proposal } = await ask([...conversation], attempt);
    if (isAborted()) {
      return null;
    }
    if (!proposal.pine) {
      last = { response, proposal, attempt };
      onAttempt?.(last);

      return last;
    }
    onCheck?.(attempt);
    const pine = await checkPineSource(proposal.pine.source, check);
    if (isAborted()) {
      return null;
    }
    const checked: Proposal = {
      ...proposal,
      pine: { ...proposal.pine, source: pine.source },
    };
    last = { response, proposal: checked, pine, attempt };
    onAttempt?.(last);
    if (pine.result.ok || attempt === limit) {
      return last;
    }
    conversation.push(
      { role: 'assistant', content: JSON.stringify(checked) },
      {
        role: 'user',
        content: pineRepairFeedback(
          pine.source,
          pine.result.errors ?? [],
          attempt + 1,
          limit,
        ),
      },
    );
    // Drop the oldest user/assistant pairs so repair calls never exceed Core's message
    // cap (a long Trading AI history already sends 19). The new question stays first-user.
    while (conversation.length > MAX_CHAT_MESSAGES) {
      conversation.splice(0, 2);
    }
  }

  return last;
}
