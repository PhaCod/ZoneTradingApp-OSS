import { BookOpen, Pencil, Plus, Star, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import { SkeletonBlock, Tooltip } from '../../../../../shared/ui/index.ts';
import './trade-journal-panel.css';
import {
  ControlButton,
  ControlInput,
  ControlSelect,
  ControlTextArea,
} from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { cn, formatCurrency, formatDate, formatNumber } from '../../../lib/utils.ts';
import * as Dialog from '../../../../../shared/ui/dialog-parts/DialogParts.tsx';
import { useI18n } from '../../../../../shared/i18n/useI18n.ts';
import { useTerminalText } from '../../../i18n/useTerminalText.ts';
import { TerminalText } from '../../../i18n/TerminalText.tsx';

const EMOTIONS = [
  'Calm',
  'Confident',
  'Anxious',
  'Greedy',
  'Fearful',
  'FOMO',
  'Revenge',
  'Bored',
] as const;

interface JournalEntry {
  id: string;
  accountId: string;
  positionId?: string | null;
  symbolName?: string | null;
  side?: string | null;
  entryPrice?: number | null;
  exitPrice?: number | null;
  pnl?: number | null;
  emotion?: string | null;
  rating?: number | null;
  tags: string[];
  notes: string;
  createdAt: string;
}

interface TradeJournalPanelProps {
  entries: JournalEntry[];
  isLoading: boolean;
  accountId: string | null;
  onCreateEntry: (
    data: Partial<JournalEntry> & { notes: string; tags: string[] },
  ) => void;
  onUpdateEntry: (
    id: string,
    data: Partial<JournalEntry> & { notes: string; tags: string[] },
  ) => void;
  onDeleteEntry: (id: string) => void;
}

export function TradeJournalPanel({
  entries,
  isLoading,
  accountId,
  onCreateEntry,
  onUpdateEntry,
  onDeleteEntry,
}: TradeJournalPanelProps) {
  const { t } = useI18n();
  const text = useTerminalText();
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [symbolName, setSymbolName] = useState('');
  const [side, setSide] = useState<'BUY' | 'SELL'>('BUY');
  const [entryPrice, setEntryPrice] = useState('');
  const [exitPrice, setExitPrice] = useState('');
  const [pnl, setPnl] = useState('');
  const [emotion, setEmotion] = useState('');
  const [rating, setRating] = useState(0);
  const [tags, setTags] = useState('');
  const [notes, setNotes] = useState('');

  const resetForm = () => {
    setSymbolName('');
    setSide('BUY');
    setEntryPrice('');
    setExitPrice('');
    setPnl('');
    setEmotion('');
    setRating(0);
    setTags('');
    setNotes('');
    setEditingId(null);
    setShowForm(false);
  };

  const startEdit = (entry: JournalEntry) => {
    setEditingId(entry.id);
    setSymbolName(entry.symbolName || '');
    setSide((entry.side as 'BUY' | 'SELL') || 'BUY');
    setEntryPrice(entry.entryPrice != null ? String(entry.entryPrice) : '');
    setExitPrice(entry.exitPrice != null ? String(entry.exitPrice) : '');
    setPnl(entry.pnl != null ? String(entry.pnl) : '');
    setEmotion(entry.emotion || '');
    setRating(entry.rating || 0);
    setTags(entry.tags.join(', '));
    setNotes(entry.notes);
    setShowForm(true);
  };

  const handleSubmit = () => {
    if (!accountId) {
      return;
    }
    const data: Partial<JournalEntry> & { notes: string; tags: string[] } = {
      notes,
      emotion: emotion || undefined,
      rating: rating || undefined,
      tags: tags
        ? tags
            .split(',')
            .map((t) => t.trim())
            .filter(Boolean)
        : [],
    };

    if (editingId) {
      onUpdateEntry(editingId, data);
    } else {
      data.accountId = accountId;
      data.symbolName = symbolName || undefined;
      data.side = side;
      data.entryPrice = entryPrice ? parseFloat(entryPrice) : undefined;
      data.exitPrice = exitPrice ? parseFloat(exitPrice) : undefined;
      data.pnl = pnl ? parseFloat(pnl) : undefined;
      onCreateEntry(data);
    }
    resetForm();
  };

  return (
    <div className="terminal-journal">
      <header className="journal-toolbar">
        <div className="journal-toolbar__title">
          <BookOpen
            size={14}
            strokeWidth={1.7}
            aria-hidden="true"
          />
          <h3>{t('tradeJournal')}</h3>
          {!isLoading && <span className="journal-count">{entries.length}</span>}
        </div>
        <ControlButton
          type="button"
          aria-label={t('newJournalEntry')}
          className="journal-new"
          onClick={() => {
            resetForm();
            setShowForm(true);
          }}
        >
          <Plus
            size={13}
            strokeWidth={1.7}
            aria-hidden="true"
          />
          {t('newEntry')}
        </ControlButton>
      </header>

      {isLoading ? (
        <div
          className="journal-loading"
          aria-label={t('loadingJournal')}
        >
          <SkeletonBlock className="h-8 w-full" />
          <SkeletonBlock className="h-12 w-full" />
        </div>
      ) : entries.length === 0 ? (
        <div className="journal-empty">
          <BookOpen
            size={20}
            strokeWidth={1.5}
            aria-hidden="true"
          />
          <span>{t('noJournalEntriesYet')}</span>
        </div>
      ) : (
        <div className="journal-list">
          {entries.map((entry) => (
            <article
              key={entry.id}
              className="journal-entry"
            >
              <div className="journal-entry__header">
                <div className="journal-entry__identity">
                  {entry.symbolName && <strong>{entry.symbolName}</strong>}
                  {entry.side && (
                    <span className={entry.side === 'BUY' ? 'text-buy' : 'text-sell'}>
                      {entry.side}
                    </span>
                  )}
                  {entry.pnl != null && (
                    <span
                      className={cn(
                        'journal-entry__pnl',
                        entry.pnl >= 0 ? 'text-buy' : 'text-sell',
                      )}
                    >
                      {entry.pnl >= 0 ? '+' : ''}
                      {formatCurrency(entry.pnl)}
                    </span>
                  )}
                  {entry.emotion && (
                    <span className="journal-entry__emotion">{entry.emotion}</span>
                  )}
                  {entry.rating != null && entry.rating > 0 && (
                    <span
                      className="journal-entry__rating"
                      aria-label={`Rating ${entry.rating} out of 5`}
                    >
                      {[1, 2, 3, 4, 5].map((r) => (
                        <Star
                          key={r}
                          size={11}
                          strokeWidth={1.5}
                          fill={r <= (entry.rating ?? 0) ? 'currentColor' : 'none'}
                          aria-hidden="true"
                        />
                      ))}
                    </span>
                  )}
                </div>
                <div className="journal-entry__actions">
                  <Tooltip
                    content={t('editEntry')}
                    placement="top"
                    delay={180}
                    closeDelay={0}
                    offset={6}
                    wrapTrigger
                    triggerClassName="journal-tooltip-trigger"
                  >
                    <ControlButton
                      type="button"
                      aria-label={t('editJournalEntry')}
                      className="journal-icon-button"
                      onClick={() => startEdit(entry)}
                    >
                      <Pencil
                        size={13}
                        strokeWidth={1.7}
                        aria-hidden="true"
                      />
                    </ControlButton>
                  </Tooltip>
                  <Tooltip
                    content={t('deleteEntry')}
                    placement="top"
                    delay={180}
                    closeDelay={0}
                    offset={6}
                    wrapTrigger
                    triggerClassName="journal-tooltip-trigger"
                  >
                    <ControlButton
                      type="button"
                      aria-label={t('deleteJournalEntry')}
                      className="journal-icon-button journal-icon-button--danger"
                      onClick={() => onDeleteEntry(entry.id)}
                    >
                      <Trash2
                        size={13}
                        strokeWidth={1.7}
                        aria-hidden="true"
                      />
                    </ControlButton>
                  </Tooltip>
                </div>
              </div>
              {entry.notes && <p className="journal-entry__notes">{entry.notes}</p>}
              <div className="journal-entry__meta">
                {entry.entryPrice != null && (
                  <span>
                    <TerminalText label={'Entry'} />{' '}
                    <b>{formatNumber(entry.entryPrice, 5)}</b>
                  </span>
                )}
                {entry.exitPrice != null && (
                  <span>
                    <TerminalText label={'Exit'} />{' '}
                    <b>{formatNumber(entry.exitPrice, 5)}</b>
                  </span>
                )}
                {entry.tags.map((tag, index) => (
                  <span
                    key={`${tag}-${index}`}
                    className="journal-tag"
                  >
                    #{tag}
                  </span>
                ))}
                <span className="journal-entry__time">{formatDate(entry.createdAt)}</span>
              </div>
            </article>
          ))}
        </div>
      )}

      <Dialog.Root
        open={showForm}
        onOpenChange={(open) => {
          if (!open) {
            resetForm();
          }
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[100] bg-black/40" />
          <Dialog.Content className="journal-edit-dialog">
            <header className="journal-dialog__header">
              <Dialog.Title className="journal-dialog__title">
                {editingId ? t('editJournalEntry') : t('newJournalEntry')}
              </Dialog.Title>
              <Dialog.Description className="sr-only">
                {text('Record trade details, emotions, rating, tags and notes.')}
              </Dialog.Description>
              <Tooltip
                content={text('Close')}
                placement="bottom"
                delay={180}
                closeDelay={0}
                offset={6}
                wrapTrigger
                triggerClassName="journal-tooltip-trigger"
              >
                <Dialog.Close asChild>
                  <ControlButton
                    type="button"
                    aria-label={text('Close journal editor')}
                    className="journal-icon-button"
                  >
                    <X
                      size={14}
                      strokeWidth={1.7}
                      aria-hidden="true"
                    />
                  </ControlButton>
                </Dialog.Close>
              </Tooltip>
            </header>
            <div
              role="form"
              aria-label={text('Journal entry')}
              className="journal-form"
            >
              {!editingId && (
                <>
                  <div className="journal-fields journal-fields--identity">
                    <label className="journal-field">
                      <span>{text('Symbol')}</span>
                      <ControlInput
                        aria-label={text('Journal symbol')}
                        value={symbolName}
                        onChange={(e) => setSymbolName(e.target.value)}
                        className="journal-input"
                        placeholder={text('e.g. EURUSD')}
                      />
                    </label>
                    <label className="journal-field">
                      <span>{text('Side')}</span>
                      <ControlSelect
                        aria-label={text('Journal side')}
                        value={side}
                        onChange={(e) => setSide(e.target.value as 'BUY' | 'SELL')}
                        className="journal-input"
                      >
                        <option value="BUY">BUY</option>
                        <option value="SELL">SELL</option>
                      </ControlSelect>
                    </label>
                  </div>
                  <div className="journal-fields journal-fields--prices">
                    <label className="journal-field">
                      <span>{text('Entry')}</span>
                      <ControlInput
                        aria-label={text('Journal entry price')}
                        type="number"
                        value={entryPrice}
                        onChange={(e) => setEntryPrice(e.target.value)}
                        className="journal-input"
                        step="0.00001"
                      />
                    </label>
                    <label className="journal-field">
                      <span>{text('Exit')}</span>
                      <ControlInput
                        aria-label={text('Journal exit price')}
                        type="number"
                        value={exitPrice}
                        onChange={(e) => setExitPrice(e.target.value)}
                        className="journal-input"
                        step="0.00001"
                      />
                    </label>
                    <label className="journal-field">
                      <span>P&L</span>
                      <ControlInput
                        aria-label={text('Journal profit and loss')}
                        type="number"
                        value={pnl}
                        onChange={(e) => setPnl(e.target.value)}
                        className="journal-input"
                      />
                    </label>
                  </div>
                  <div className="journal-form__separator" />
                </>
              )}
              <div
                className="journal-field"
                role="group"
                aria-label={text('Emotion')}
              >
                <span>{text('Emotion')}</span>
                <div className="journal-emotions">
                  {EMOTIONS.map((em) => (
                    <ControlButton
                      type="button"
                      key={em}
                      aria-pressed={emotion === em}
                      className="journal-emotion"
                      onClick={() => setEmotion(emotion === em ? '' : em)}
                    >
                      {em}
                    </ControlButton>
                  ))}
                </div>
              </div>
              <div
                className="journal-rating-field"
                role="group"
                aria-label={text('Rating')}
              >
                <span>{text('Rating')}</span>
                <div className="journal-stars">
                  {[1, 2, 3, 4, 5].map((r) => (
                    <ControlButton
                      type="button"
                      key={r}
                      aria-label={`${text('Journal rating')} ${r}`}
                      aria-pressed={rating === r}
                      data-filled={r <= rating}
                      className="journal-star"
                      onClick={() => setRating(rating === r ? 0 : r)}
                    >
                      <Star
                        size={16}
                        strokeWidth={1.6}
                        fill={r <= rating ? 'currentColor' : 'none'}
                        aria-hidden="true"
                      />
                    </ControlButton>
                  ))}
                </div>
                <span>{rating}/5</span>
              </div>
              <label className="journal-field">
                <span>
                  {text('Tags')} <small>{text('(comma-separated)')}</small>
                </span>
                <ControlInput
                  aria-label={text('Journal tags')}
                  value={tags}
                  onChange={(e) => setTags(e.target.value)}
                  className="journal-input"
                  placeholder={text('e.g. breakout, trend')}
                />
              </label>
              <label className="journal-field">
                <span>{text('Notes')}</span>
                <ControlTextArea
                  aria-label={text('Journal notes')}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  className="journal-input journal-notes"
                  placeholder={text('What happened? What did you learn?')}
                />
              </label>
              {!accountId && (
                <p
                  className="journal-account-note"
                  role="status"
                >
                  {text('Select an account to save an entry.')}
                </p>
              )}
            </div>
            <footer className="journal-dialog__footer">
              <ControlButton
                type="button"
                className="journal-footer-button"
                onClick={resetForm}
              >
                {text('Cancel')}
              </ControlButton>
              <ControlButton
                type="button"
                className="journal-footer-button journal-footer-button--primary"
                disabled={!accountId}
                onClick={handleSubmit}
              >
                {editingId ? text('Update') : text('Save entry')}
              </ControlButton>
            </footer>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}
