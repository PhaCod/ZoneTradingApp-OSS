import { RotateCcw, Save, Trash2, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  ControlButton,
  ControlInput,
} from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import * as Dialog from '../../../../../shared/ui/dialog-parts/DialogParts.tsx';
import * as Menu from '../../../../../shared/ui/menu-parts/MenuParts.tsx';
import { cn } from '../../../lib/utils.ts';
import { useTerminalText } from '../../../i18n/useTerminalText.ts';
import { DrawingTemplateIcon } from '../chart-tool-icons/ChartToolIcons.tsx';
import {
  CHART_CONTROL,
  CHART_DROPDOWN,
  CHART_DROPDOWN_ITEM,
  CHART_ICON_CONTROL,
} from '../chartControlStyles.ts';
import type { DrawingLine } from '../constants.ts';
import {
  defaultDrawingTemplate,
  deleteTemplate,
  DRAWING_STYLES_EVENT,
  drawingTemplatePatch,
  getTemplates,
  saveTemplate,
} from '../drawingStyles.ts';

export function DrawingTemplatesMenu({
  drawing,
  onApply,
  accentColor,
  label,
  className,
}: {
  drawing: DrawingLine;
  onApply: (patch: Partial<DrawingLine>) => void;
  accentColor?: string;
  label?: string;
  /** Replaces the default labelled trigger styling (e.g. dialog footers). */
  className?: string;
}) {
  const text = useTerminalText();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState('');
  const [templates, setTemplates] = useState(() => getTemplates(drawing.type));
  useEffect(() => {
    const refresh = () => setTemplates(getTemplates(drawing.type));
    refresh();
    window.addEventListener(DRAWING_STYLES_EVENT, refresh);
    window.addEventListener('storage', refresh);

    return () => {
      window.removeEventListener(DRAWING_STYLES_EVENT, refresh);
      window.removeEventListener('storage', refresh);
    };
  }, [drawing.type]);
  const sorted = [...templates].sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }),
  );
  const exists = templates.some((t) => t.name === name.trim());
  const save = () => {
    const trimmed = name.trim();
    if (!trimmed) {
      return;
    }
    saveTemplate(trimmed, drawing);
    setSaving(false);
  };

  return (
    <>
      <Menu.Root
        modal={false}
        open={open}
        onOpenChange={(next) => {
          if (next) {
            setTemplates(getTemplates(drawing.type));
          }
          setOpen(next);
        }}
      >
        <Menu.Trigger asChild>
          <ControlButton
            type="button"
            aria-label={text('Drawing templates')}
            title={text('Drawing templates')}
            className={cn(
              label
                ? (className ?? CHART_CONTROL)
                : 'inline-flex h-6 min-h-0 w-6 min-w-0 items-center justify-center rounded text-muted-foreground outline-none hover:bg-secondary hover:text-foreground focus-visible:ring-1 focus-visible:ring-foreground/30',
            )}
          >
            <DrawingTemplateIcon className="h-4 w-4" />
            {label ? text(label) : null}
          </ControlButton>
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Content
            align="start"
            sideOffset={6}
            collisionPadding={8}
            onKeyDown={(e) => e.stopPropagation()}
            onEscapeKeyDown={(e) => e.stopPropagation()}
            onCloseAutoFocus={(e) => {
              if (saving) {
                e.preventDefault();
              }
            }}
            className={cn(
              CHART_DROPDOWN,
              'z-[170] w-64 max-w-[calc(100vw-16px)] max-h-[min(480px,calc(100dvh-32px))]',
            )}
          >
            <Menu.Item
              className={CHART_DROPDOWN_ITEM}
              onSelect={() => {
                setName('');
                setSaving(true);
              }}
            >
              <Save className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
              {text('Save drawing template as…')}
            </Menu.Item>
            <Menu.Item
              className={CHART_DROPDOWN_ITEM}
              onSelect={() =>
                onApply(
                  drawingTemplatePatch(
                    drawing,
                    defaultDrawingTemplate(drawing, accentColor),
                    accentColor,
                  ),
                )
              }
            >
              <RotateCcw className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
              {text('Apply default drawing template')}
            </Menu.Item>
            <Menu.Separator className="my-1 border-t border-border" />
            {sorted.length ? (
              sorted.map((template) => (
                <div
                  key={`${template.type ?? 'legacy'}:${template.name}`}
                  className="group flex min-w-0 items-center"
                >
                  <Menu.Item
                    className={cn(CHART_DROPDOWN_ITEM, 'min-w-0 flex-1')}
                    onSelect={() =>
                      onApply(drawingTemplatePatch(drawing, template.style, accentColor))
                    }
                  >
                    <span
                      className="h-3 w-3 shrink-0 rounded-sm border border-border"
                      style={{ backgroundColor: template.style.color ?? drawing.color }}
                    />
                    <span className="truncate">{template.name}</span>
                  </Menu.Item>
                  <Menu.Item
                    aria-label={`${text('Delete')} ${template.name} ${text('template')}`}
                    className="flex h-7 min-h-0 w-7 min-w-0 shrink-0 items-center justify-center rounded text-muted-foreground/50 outline-none hover:bg-secondary hover:text-foreground focus-visible:bg-secondary"
                    onSelect={() => deleteTemplate(template.name, template.type)}
                  >
                    <Trash2 className="h-3 w-3" />
                  </Menu.Item>
                </div>
              ))
            ) : (
              <div className="px-2 py-3 text-[11px] text-muted-foreground">
                {text('No saved templates for this tool yet.')}
              </div>
            )}
          </Menu.Content>
        </Menu.Portal>
      </Menu.Root>
      <Dialog.Root
        open={saving}
        onOpenChange={setSaving}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[175] flex items-center justify-center bg-black/30 p-3">
            <Dialog.Content
              onKeyDown={(e) => e.stopPropagation()}
              onEscapeKeyDown={(e) => e.stopPropagation()}
              className="w-[360px] max-w-full rounded-md border border-border bg-card text-foreground shadow-lg outline-none"
            >
              <header className="flex items-center justify-between border-b border-border px-4 py-3">
                <Dialog.Title className="text-sm font-semibold">
                  {text('Save drawing template')}
                </Dialog.Title>
                <Dialog.Close
                  aria-label={text('Close save drawing template')}
                  className={CHART_ICON_CONTROL}
                >
                  <X className="h-4 w-4" />
                </Dialog.Close>
              </header>
              <Dialog.Description className="px-4 pt-3 text-[11px] leading-4 text-muted-foreground">
                {text(
                  'Save text, appearance and timeframe visibility for quick reuse. Each drawing keeps its own anchors and risk inputs.',
                )}
              </Dialog.Description>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  save();
                }}
                className="p-4"
              >
                <label className="block text-xs">
                  {text('Template name')}
                  <ControlInput
                    autoFocus
                    aria-label={text('Template name')}
                    maxLength={80}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder={text('Name this style…')}
                    className="mt-2 h-8 min-w-0 w-full rounded border border-border bg-background px-2 text-xs outline-none focus:border-foreground/40"
                  />
                </label>
                {exists && (
                  <p className="mt-2 text-[11px] text-muted-foreground">
                    {text('The template with this name will be replaced.')}
                  </p>
                )}
                <div className="mt-4 flex justify-end gap-2">
                  <Dialog.Close className={CHART_CONTROL}>{text('Cancel')}</Dialog.Close>
                  <ControlButton
                    type="submit"
                    disabled={!name.trim()}
                    className={cn(
                      CHART_CONTROL,
                      'border border-border bg-secondary text-foreground disabled:opacity-40',
                    )}
                  >
                    {text(exists ? 'Replace template' : 'Save template')}
                  </ControlButton>
                </div>
              </form>
            </Dialog.Content>
          </Dialog.Overlay>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
}
