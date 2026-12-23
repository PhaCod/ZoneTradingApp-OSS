import { HelpCircle, Send } from 'lucide-react';
import { useState } from 'react';

import { Button, Chip, Input } from '../../../../shared/ui/index.ts';
import type { AgentQuestionEventData } from '../../../agent-console/chatApi.ts';

export interface ClarificationCardProps {
  question: AgentQuestionEventData;
  disabled?: boolean;
  onAnswer: (answer: string, toolCallId: string) => void;
}

export function ClarificationCard({
  question,
  disabled = false,
  onAnswer,
}: ClarificationCardProps) {
  const [customReply, setCustomReply] = useState('');
  const options = Array.isArray(question.options)
    ? question.options.filter(
        (item): item is string => typeof item === 'string' && item.trim().length > 0,
      )
    : [];
  const allowCustom = question.allowCustom !== false || options.length === 0;

  const submitCustom = () => {
    const trimmed = customReply.trim();
    if (!trimmed || disabled) {
      return;
    }
    setCustomReply('');
    onAnswer(trimmed, question.toolCallId);
  };

  return (
    <div
      data-testid="clarification-card"
      className="mr-2 rounded-lg border border-[var(--accent)]/50 bg-[var(--accent)]/5 p-3 text-xs"
    >
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-semibold text-[var(--accent)]">
          <HelpCircle
            size={14}
            aria-hidden="true"
          />
          <span>Clarification needed</span>
        </div>
        {question.field && <Chip color="accent">{question.field}</Chip>}
      </div>

      <p
        data-testid="clarification-question-text"
        className="text-xs font-medium leading-relaxed text-[var(--foreground)]"
      >
        {question.question}
      </p>

      {question.reason && (
        <p className="mt-1 text-[11px] text-[var(--muted)]">{question.reason}</p>
      )}

      {options.length > 0 && (
        <div
          data-testid="clarification-options"
          className="mt-2.5 flex flex-wrap gap-1.5"
        >
          {options.map((option) => (
            <Button
              key={option}
              type="button"
              variant="secondary"
              size="sm"
              data-testid="clarification-option-btn"
              isDisabled={disabled}
              onPress={() => onAnswer(option, question.toolCallId)}
              className="inline-flex h-7 cursor-pointer items-center rounded-full border border-[var(--accent)]/40 bg-[var(--background)] px-2.5 text-[11px] font-medium text-[var(--foreground)] transition hover:border-[var(--accent)] hover:bg-[var(--accent)]/15"
            >
              {option}
            </Button>
          ))}
        </div>
      )}

      {allowCustom && (
        <div className="mt-2.5 flex items-end gap-1.5">
          <div className="min-w-0 flex-1">
            <Input
              label="Custom clarification reply"
              labelHidden
              value={customReply}
              onChange={setCustomReply}
              placeholder="Or type a custom answer…"
              isDisabled={disabled}
              inputProps={{
                onKeyDown: (event) => {
                  if (
                    event.key === 'Enter' &&
                    !event.shiftKey &&
                    !event.nativeEvent.isComposing
                  ) {
                    event.preventDefault();
                    submitCustom();
                  }
                },
              }}
            />
          </div>
          <Button
            type="button"
            variant="primary"
            size="sm"
            data-testid="clarification-submit-btn"
            isDisabled={disabled || !customReply.trim()}
            onPress={submitCustom}
            className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1 rounded-md bg-[var(--accent)] px-2.5 text-[11px] font-medium text-white disabled:opacity-40"
          >
            <Send size={11} />
            <span>Submit</span>
          </Button>
        </div>
      )}
    </div>
  );
}
