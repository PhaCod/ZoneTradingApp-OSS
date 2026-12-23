import { useState } from 'react';
import { Check, ChevronDown, Search } from 'lucide-react';
import { Button, Input, Popover, ScrollArea } from '../../../../shared/ui/index.ts';
import { ControlButton } from '../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { useI18n } from '../../../../shared/i18n/useI18n.ts';
import { modelName, type AssistantModel } from '../../model/models.ts';
import './model-picker.css';

export function ModelPicker({
  models,
  value,
  onChange,
  verifiedIds = [],
}: {
  models: AssistantModel[];
  value: string;
  onChange: (id: string) => void;
  verifiedIds?: string[];
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [verifiedOnly, setVerifiedOnly] = useState(false);
  const selected = models.find((model) => model.id === value);
  const query = search.trim().toLocaleLowerCase();
  const filtered = models.filter(
    (model) =>
      `${model.name} ${model.id}`.toLocaleLowerCase().includes(query) &&
      (!verifiedOnly || verifiedIds.includes(model.id)),
  );

  return (
    <div className="assistant-model-picker">
      <span>{t('assistantAvailableModels')}</span>
      <Popover
        label={t('assistantAvailableModels')}
        headingHidden
        placement="bottom start"
        isOpen={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) {
            setSearch('');
          }
        }}
        className="assistant-model-picker__popover"
        triggerClassName="assistant-model-picker__trigger"
        triggerContent={
          <>
            <span>{selected?.name || modelName(value) || t('assistantChooseModel')}</span>
            <ChevronDown size={13} />
          </>
        }
      >
        <div className="assistant-model-picker__search">
          <Search size={13} />
          <Input
            label={t('assistantSearchModels')}
            labelHidden
            value={search}
            onChange={setSearch}
            placeholder={t('assistantSearchModels')}
            inputProps={{
              autoFocus: true,
              onKeyDown: (event) => {
                if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') {
                  return;
                }
                const options = event.currentTarget
                  .closest('.assistant-model-picker__popover')
                  ?.querySelectorAll<HTMLButtonElement>('[role="option"]');
                const target =
                  event.key === 'ArrowDown'
                    ? options?.[0]
                    : options?.[options.length - 1];
                if (target) {
                  event.preventDefault();
                  target.focus();
                }
              },
            }}
          />
        </div>
        <Button
          variant="ghost"
          className="assistant-model-picker__filter"
          aria-pressed={verifiedOnly}
          onPress={() => setVerifiedOnly(!verifiedOnly)}
        >
          <Check size={12} />
          {t('assistantVerifiedOnly')}
          <small>{verifiedIds.length}</small>
        </Button>
        <ScrollArea
          label={t('assistantAvailableModels')}
          className="assistant-model-picker__scroll"
          style={{
            height: `min(${Math.min(280, Math.max(80, filtered.length * 52 + 10))}px, 42dvh)`,
          }}
        >
          <div
            role="listbox"
            aria-label={t('assistantAvailableModels')}
            onKeyDown={(event) => {
              if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
                return;
              }
              const options = Array.from(
                event.currentTarget.querySelectorAll<HTMLButtonElement>(
                  '[role="option"]',
                ),
              );
              const index = options.indexOf(document.activeElement as HTMLButtonElement);
              const next =
                event.key === 'Home'
                  ? 0
                  : event.key === 'End'
                    ? options.length - 1
                    : (index + (event.key === 'ArrowUp' ? -1 : 1) + options.length) %
                      options.length;
              event.preventDefault();
              options[next]?.focus();
            }}
          >
            {filtered.map((model) => (
              <ControlButton
                key={model.id}
                role="option"
                aria-selected={model.id === value}
                className="zt-button assistant-model-picker__option"
                onClick={() => {
                  onChange(model.id);
                  setOpen(false);
                  setSearch('');
                }}
              >
                <span>
                  <strong>{model.name}</strong>
                  <small>
                    {model.id}
                    {verifiedIds.includes(model.id) && (
                      <em> · {t('assistantModelVerified')}</em>
                    )}
                  </small>
                </span>
                {model.id === value && <Check size={13} />}
              </ControlButton>
            ))}
            {!filtered.length && (
              <p className="assistant-model-picker__empty">
                {t(verifiedOnly ? 'assistantNoVerifiedModels' : 'assistantNoModels')}
              </p>
            )}
          </div>
        </ScrollArea>
        <p className="assistant-model-picker__count">
          {filtered.length} / {models.length}
        </p>
      </Popover>
    </div>
  );
}
