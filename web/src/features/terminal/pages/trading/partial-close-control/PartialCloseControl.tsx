import { Scissors } from 'lucide-react';
import { useState } from 'react';
import {
  ControlButton,
  ControlInput,
} from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import { NotchedSlider, Tooltip } from '../../../../../shared/ui/index.ts';
import * as DropdownMenu from '../../../../../shared/ui/menu-parts/MenuParts.tsx';
import type { ReplayInstrument } from '../../../services/replayBroker.ts';
import { closeNotchLabel, partialCloseLots, partialCloseNotches } from './helpers.ts';
import './partial-close-control.css';
import { TerminalText } from '../../../i18n/TerminalText.tsx';
import { useTerminalText } from '../../../i18n/useTerminalText.ts';

export function PartialCloseControl({
  quantity,
  instrument,
  disabled,
  onClose,
  label = 'Partial close',
}: {
  quantity: number;
  instrument: Pick<ReplayInstrument, 'minLot' | 'lotStep'>;
  disabled?: boolean;
  onClose: (lots: number) => Promise<unknown>;
  label?: string;
}) {
  const text = useTerminalText();
  const [open, setOpen] = useState(false);
  const notches = partialCloseNotches(quantity, instrument);
  const half = partialCloseLots(quantity, 50, instrument);
  const [lots, setLots] = useState<number | null>(null);
  const [custom, setCustom] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const selected = lots ?? half ?? notches[0] ?? 0;
  const choose = (value: number) => {
    setLots(value);
    setCustom(String(value));
  };
  const submit = async (value: number | null) => {
    if (value == null || busy) {
      return;
    }
    setBusy(true);
    try {
      await onClose(value);
      setOpen(false);
      setError('');
      setLots(null);
      setCustom('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Close failed');
    } finally {
      setBusy(false);
    }
  };
  const typed = custom.trim() === '' ? selected : Number(custom);
  const valid =
    Number.isFinite(typed) &&
    typed >= instrument.minLot - 1e-9 &&
    typed <= quantity - instrument.minLot + 1e-9 &&
    Math.abs(typed / instrument.lotStep - Math.round(typed / instrument.lotStep)) < 1e-6;
  const percent = quantity > 0 ? Math.round((typed / quantity) * 100) : 0;

  return (
    <DropdownMenu.Root
      modal={false}
      open={open}
      onOpenChange={setOpen}
    >
      <Tooltip
        content="Partial close"
        placement="top"
        delay={180}
        closeDelay={0}
        offset={6}
        wrapTrigger
        triggerClassName="partial-close-tooltip-trigger"
      >
        <DropdownMenu.Trigger
          type="button"
          aria-label={label}
          disabled={disabled || busy}
          className="partial-close-trigger"
        >
          <Scissors
            size={13}
            strokeWidth={1.7}
            aria-hidden="true"
          />
        </DropdownMenu.Trigger>
      </Tooltip>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={5}
          onCloseAutoFocus={(e) => e.preventDefault()}
          className="partial-close-menu"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <div className="partial-close-header">
            <p>
              <TerminalText label={'Partial close'} />
            </p>
            <span>
              {quantity} <TerminalText label={'lots'} />
            </span>
          </div>
          <div className="partial-close-body">
            {notches.length > 1 ? (
              <NotchedSlider
                label={text('Close volume')}
                className="partial-close-slider"
                notches={notches}
                value={valid ? typed : selected}
                step={instrument.lotStep}
                format={(value) => `${Math.round((value / quantity) * 100)}%`}
                output={`${valid ? typed : selected} ${text('lots')} · ${percent}%`}
                markLabel={(value, index, count) =>
                  closeNotchLabel(value, index, count, quantity, text('Max'))
                }
                isDisabled={disabled || busy}
                onChange={choose}
              />
            ) : (
              <p className="partial-close-section-label">
                <TerminalText label={'This position cannot be split.'} />
              </p>
            )}
            <div className="partial-close-custom-row">
              <ControlInput
                aria-label="Partial close lots"
                type="number"
                min={instrument.minLot}
                max={quantity - instrument.minLot}
                step={instrument.lotStep}
                value={custom === '' ? String(selected) : custom}
                onChange={(e) => setCustom(e.target.value)}
                placeholder="Lots"
                className="partial-close-input"
              />
              <ControlButton
                type="button"
                aria-label={`Close ${valid ? typed : selected} lots`}
                disabled={disabled || busy || !valid || notches.length === 0}
                onClick={() => void submit(typed)}
                className="partial-close-submit"
              >
                {busy ? (
                  <TerminalText label={'Closing…'} />
                ) : (
                  `${text('Close')} ${valid ? typed : selected}`
                )}
              </ControlButton>
            </div>
            {error && (
              <p
                role="alert"
                className="partial-close-error"
              >
                <TerminalText label={error} />
              </p>
            )}
          </div>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
