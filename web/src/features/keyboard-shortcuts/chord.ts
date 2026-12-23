/**
 * Layout-independent key chords. `code` is `KeyboardEvent.code` (physical key),
 * so Alt+letter works on macOS and bindings survive keyboard layout changes.
 * `mod` is Ctrl on Windows/Linux and ⌘ (Meta) on macOS.
 */
export interface KeyChord {
  code: string;
  mod?: boolean;
  shift?: boolean;
  alt?: boolean;
}

const MODIFIER_CODES = new Set([
  'Shift',
  'Control',
  'Alt',
  'Meta',
  'ShiftLeft',
  'ShiftRight',
  'ControlLeft',
  'ControlRight',
  'AltLeft',
  'AltRight',
  'MetaLeft',
  'MetaRight',
  'OSLeft',
  'OSRight',
  'CapsLock',
  'Fn',
]);

const CODE_PATTERN = /^[A-Za-z0-9]{1,24}$/;

export function isMacPlatform(): boolean {
  if (typeof navigator === 'undefined') {
    return false;
  }
  const platform =
    (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData
      ?.platform ??
    navigator.platform ??
    '';

  return /mac|iphone|ipad|ipod/i.test(platform);
}

/** Physical key of an event; synthetic events without `code` derive it from `key`. */
export function eventCode(event: Pick<KeyboardEvent, 'code' | 'key'>): string {
  if (event.code) {
    return event.code;
  }
  const key = event.key ?? '';
  if (/^[a-z]$/i.test(key)) {
    return `Key${key.toUpperCase()}`;
  }
  if (/^[0-9]$/.test(key)) {
    return `Digit${key}`;
  }

  return key;
}

export function isModifierCode(code: string): boolean {
  return MODIFIER_CODES.has(code);
}

export function isValidChord(value: unknown): value is KeyChord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const chord = value as Record<string, unknown>;

  return (
    typeof chord.code === 'string' &&
    CODE_PATTERN.test(chord.code) &&
    !isModifierCode(chord.code) &&
    ['mod', 'shift', 'alt'].every(
      (flag) => chord[flag] === undefined || typeof chord[flag] === 'boolean',
    )
  );
}

/** Canonical chord without false flags, suitable for persistence. */
export function normalizeChord(chord: KeyChord): KeyChord {
  return {
    code: chord.code,
    ...(chord.mod ? { mod: true } : {}),
    ...(chord.shift ? { shift: true } : {}),
    ...(chord.alt ? { alt: true } : {}),
  };
}

export function chordKey(chord: KeyChord): string {
  return `${chord.mod ? 'mod+' : ''}${chord.shift ? 'shift+' : ''}${chord.alt ? 'alt+' : ''}${chord.code}`;
}

export function sameChord(left: KeyChord, right: KeyChord): boolean {
  return chordKey(left) === chordKey(right);
}

/**
 * The chord an event represents, or null for bare modifier presses and for the
 * platform's non-`mod` control key (Ctrl on macOS, Meta/Windows elsewhere).
 */
export function chordFromEvent(
  event: Pick<
    KeyboardEvent,
    'code' | 'key' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'
  >,
  mac = isMacPlatform(),
): KeyChord | null {
  const code = eventCode(event);
  if (!code || isModifierCode(code) || !CODE_PATTERN.test(code)) {
    return null;
  }
  if (mac ? event.ctrlKey : event.metaKey) {
    return null;
  }

  return normalizeChord({
    code,
    mod: mac ? event.metaKey : event.ctrlKey,
    shift: event.shiftKey,
    alt: event.altKey,
  });
}

export function chordMatches(
  event: Pick<
    KeyboardEvent,
    'code' | 'key' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'
  >,
  chord: KeyChord,
  mac = isMacPlatform(),
): boolean {
  const pressed = chordFromEvent(event, mac);

  return pressed !== null && sameChord(pressed, chord);
}

const CODE_LABELS: Record<string, string> = {
  ArrowLeft: '←',
  ArrowRight: '→',
  ArrowUp: '↑',
  ArrowDown: '↓',
  Escape: 'Esc',
  Enter: '↵',
  Space: 'Space',
  Backspace: 'Backspace',
  Delete: 'Del',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backquote: '`',
  PageUp: 'PgUp',
  PageDown: 'PgDn',
};

export function codeLabel(code: string): string {
  if (/^Key[A-Z]$/.test(code)) {
    return code.slice(3);
  }
  if (/^Digit[0-9]$/.test(code)) {
    return code.slice(5);
  }
  if (/^Numpad[0-9]$/.test(code)) {
    return `Num ${code.slice(6)}`;
  }

  return CODE_LABELS[code] ?? code;
}

/** Human label: "Ctrl+Shift+K" on Windows/Linux, "⌘⇧K" on macOS. */
export function formatChord(chord: KeyChord, mac = isMacPlatform()): string {
  const key = codeLabel(chord.code);
  if (mac) {
    return `${chord.mod ? '⌘' : ''}${chord.alt ? '⌥' : ''}${chord.shift ? '⇧' : ''}${key}`;
  }

  return [chord.mod && 'Ctrl', chord.alt && 'Alt', chord.shift && 'Shift', key]
    .filter(Boolean)
    .join('+');
}

const ARIA_KEYS: Record<string, string> = {
  Escape: 'Escape',
  Enter: 'Enter',
  Space: 'Space',
};

/** WAI-ARIA `aria-keyshortcuts` value, e.g. "Control+K" or "Meta+K". */
export function toAriaKeyShortcuts(chord: KeyChord, mac = isMacPlatform()): string {
  const key = /^(Key|Digit)/.test(chord.code)
    ? codeLabel(chord.code)
    : (ARIA_KEYS[chord.code] ?? chord.code);

  return [
    chord.mod && (mac ? 'Meta' : 'Control'),
    chord.alt && 'Alt',
    chord.shift && 'Shift',
    key,
  ]
    .filter(Boolean)
    .join('+');
}

const EDITABLE_SELECTOR =
  'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="combobox"], [role="searchbox"]';

/** One guard for every app shortcut: never steal keys from text entry. */
export function isEditableTarget(target: EventTarget | null): boolean {
  if (typeof Element === 'undefined' || !(target instanceof Element)) {
    return false;
  }
  if (target instanceof HTMLElement && target.isContentEditable) {
    return true;
  }

  return target.closest(EDITABLE_SELECTOR) !== null;
}

/** True while a modal dialog, menu or listbox owns the keyboard. */
export function isKeyboardOverlayOpen(root: ParentNode = document): boolean {
  return (
    root.querySelector(
      '[role="dialog"][aria-modal="true"], [role="menu"], [role="listbox"]',
    ) !== null
  );
}
