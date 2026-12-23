import { useMemo, useState, type ReactNode } from 'react';

import {
  ChartNoAxesCombined,
  Code2,
  Plus,
  Search,
  SearchX,
  Settings2,
  Trash2,
  X,
} from 'lucide-react';

import { cn } from '../../../../shared/lib/cn.ts';

import {
  Button,
  Input,
  Popover,
  ScrollArea,
  Separator,
  Switch,
} from '../../../../shared/ui/index.ts';

import { useI18n } from '../../../../shared/i18n/useI18n.ts';

import {
  createIndicator,
  indicatorDefinition,
  indicatorDefinitions,
} from '../../registry/index.ts';

import type { IndicatorInstance } from '../../registry/types.ts';

import { IndicatorSettings } from '../indicator-settings/IndicatorSettings.tsx';

import './indicator-manager.css';
import { PineEditor } from '../../../pine/components/pine-editor/PineEditor.tsx';
import { PineSettings } from '../../../pine/components/pine-settings/PineSettings.tsx';
import { hasPineSource } from '../../../pine/sources/catalog.ts';
import {
  isPineIndicator,
  pineDocument,
  PINE_DEFINITION_ID,
} from '../../../pine/model/instances.ts';

export interface IndicatorExtension {
  id: string;
  name: string;
  configure: (instanceId?: string) => void;
  allowMultiple?: boolean;
  /** Inputs seeded into a newly added instance; saved instances are untouched. */
  createInputs?: () => IndicatorInstance['inputs'];
}

/* ========================================
   Stable default values
   ======================================== */

const EMPTY_EXTENSIONS: IndicatorExtension[] = [];

const DEFAULT_TRIGGER_ICON = (
  <ChartNoAxesCombined
    size={14}
    strokeWidth={1.7}
  />
);

/* ========================================
   Indicator manager
   ======================================== */

export function IndicatorManager({
  instances,
  onChange,
  extensions = EMPTY_EXTENSIONS,
  className,
  compact = false,
  triggerIcon = DEFAULT_TRIGGER_ICON,
  contextLabel,
  headerActions,
  timeframe,
}: {
  instances: IndicatorInstance[];
  onChange: (instances: IndicatorInstance[]) => void;
  extensions?: IndicatorExtension[];
  className?: string;
  compact?: boolean;
  triggerIcon?: ReactNode;
  contextLabel?: string;
  /** Extra header actions beside the Pine button (e.g. an import button). */
  headerActions?: ReactNode;
  /** Pane timeframe used by the Visibility tab's current-timeframe actions. */
  timeframe?: string;
}) {
  const { t } = useI18n();

  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [pineEditing, setPineEditing] = useState<IndicatorInstance | 'new' | null>(null);

  /* ========================================
     Extension lookup
   ======================================== */

  const extensionMap = useMemo(
    () => new Map(extensions.map((extension) => [extension.id, extension])),
    [extensions],
  );

  /* ========================================
     Instance statistics

     Chỉ duyệt instances một lần.
   ======================================== */

  const { instanceCounts, enabledCount } = useMemo(() => {
    const counts = new Map<string, number>();

    let enabled = 0;

    for (const instance of instances) {
      counts.set(instance.definitionId, (counts.get(instance.definitionId) ?? 0) + 1);

      if (instance.enabled) {
        enabled++;
      }
    }

    return {
      instanceCounts: counts,
      enabledCount: enabled,
    };
  }, [instances]);

  /* ========================================
     Active editing instance
   ======================================== */

  const active = editing
    ? instances.find((instance) => instance.id === editing)
    : undefined;

  /* ========================================
     Indicator catalog

     Chỉ tạo lại khi extensions thay đổi.
   ======================================== */

  const catalog = useMemo(() => {
    const result = new Map<
      string,
      {
        id: string;
        name: string;
        searchName: string;
      }
    >();

    for (const definition of indicatorDefinitions) {
      if (definition.id === PINE_DEFINITION_ID) {
        continue;
      }
      result.set(definition.id, {
        id: definition.id,
        name: definition.nameKey ? t(definition.nameKey) : definition.name,
        searchName: (definition.nameKey
          ? t(definition.nameKey)
          : definition.name
        ).toLocaleLowerCase(),
      });
    }

    for (const extension of extensions) {
      if (!result.has(extension.id)) {
        result.set(extension.id, {
          id: extension.id,
          name: extension.name,
          searchName: extension.name.toLocaleLowerCase(),
        });
      }
    }

    return [...result.values()];
  }, [extensions, t]);

  /* ========================================
     Filter catalog

     Không filter khi dropdown đang đóng.
   ======================================== */

  const filteredDefinitions = useMemo(() => {
    if (!open) {
      return [];
    }

    const normalizedQuery = query.trim().toLocaleLowerCase();

    if (!normalizedQuery) {
      return catalog;
    }

    return catalog.filter((definition) =>
      definition.searchName.includes(normalizedQuery),
    );
  }, [open, catalog, query]);

  /* ========================================
     Add indicator
   ======================================== */

  const canAddIndicator = (definitionId: string) => {
    if (instances.length >= 100) {
      return false;
    }

    const definition = indicatorDefinition(definitionId);
    const extension = extensionMap.get(definitionId);

    const count = instanceCounts.get(definitionId) ?? 0;

    if (count === 0) {
      return true;
    }

    return !(
      definition?.allowMultiple === false ||
      (extension && !extension.allowMultiple)
    );
  };

  const addIndicator = (definitionId: string) => {
    if (!canAddIndicator(definitionId)) {
      return;
    }

    const instance: IndicatorInstance = indicatorDefinition(definitionId)
      ? createIndicator(definitionId)
      : {
          id: crypto.randomUUID(),
          definitionId,
          version: 1,
          enabled: true,
          inputs: extensionMap.get(definitionId)?.createInputs?.() ?? {},
          style: {},
        };

    onChange([...instances, instance]);
  };

  /* ========================================
     Change visibility
   ======================================== */

  const changeVisibility = (instanceId: string, enabled: boolean) => {
    onChange(
      instances.map((instance) =>
        instance.id === instanceId ? { ...instance, enabled } : instance,
      ),
    );
  };

  /* ========================================
     Remove indicator
   ======================================== */

  const removeIndicator = (instanceId: string) => {
    onChange(instances.filter((instance) => instance.id !== instanceId));
  };

  /* ========================================
     Configure indicator
   ======================================== */

  const configureIndicator = (instance: IndicatorInstance) => {
    const extension = extensionMap.get(instance.definitionId);

    setOpen(false);

    if (extension) {
      extension.configure(instance.id);
    } else {
      setEditing(instance.id);
    }
  };

  return (
    <>
      <Popover
        isOpen={open}
        onOpenChange={setOpen}
        label={t('indicators')}
        headingHidden

        tooltipDisabled={compact}

        triggerClassName={cn(
          'indicator-trigger',
          compact && 'indicator-trigger--compact',
          enabledCount > 0 && 'indicator-trigger--active',
          className,
        )}
        triggerIcon={compact ? triggerIcon : undefined}
        triggerContent={
          compact ? undefined : (
            <>
              <span
                className="indicator-trigger__icon"
                aria-hidden="true"
              >
                {triggerIcon}
              </span>

              <span className="indicator-trigger__label">{t('indicators')}</span>

              {enabledCount > 0 && (
                <span
                  className="indicator-trigger__count"
                  aria-hidden="true"
                >
                  {enabledCount}
                </span>
              )}
            </>
          )
        }
        placement="bottom start"
        className="indicator-manager"
        contentClassName="indicator-manager__content"
      >
        {open && (
          <div className="indicator-manager__body">
            {/* ========================================
                Header
                ======================================== */}

            <div className="indicator-manager__header">
              <span>{t('indicators')}</span>
              {headerActions}
              <Button
                variant="ghost"
                className="indicator-manager__pine"
                aria-label={t('pineNew')}
                onPress={() => {
                  setOpen(false);
                  setPineEditing('new');
                }}
              >
                <Code2 size={14} />
                Pine
              </Button>
            </div>

            {/* ========================================
                Search
                ======================================== */}

            <div className="indicator-manager__search">
              <Search
                size={13}
                strokeWidth={1.7}
                className="indicator-manager__search-icon"
                aria-hidden="true"
              />

              <Input
                label={t('searchIndicators')}
                labelHidden
                className="indicator-manager__search-field"
                placeholder={t('searchIndicators')}
                value={query}
                onChange={setQuery}
                inputProps={{
                  autoComplete: 'off',
                  spellCheck: false,
                }}
              />

              {query && (
                <Button
                  variant="ghost"
                  isIconOnly
                  className="indicator-manager__clear"
                  aria-label={t('clearIndicatorSearch')}
                  onPress={() => setQuery('')}
                >
                  <X
                    size={12}
                    strokeWidth={1.7}
                  />
                </Button>
              )}
            </div>

            {/* ========================================
                Available indicators
                ======================================== */}

            <div className="indicator-manager__section-heading">
              <span>{t('searchIndicators')}</span>

              <span className="indicator-manager__section-count">
                {filteredDefinitions.length}
              </span>
            </div>

            <ScrollArea
              label={t('searchIndicators')}
              className="indicator-manager__catalog-scroll"
              autoPadding
              scrollbarGap={2}
              style={{
                height: Math.min(Math.max(filteredDefinitions.length, 3) * 28, 224),
              }}
            >
              <div className="indicator-manager__catalog">
                {filteredDefinitions.map((definition) => {
                  const extension = extensionMap.get(definition.id);

                  const count = instanceCounts.get(definition.id) ?? 0;

                  const disabled = !canAddIndicator(definition.id);

                  return (
                    <div
                      key={definition.id}
                      className="indicator-manager__catalog-row"
                      data-added={count > 0}
                    >
                      {/* Add indicator */}

                      <Button
                        variant="ghost"
                        className="indicator-manager__add"
                        aria-label={definition.name}
                        isDisabled={disabled}
                        onPress={() => {
                          addIndicator(definition.id);
                        }}
                      >
                        <Plus
                          size={13}
                          strokeWidth={1.7}
                          className="indicator-manager__add-icon"
                          aria-hidden="true"
                        />

                        <span className="indicator-manager__catalog-name">
                          {definition.name}
                        </span>

                        {count > 0 && (
                          <span className="indicator-manager__catalog-count">
                            {count}
                          </span>
                        )}
                      </Button>

                      {/* Extension settings */}
                      {hasPineSource(definition.id) && (
                        <Button
                          variant="ghost"
                          isIconOnly
                          className="indicator-manager__action pine-source-action"
                          aria-label={`${t('pineSource')}: ${definition.name}`}
                          onPress={() => {
                            setOpen(false);
                            setPineEditing({
                              id: crypto.randomUUID(),
                              definitionId: definition.id,
                              version: 1,
                              enabled: true,
                              inputs: {},
                              style: {},
                            });
                          }}
                        >
                          <Code2 size={13} />
                        </Button>
                      )}

                      {extension && (
                        <>
                          <span
                            className="indicator-manager__item-separator"
                            aria-hidden="true"
                          />

                          <Button
                            variant="ghost"
                            isIconOnly
                            className="indicator-manager__action"
                            aria-label={`Configure ${definition.name}`}
                            onPress={() => {
                              setOpen(false);
                              extension.configure();
                            }}
                          >
                            <Settings2
                              size={13}
                              strokeWidth={1.7}
                            />
                          </Button>
                        </>
                      )}
                    </div>
                  );
                })}

                {/* Empty state */}

                {filteredDefinitions.length === 0 && (
                  <div className="indicator-manager__empty">
                    <SearchX
                      size={21}
                      strokeWidth={1.4}
                      aria-hidden="true"
                    />

                    <span>{t('noResults')}</span>
                  </div>
                )}
              </div>
            </ScrollArea>

            {/* ========================================
                Active indicators
                ======================================== */}

            {instances.length > 0 && (
              <>
                <div className="indicator-manager__separator">
                  <Separator />
                </div>

                <div className="indicator-manager__section-heading">
                  <span>{t('activeIndicators')}</span>

                  <span className="indicator-manager__section-count">
                    {instances.length}
                  </span>
                </div>

                <ScrollArea
                  label={t('activeIndicators')}
                  className="indicator-manager__instances-scroll"
                  autoPadding
                  scrollbarGap={2}
                  style={{
                    height: Math.min(instances.length * 30, 180),
                  }}
                >
                  <div className="indicator-manager__instances">
                    {instances.map((instance) => {
                      const definition = indicatorDefinition(instance.definitionId);

                      const extension = extensionMap.get(instance.definitionId);

                      const unavailable =
                        instance.version > (definition?.version ?? (extension ? 1 : 0));

                      const indicatorName =
                        (isPineIndicator(instance)
                          ? pineDocument(instance).title
                          : undefined) ??
                        definition?.name ??
                        extension?.name ??
                        instance.definitionId;

                      const period =
                        typeof instance.inputs.period === 'number'
                          ? ` ${instance.inputs.period}`
                          : '';

                      const label = `${indicatorName}${period}`;

                      return (
                        <div
                          key={instance.id}
                          className="indicator-manager__instance"
                          data-enabled={instance.enabled}
                          data-unavailable={unavailable}
                        >
                          {/* Visibility and name */}

                          <div className="indicator-manager__instance-info">
                            <div className="indicator-manager__visibility-control">
                              <Switch
                                className="indicator-manager__visibility"
                                label={label}
                                checked={instance.enabled}
                                onChange={(enabled) => {
                                  changeVisibility(instance.id, enabled);
                                }}
                              />
                            </div>

                            <span className="indicator-manager__instance-name">
                              {label}
                            </span>
                          </div>

                          {/* Instance actions */}

                          <div className="indicator-manager__instance-actions">
                            {(isPineIndicator(instance) ||
                              hasPineSource(instance.definitionId)) && (
                              <Button
                                variant="ghost"
                                isIconOnly
                                className="indicator-manager__action"
                                aria-label={`${t('pineSource')}: ${label}`}
                                isDisabled={unavailable}
                                onPress={() => {
                                  setOpen(false);
                                  setPineEditing(instance);
                                }}
                              >
                                <Code2 size={13} />
                              </Button>
                            )}
                            <Button
                              variant="ghost"
                              isIconOnly
                              className="indicator-manager__action"
                              aria-label={`${t('indicatorSettings')}: ${label}`}
                              isDisabled={unavailable}
                              onPress={() => {
                                configureIndicator(instance);
                              }}
                            >
                              <Settings2
                                size={13}
                                strokeWidth={1.7}
                              />
                            </Button>

                            <span
                              className="indicator-manager__item-separator"
                              aria-hidden="true"
                            />

                            <Button
                              variant="ghost"
                              isIconOnly
                              className="
                                indicator-manager__action
                                indicator-manager__remove
                              "
                              aria-label={`${t('removeIndicator')}: ${label}`}
                              onPress={() => {
                                removeIndicator(instance.id);
                              }}
                            >
                              <Trash2
                                size={13}
                                strokeWidth={1.7}
                              />
                            </Button>
                          </div>

                          {/* Unavailable indicator */}

                          {unavailable && (
                            <p className="indicator-manager__unavailable">
                              {t('indicatorUnavailable')}
                            </p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </ScrollArea>
              </>
            )}
          </div>
        )}
      </Popover>

      {/* ========================================
          Indicator settings
          ======================================== */}

      {active && isPineIndicator(active) && (
        <PineSettings
          instance={active}
          contextLabel={contextLabel}
          timeframe={timeframe}
          onChange={(next) =>
            onChange(instances.map((item) => (item.id === next.id ? next : item)))
          }
          onClose={() => setEditing(null)}
        />
      )}
      {active && !isPineIndicator(active) && (
        <IndicatorSettings
          instance={active}
          timeframe={timeframe}
          onChange={(next) => {
            onChange(
              instances.map((instance) => (instance.id === next.id ? next : instance)),
            );
          }}
          onClose={() => setEditing(null)}
        />
      )}
      {pineEditing && (
        <PineEditor
          contextLabel={contextLabel}
          instance={pineEditing === 'new' ? undefined : pineEditing}
          onApply={(next) =>
            onChange(
              instances.some((item) => item.id === next.id)
                ? instances.map((item) => (item.id === next.id ? next : item))
                : [...instances, next],
            )
          }
          onClose={() => setPineEditing(null)}
        />
      )}
    </>
  );
}
