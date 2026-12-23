import { useTerminalText } from './useTerminalText.ts';

export function TerminalText({ label }: { label: string }) {
  const text = useTerminalText();

  return text(label);
}
