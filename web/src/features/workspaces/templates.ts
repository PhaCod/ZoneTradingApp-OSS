import { decodeLayout } from './model.ts';
import { workspaceRequest } from './api.ts';
import type { LayoutDocument } from './types.ts';
import { snapshotAccountDrawings } from '../account-drawings/layout.ts';
import { sessionStore } from '../auth/session.ts';
import type { MessageKey } from '../../shared/i18n/types.ts';
import { isJsonObject, type JsonObject } from '../../shared/types/json.ts';

export interface LayoutTemplate {
  format: 'zonetrading.layout-template';
  version: 1;
  name: string;
  layout: LayoutDocument;
}
export interface TemplateRecord {
  id: string;
  revision: number;
  document: LayoutTemplate;
  updatedAt: string;
}

/** Pane/workspace trader keys that legitimately travel with a layout. */
const WORKSPACE_TRADER_KEYS = new Set([
  'chartSymbolContextPreferences',
  'activeIndicators',
  'sharedChartType',
]);

/**
 * Account preferences (`trader_prefs*` account keys) and device-only safety state
 * (one-click trading) never belong in a template or its download. Saved template
 * records are not rewritten; this only shapes new template documents.
 */
export function stripAccountTerminalValues(layout: LayoutDocument): LayoutDocument {
  const terminal = layout.extensions?.terminal;
  if (!isJsonObject(terminal) || !isJsonObject(terminal.values)) {
    return layout;
  }
  const values: JsonObject = {};
  for (const [key, value] of Object.entries(terminal.values)) {
    if (key.startsWith('opencharts:one-click:')) {
      continue;
    }
    if (key === 'trader_prefs' || key.startsWith('trader_prefs:')) {
      let prefs: unknown;
      try {
        prefs = typeof value === 'string' ? JSON.parse(value) : null;
      } catch {
        prefs = null;
      }
      if (!isJsonObject(prefs)) {
        continue;
      }
      const kept = Object.fromEntries(
        Object.entries(prefs).filter(([name]) => WORKSPACE_TRADER_KEYS.has(name)),
      );
      if (Object.keys(kept).length) {
        values[key] = JSON.stringify(kept);
      }
      continue;
    }
    values[key] = value;
  }

  return {
    ...layout,
    extensions: { ...layout.extensions, terminal: { ...terminal, values } },
  };
}

export function layoutTemplate(
  layout: LayoutDocument,
  name = layout.name,
): LayoutTemplate {
  return {
    format: 'zonetrading.layout-template',
    version: 1,
    name: name.trim().slice(0, 100),
    layout: structuredClone(stripAccountTerminalValues(layout)),
  };
}

export function decodeTemplate(value: unknown): LayoutTemplate | null {
  if (
    !value ||
    typeof value !== 'object' ||
    !('format' in value) ||
    value.format !== 'zonetrading.layout-template' ||
    !('version' in value) ||
    value.version !== 1 ||
    !('layout' in value) ||
    !('name' in value) ||
    typeof value.name !== 'string' ||
    !value.name.trim()
  ) {
    return null;
  }
  const layout = decodeLayout(value.layout);

  return layout ? layoutTemplate(layout, value.name) : null;
}

export function downloadTemplate(layout: LayoutDocument, name?: string) {
  const document = layoutTemplate(
    snapshotAccountDrawings(layout, sessionStore.getSnapshot()?.user.id),
    name,
  );
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(document, null, 2)], { type: 'application/json' }),
  );
  const link = window.document.createElement('a');
  link.href = url;
  link.download = `${document.name.replace(/[^\p{L}\p{N} _-]/gu, '_') || 'layout'}.zonetrading.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function readTemplate(
  file: File,
  translate: (key: MessageKey) => string,
): Promise<LayoutTemplate> {
  if (file.size > 5 * 1024 * 1024) {
    throw new Error(translate('templateFileTooLarge'));
  }
  const contents = await file.text();
  let value: unknown;
  try {
    value = JSON.parse(contents);
  } catch {
    throw new Error(translate('templateFileInvalid'));
  }
  const template = decodeTemplate(value);
  if (!template) {
    throw new Error(translate('templateFileInvalid'));
  }

  return template;
}

export function saveTemplate(
  layout: LayoutDocument,
  name: string,
  captureAccountDrawings = true,
) {
  return workspaceRequest<TemplateRecord>(`/layout-templates/${crypto.randomUUID()}`, {
    method: 'PUT',
    body: JSON.stringify({
      revision: 0,
      document: layoutTemplate(
        captureAccountDrawings
          ? snapshotAccountDrawings(layout, sessionStore.getSnapshot()?.user.id)
          : layout,
        name,
      ),
    }),
  });
}
