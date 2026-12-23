import { useEffect, useState } from 'react';

import { useI18n } from '../../../../../../../shared/i18n/useI18n.ts';
import { Button } from '../../../../../../../shared/ui/index.ts';
import {
  chordFromEvent,
  formatChord,
  isMacPlatform,
  type KeyChord,
} from '../../../../../../keyboard-shortcuts/index.ts';

import './chord-recorder.css';

function liveModifiers(event: KeyboardEvent, mac: boolean): string {
  return formatChord(
    {
      code: '',
      mod: mac ? event.metaKey : event.ctrlKey,
      alt: event.altKey,
      shift: event.shiftKey,
    },
    mac,
  ).replace(/\+$/, '');
}

/**
 * Captures the next key chord. While recording, a window capture listener
 * swallows every key so chart, drawing and dialog shortcuts never fire:
 * Escape cancels, Backspace/Delete unbinds, bare modifiers only preview.
 */
export function ChordRecorder({
  actionLabel,
  value,
  recording,
  onStart,
  onRecord,
  onCancel,
}: {
  actionLabel: string;
  /** Current chord label; empty when unbound. */
  value: string;
  recording: boolean;
  onStart: () => void;
  /** `null` = remove the binding. */
  onRecord: (chord: KeyChord | null) => void;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  const [preview, setPreview] = useState('');

  useEffect(() => {
    if (!recording) {
      return;
    }
    const mac = isMacPlatform();
    const onKeyDown = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.repeat) {
        return;
      }
      const plain = !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
      if (plain && event.key === 'Escape') {
        setPreview('');
        onCancel();

        return;
      }
      if (plain && (event.key === 'Backspace' || event.key === 'Delete')) {
        setPreview('');
        onRecord(null);

        return;
      }
      const chord = chordFromEvent(event, mac);
      if (!chord) {
        setPreview(liveModifiers(event, mac));

        return;
      }
      setPreview('');
      onRecord(chord);
    };
    const onKeyUp = (event: KeyboardEvent) => {
      event.stopImmediatePropagation();
      setPreview(liveModifiers(event, mac));
    };
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);

    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
    };
  }, [onCancel, onRecord, recording]);

  return (
    <Button
      size="sm"
      variant="tertiary"
      className="chord-recorder"
      data-recording={recording}
      data-empty={!value}
      aria-label={`${t('shortcutRecord')}: ${actionLabel}`}
      onPress={() => (recording ? onCancel() : onStart())}
      onBlur={() => {
        if (recording) {
          setPreview('');
          onCancel();
        }
      }}
    >
      <kbd>
        {recording ? preview || t('shortcutPressKeys') : value || t('shortcutUnbound')}
      </kbd>
    </Button>
  );
}
