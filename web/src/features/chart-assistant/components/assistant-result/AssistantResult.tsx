import { useState } from 'react';
import { Check, Code2, Copy, PencilRuler, RefreshCw, Sparkles } from 'lucide-react';
import { Button, Link, Tooltip } from '../../../../shared/ui/index.ts';
import { AssistantMessage } from '../assistant-message/AssistantMessage.tsx';
import { useI18n } from '../../../../shared/i18n/useI18n.ts';
import type { AssistantTurn } from '../../model/types.ts';
import './assistant-result.css';

export function AssistantResult({
  turn,
  busy,
  hasEditor,
  canApplyDrawings,
  canApplyPine,
  onUseCode,
  onApplyCode,
  onApplyDrawings,
  onRepair,
  onRegenerate,
}: {
  turn: AssistantTurn;
  busy: boolean;
  hasEditor: boolean;
  canApplyDrawings: boolean;
  canApplyPine: boolean;
  onUseCode: () => void;
  onApplyCode: () => void;
  onApplyDrawings: () => void;
  onRepair: () => void;
  onRegenerate?: () => void;
}) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const result = turn.proposal;

  return (
    <article className="assistant-result">
      <div className="assistant-result__prompt">{turn.prompt}</div>
      {(turn.proposal || turn.error || turn.streamingText) && (
        <div className="assistant-result__author">
          <span>
            <Sparkles size={12} />
          </span>
          <strong>{t('assistantTitle')}</strong>
          {turn.modelLabel && <small>{turn.modelLabel}</small>}
        </div>
      )}
      {turn.error && (
        <p
          role="alert"
          className="assistant-result__error"
        >
          {turn.error}
        </p>
      )}
      {!result && turn.streamingText && <AssistantMessage text={turn.streamingText} />}
      {result && (
        <>
          <AssistantMessage text={result.message} />
          {/* Shown even when Core removed every proposed drawing. */}
          {!!turn.screenedDrawings && (
            <p className="assistant-result__note">{t('assistantDrawingsScreened')}</p>
          )}
          {!!result.drawings.length && (
            <section className="assistant-result__proposal">
              <header>
                <PencilRuler size={13} />
                {t('assistantDrawingProposal')}
                <span>{result.drawings.length}</span>
              </header>
              <ul>
                {result.drawings.map((drawing, index) => (
                  <li key={index}>
                    <span>{drawing.operation}</span>
                    {drawing.text || drawing.type || drawing.id}
                    {drawing.factId && <small>{drawing.factId}</small>}
                    {drawing.price !== undefined && <code>{drawing.price}</code>}
                  </li>
                ))}
              </ul>
              <Button
                variant="secondary"
                onPress={onApplyDrawings}
                isDisabled={busy || !canApplyDrawings || turn.drawingApplied}
              >
                {turn.drawingApplied ? <Check size={13} /> : <PencilRuler size={13} />}
                {t(turn.drawingApplied ? 'assistantApplied' : 'assistantApplyDrawings')}
              </Button>
            </section>
          )}
          {result.pine && (
            <section className="assistant-result__proposal">
              <header>
                <Code2 size={13} />
                {result.pine.title || 'Pine Script'}
                <span
                  className={turn.compile?.ok ? 'assistant-result__ok' : ''}
                  data-pine-check={
                    !turn.compile ? 'pending' : turn.compile.ok ? 'passed' : 'failed'
                  }
                >
                  {t(
                    !turn.compile
                      ? 'assistantPineChecking'
                      : turn.compile.ok
                        ? 'pineCompiled'
                        : 'assistantCompileFailed',
                  )}
                </span>
              </header>
              {turn.compile && (
                <ul className="assistant-result__checks">
                  <li>
                    {t(
                      turn.pineValidated
                        ? 'assistantPineValidated'
                        : 'assistantPineCompileOnly',
                    )}
                  </li>
                  {turn.pineEmptyOutput && <li>{t('assistantPineEmptyOutput')}</li>}
                  {!!turn.pineFixes?.length && (
                    <li>
                      {t('assistantPineAutoFixed')}{' '}
                      <code>{turn.pineFixes.join(', ')}</code>
                    </li>
                  )}
                  {!!turn.pineRepairs && (
                    <li>
                      {t(
                        turn.compile.ok
                          ? 'assistantPineRepaired'
                          : 'assistantPineRepairsExhausted',
                      ).replace('{count}', String(turn.pineRepairs))}
                    </li>
                  )}
                  {!turn.compile.ok && <li>{t('assistantPineNotApplicable')}</li>}
                </ul>
              )}
              <details>
                <summary>{t('assistantViewCode')}</summary>
                <pre>{result.pine.source}</pre>
              </details>
              {turn.compile?.errors?.map((error, index) => (
                <p
                  className="assistant-result__error"
                  key={index}
                >
                  {error.line ? `${t('pineLine')} ${error.line}: ` : ''}
                  {error.message}
                </p>
              ))}
              <div className="assistant-result__actions">
                {hasEditor && (
                  <Button
                    variant="secondary"
                    onPress={onUseCode}
                    isDisabled={busy}
                  >
                    {t('assistantUseCode')}
                  </Button>
                )}
                <Button
                  onPress={onApplyCode}
                  isDisabled={
                    busy || !canApplyPine || !turn.compile?.ok || turn.pineApplied
                  }
                >
                  {t(turn.pineApplied ? 'assistantApplied' : 'pineApply')}
                </Button>
                {!turn.compile?.ok && (
                  <Button
                    variant="ghost"
                    onPress={onRepair}
                    isDisabled={busy}
                  >
                    {t('assistantRepair')}
                  </Button>
                )}
              </div>
            </section>
          )}
        </>
      )}
      {result && !!turn.sources?.length && (
        <details className="assistant-result__sources">
          <summary>
            {t('assistantSources')} · {turn.sources.length}
          </summary>
          {turn.sources.map((item, index) => (
            <Link
              key={item.id}
              href={item.url}
              target="_blank"
              rel="noopener noreferrer"
            >
              [{index + 1}] {item.title} <small>{item.school}</small>
            </Link>
          ))}
        </details>
      )}
      {(result || turn.error) && (
        <div className="assistant-result__reply-actions">
          {result && (
            <Tooltip content={t(copied ? 'assistantCopied' : 'assistantCopy')}>
              <Button
                variant="ghost"
                isIconOnly
                aria-label={t('assistantCopy')}
                onPress={() => {
                  void navigator.clipboard
                    ?.writeText(result.message)
                    .then(() => setCopied(true))
                    .catch(() => setCopied(false));
                }}
              >
                {copied ? <Check size={12} /> : <Copy size={12} />}
              </Button>
            </Tooltip>
          )}
          {onRegenerate && (
            <Tooltip content={t('assistantRegenerate')}>
              <Button
                variant="ghost"
                isIconOnly
                aria-label={t('assistantRegenerate')}
                isDisabled={busy}
                onPress={onRegenerate}
              >
                <RefreshCw size={12} />
              </Button>
            </Tooltip>
          )}
        </div>
      )}
    </article>
  );
}
