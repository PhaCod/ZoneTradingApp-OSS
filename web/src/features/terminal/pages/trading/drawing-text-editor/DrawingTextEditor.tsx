import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';

import { TextArea } from '../../../../../shared/ui/index.ts';
import { useI18n } from '../../../../../shared/i18n/useI18n.ts';
import type { DrawingToolsManager } from '../../../lib/chart-plugins/drawing-tools/manager.ts';
import {
  layoutDrawingText,
  textFontFamily,
} from '../../../lib/chart-plugins/drawing-tools/textLayout.ts';
import type { DrawingLine } from '../constants.ts';
import './drawing-text-editor.css';

interface Props {
  drawing: DrawingLine;
  manager: DrawingToolsManager;
  /** Element the manager's coordinates are relative to. */
  container: HTMLElement;
  /** Committed text; an empty string removes the drawing. */
  onCommit: (text: string) => void;
  onCancel: () => void;
}

/**
 * In-place editor for a `text` drawing: Enter saves, Shift+Enter adds a line,
 * Escape cancels and leaving the field saves. The canvas copy is hidden meanwhile.
 */
export function DrawingTextEditor({
  drawing,
  manager,
  container,
  onCommit,
  onCancel,
}: Props) {
  const { t } = useI18n();
  const [text, setText] = useState(drawing.text ?? '');
  const [anchor, setAnchor] = useState<{ x: number; y: number } | null>(null);
  const done = useRef(false);
  const latest = useRef({ text, onCommit, onCancel });
  latest.current = { text, onCommit, onCancel };

  useEffect(() => {
    manager.setEditingText(drawing.id);

    return () => manager.setEditingText(null);
  }, [manager, drawing.id]);

  // Follow the anchor while the chart scrolls or rescales under the editor.
  useLayoutEffect(() => {
    let frame = 0;
    const follow = () => {
      const box = manager.textEditorFrame(drawing.id);
      const offset = container.getBoundingClientRect();
      const parent = container.offsetParent?.getBoundingClientRect();
      const next = box
        ? {
            x: box.anchorX + (parent ? offset.left - parent.left : 0),
            y: box.anchorY + (parent ? offset.top - parent.top : 0),
          }
        : null;
      setAnchor((previous) =>
        previous?.x === next?.x && previous?.y === next?.y ? previous : next,
      );
      frame = requestAnimationFrame(follow);
    };
    follow();

    return () => cancelAnimationFrame(frame);
  }, [manager, container, drawing.id]);

  const finish = (save: boolean) => {
    if (done.current) {
      return;
    }
    done.current = true;
    if (save) {
      latest.current.onCommit(latest.current.text.replace(/\s+$/, ''));
    } else {
      latest.current.onCancel();
    }
  };

  if (!anchor) {
    return null;
  }
  // Size the field to the text it holds, at least one character wide.
  const layout = layoutDrawingText({ ...drawing, text: text || ' ' }, anchor.x, anchor.y);
  const style = {
    left: layout.x,
    top: layout.y,
    width: layout.width + layout.fontSize,
    height: layout.height,
    '--text-editor-color': drawing.color,
    '--text-editor-size': `${layout.fontSize}px`,
    '--text-editor-line': `${layout.lineHeight}px`,
    '--text-editor-padding': `${layout.padding}px`,
    '--text-editor-family': textFontFamily(drawing),
    '--text-editor-align': layout.align,
    '--text-editor-weight': drawing.bold ? 600 : 400,
    '--text-editor-style': drawing.italic ? 'italic' : 'normal',
    '--text-editor-bg': drawing.textBg
      ? (drawing.textBgColor ?? '#1e222d')
      : 'transparent',
  } as CSSProperties;

  return (
    <div
      className="drawing-text-editor"
      style={style}
      data-drawing-id={drawing.id}
    >
      <TextArea
        label={t('drawingTextEdit')}
        labelHidden
        value={text}
        onChange={setText}
        placeholder={t('drawingTextPlaceholder')}
        inputProps={{
          autoFocus: true,
          rows: 1,
          wrap: 'off',
          spellCheck: false,
          onFocus: (event) => event.currentTarget.select(),
          onBlur: () => finish(true),
          onKeyDown: (event) => {
            // Chart shortcuts (Delete, arrows, Alt+T…) must not see typing.
            event.stopPropagation();
            if (event.key === 'Escape') {
              event.preventDefault();
              finish(false);
            } else if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault();
              finish(true);
            }
          },
        }}
      />
    </div>
  );
}
