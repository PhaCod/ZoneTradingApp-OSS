import { useTerminalText } from '../../../i18n/useTerminalText.ts';
import {
  Activity,
  AlignCenter,
  CalendarDays,
  Clock,
  Crosshair,
  Info,
  type LucideIcon,
  Magnet,
  Maximize,
  Minimize,
  PanelRightClose,
  PanelRightOpen,
  PenTool,
  PencilRuler,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ControlButton } from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import * as Menu from '../../../../../shared/ui/menu-parts/MenuParts.tsx';
import { PaneIndicators } from '../../../components/pane-indicators/PaneIndicators.tsx';
import { ObjectTreeButton } from '../object-tree-button/ObjectTreeButton.tsx';
import { PineEditorButton } from '../../../../pine/components/pine-editor-button/PineEditorButton.tsx';
import { AssistantButton } from '../../../../chart-assistant/components/assistant-button/AssistantButton.tsx';
import { toolbarTimeframes as visibleTimeframes } from '../toolbar-timeframes/model.ts';
import { type IndicatorType } from '../../../lib/indicators.ts';
import { cn } from '../../../lib/utils.ts';
import type { SymbolChartPreset } from '../../../services/chartSymbolPresets.ts';
import { toast } from '../../../services/toast.ts';
import { ChartPresetSelector } from '../chart-preset-selector/ChartPresetSelector.tsx';
import { ChartTypeSelector } from '../chart-type-selector/ChartTypeSelector.tsx';
import {
  CHART_CONTROL,
  CHART_DROPDOWN,
  CHART_DROPDOWN_ITEM,
  CHART_ICON_CONTROL,
} from '../chartControlStyles.ts';
import { CHART_LAYOUTS, type ChartLayout } from '../chartLayouts.ts';
import { ChartLayoutGlyph } from '../chart-layout-glyph/ChartLayoutGlyph.tsx';
import { CHART_TYPE_LABELS, type ChartType } from '../chartTypes.ts';
import {
  type DrawingLine,
  type DrawingTool,
  type MagnetMode,
  REPLAY_ENABLED,
  type Timeframe,
} from '../constants.ts';
import { ALL_DRAWING_TOOLS, DRAWING_TOOL_GROUPS } from '../drawingToolCatalog.ts';
import { DrawingFavoriteStar } from '../drawing-favorites/DrawingFavoriteStar.tsx';
import { useFavoriteDrawingTools } from '../drawing-tool-rail/favorites.ts';
import {
  CHART_PLUGIN_ITEMS,
  countKnownChartPlugins,
} from '../../../lib/chart-plugins/plugin-list.ts';
import { ReplayHUD } from '../replay-hud/ReplayHUD.tsx';
import { useDismissChartDropdown } from '../useDismissChartDropdown.ts';

import { ToolbarTooltip } from './ToolbarTooltip.tsx';
import { usePhoneToolbar } from './usePhoneToolbar.ts';
import { ChartToolbarOverflow } from '../chart-toolbar-overflow/ChartToolbarOverflow.tsx';
import { ToolbarTimeframeMenu } from '../toolbar-timeframe-menu/ToolbarTimeframeMenu.tsx';
import { useToolShortcutHint } from '../../../../keyboard-shortcuts/index.ts';
import './chart-toolbar.css';

export interface ChartToolbarProps {
  selectedSymbol: string;
  symbols: Array<{
    id?: string;
    name: string;
    displayName?: string | null;
    assetClass?: string;
    baseCurrency?: string;
    quoteCurrency?: string;
    category?: string;
    isActive?: boolean;
  }>;
  onSymbolChange: (s: string) => void;
  timeframe: Timeframe;
  toolbarTimeframes?: string;
  onTimeframeChange: (tf: Timeframe) => void;
  chartType?: ChartType;
  onChartTypeChange?: (type: ChartType) => void;
  chartPresets?: SymbolChartPreset[];
  chartPresetId?: string;
  indicatorSettingsScope?: string;
  defaultChartPresetId?: string;
  onChartPresetChange?: (id: string | undefined) => void;
  onSetDefaultChartPreset?: (id: string | undefined) => void;
  onSaveChartPreset?: (name: string) => void;
  activeIndicators: IndicatorType[];
  onToggleIndicator: (type: IndicatorType) => void;
  showIndicatorMenu: boolean;
  onToggleIndicatorMenu: () => void;
  drawingTool: DrawingTool;
  onDrawingTool: (t: DrawingTool) => void;
  drawings: DrawingLine[];
  onClearDrawings: () => void;
  showRightPanel: boolean;
  onToggleRightPanel: () => void;
  rightPanel?: string;
  onRightPanel?: (
    p: 'order' | 'dom' | 'watchlist' | 'news' | 'ai-trader' | 'tv-analysis',
  ) => void;
  aiTraderEnabled?: boolean;

  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  accentColor: string;
  onAccentColorChange: (color: string) => void;
  mt5Account?: {
    login: number;
    balance: number;
    currency: string;
    server: string;
    company: string;
    brokerLogoUrl: string | null;
  } | null;
  replayActive?: boolean;
  replayEnabled?: boolean;
  replayDisabled?: boolean;
  multiChartMode?: boolean;
  chartLayout: ChartLayout;
  onChartLayoutChange: (layout: ChartLayout) => void;
  disableLayoutsAboveTwo?: boolean;
  disableMultiChart?: boolean;
  onToggleReplay: () => void;
  activePlugins?: string[];
  onTogglePlugin?: (id: string) => void;
  /** Replace the full indicator list (template load). Enables the templates menu. */
  onSetIndicators?: (indicators: IndicatorType[]) => void;
  /** Replace the full plugin list (template load). Enables the templates menu. */
  onSetPlugins?: (ids: string[]) => void;
  magnetMode?: MagnetMode;
  onCycleMagnet?: () => void;
  stayInDrawingMode?: boolean;
  onToggleStayInDrawingMode?: () => void;
}

export function ChartToolbar({
  selectedSymbol,
  timeframe,
  toolbarTimeframes,
  onTimeframeChange,
  chartType = 'candles',
  onChartTypeChange,
  chartPresets = [],
  chartPresetId,
  indicatorSettingsScope = 'single',
  defaultChartPresetId,
  onChartPresetChange,
  onSetDefaultChartPreset,
  onSaveChartPreset,
  drawingTool,
  onDrawingTool,
  drawings,
  onClearDrawings,
  showRightPanel,
  onToggleRightPanel,
  replayActive = false,
  replayEnabled = true,
  replayDisabled = false,
  multiChartMode = false,
  chartLayout,
  onChartLayoutChange,
  disableLayoutsAboveTwo = false,
  disableMultiChart = false,
  onToggleReplay,
  activePlugins = [],
  onTogglePlugin,
  magnetMode = 'none',
  onCycleMagnet,
  stayInDrawingMode = false,
  onToggleStayInDrawingMode,
}: ChartToolbarProps) {
  const text = useTerminalText();
  const phone = usePhoneToolbar();
  const { favorites: favoriteTools, toggle: toggleFavoriteTool } =
    useFavoriteDrawingTools();
  const [showLayoutMenu, setShowLayoutMenu] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const layoutMenuRef = useRef<HTMLDivElement>(null);
  const layoutContentRef = useRef<HTMLDivElement>(null);
  const [layoutMenuPosition, setLayoutMenuPosition] = useState({ left: 8, top: 40 });
  useEffect(() => {
    const updateFullscreen = () => setIsFullscreen(Boolean(document.fullscreenElement));
    updateFullscreen();
    document.addEventListener('fullscreenchange', updateFullscreen);

    return () => document.removeEventListener('fullscreenchange', updateFullscreen);
  }, []);

  const toggleFullscreen = async () => {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else if (document.documentElement.requestFullscreen) {
        await document.documentElement.requestFullscreen();
      } else {
        toast.error(
          'Fullscreen unavailable',
          'This browser does not support fullscreen mode.',
        );
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      toast.error('Fullscreen failed', message);
    }
  };

  useDismissChartDropdown(
    showLayoutMenu,
    layoutMenuRef,
    () => setShowLayoutMenu(false),
    layoutContentRef,
  );

  return (
    <div
      role="toolbar"
      aria-label={text('Chart toolbar')}
      className={cn(
        'chart-toolbar flex items-center bg-card shrink-0 overflow-x-auto flex-nowrap no-scrollbar',
        !multiChartMode && 'border-b border-border',
        phone && 'chart-toolbar--phone',
      )}
      data-compact={phone ? 'phone' : undefined}
    >
      {!multiChartMode && phone && (
        <ToolbarTimeframeMenu
          timeframe={timeframe}
          timeframes={visibleTimeframes(toolbarTimeframes, timeframe)}
          onChange={onTimeframeChange}
        />
      )}
      {!multiChartMode && !phone && (
        <>
          {/* Timeframes share the height and spacing of the other toolbar controls. */}
          <div className="flex shrink-0 items-center gap-0.5">
            {visibleTimeframes(toolbarTimeframes, timeframe).map((tf) => (
              <ControlButton
                key={tf}
                type="button"
                onClick={(event) => {
                  onTimeframeChange(tf);
                  event.currentTarget.blur();
                }}
                aria-pressed={tf === timeframe}
                className={cn(
                  CHART_CONTROL,
                  'chart-toolbar-timeframe',
                  tf === timeframe
                    ? 'bg-primary/10 text-primary hover:bg-primary/15 hover:text-primary'
                    : '',
                )}
              >
                {tf}
              </ControlButton>
            ))}
          </div>
        </>
      )}

      {!multiChartMode && (
        <div className="h-4 border-l border-border mx-1 hidden md:block" />
      )}

      {!multiChartMode && onChartTypeChange && (
        <ToolbarTooltip
          content={`${text('Chart type')}: ${text(CHART_TYPE_LABELS[chartType])}`}
        >
          <ChartTypeSelector
            value={chartType}
            onChange={onChartTypeChange}
          />
        </ToolbarTooltip>
      )}
      {!multiChartMode &&
        onChartPresetChange &&
        onSetDefaultChartPreset &&
        onSaveChartPreset && (
          <ToolbarTooltip
            content={`${text('Chart preset')}: ${
              chartPresets.find((preset) => preset.id === chartPresetId)?.name ??
              text('Shared settings')
            }`}
          >
            <ChartPresetSelector
              symbol={selectedSymbol}
              timeframe={timeframe}
              presets={chartPresets}
              selectedId={chartPresetId}
              defaultId={defaultChartPresetId}
              onSelect={onChartPresetChange}
              onSetDefault={onSetDefaultChartPreset}
              onSave={onSaveChartPreset}
            />
          </ToolbarTooltip>
        )}

      {!multiChartMode && (
        <div className="h-4 shrink-0 border-l border-border mx-1 hidden md:block" />
      )}

      {/* Indicators */}
      {!multiChartMode && (
        <PaneIndicators
          scope={indicatorSettingsScope}
          compact={phone}
        />
      )}

      {/* Drawing Tools — pencil icon with dropdown */}
      {
        <div className="flex items-center gap-0.5">
          <div className="hidden md:flex md:items-center md:gap-0.5">
            <DrawingToolsDropdown
              drawingTool={drawingTool}
              onDrawingTool={onDrawingTool}
              drawings={drawings}
              onClearDrawings={onClearDrawings}
              magnetMode={magnetMode}
              onCycleMagnet={onCycleMagnet}
              stayInDrawingMode={stayInDrawingMode}
              onToggleStayInDrawingMode={onToggleStayInDrawingMode}
              favorites={favoriteTools}
              onToggleFavorite={toggleFavoriteTool}
            />
            <ToolbarFavoriteTools
              favorites={favoriteTools}
              drawingTool={drawingTool}
              onDrawingTool={onDrawingTool}
            />
          </div>
          {!phone && onTogglePlugin && (
            <PluginsDropdown
              activePlugins={activePlugins}
              onTogglePlugin={onTogglePlugin}
            />
          )}
        </div>
      }

      <div className="h-4 shrink-0 border-l border-border mx-1 hidden md:block" />
      {!phone && REPLAY_ENABLED && replayEnabled && (
        <ReplayHUD
          active={replayActive}
          onClick={onToggleReplay}
          disabled={replayDisabled}
        />
      )}

      <div className="flex-1 hidden md:block" />

      <div
        ref={layoutMenuRef}
        className={cn('relative shrink-0 chart-layout-control', phone && 'hidden')}
      >
        <ToolbarTooltip content={text('Chart layout')}>
          <ControlButton
            type="button"
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect();
              setLayoutMenuPosition({
                left: Math.max(8, rect.right - Math.min(264, window.innerWidth - 16)),
                top: rect.bottom + 4,
              });
              setShowLayoutMenu((open) => !open);
            }}
            aria-label={text('Chart layout')}
            aria-haspopup="dialog"
            aria-expanded={showLayoutMenu}
            className={cn(
              CHART_ICON_CONTROL,
              'chart-layout-trigger',
              multiChartMode && 'bg-primary/10 text-primary',
            )}
          >
            <span
              className="chart-layout-trigger-glyph"
              aria-hidden="true"
            >
              <ChartLayoutGlyph layout={chartLayout} />
            </span>
          </ControlButton>
        </ToolbarTooltip>
        {showLayoutMenu &&
          createPortal(
            <div
              ref={layoutContentRef}
              role="dialog"
              aria-label={text('Chart layouts')}
              style={layoutMenuPosition}
              className={cn(CHART_DROPDOWN, 'fixed chart-layout-menu')}
            >
              {[1, 2, 3, 4].map((count) => (
                <div
                  key={count}
                  className="chart-layout-menu-row"
                >
                  <span className="chart-layout-menu-count">{count}</span>
                  <div className="chart-layout-menu-options">
                    {CHART_LAYOUTS.filter((option) => option.count === count).map(
                      (option) => {
                        const disabled =
                          (disableMultiChart && count > 1) ||
                          (disableLayoutsAboveTwo && count > 2);

                        return (
                          <ToolbarTooltip
                            key={option.id}
                            content={
                              disabled
                                ? `${text(option.label)}${text(
                                    ' is unavailable on a small screen',
                                  )}`
                                : text(option.label)
                            }
                          >
                            <ControlButton
                              type="button"
                              disabled={disabled}
                              onClick={() => {
                                onChartLayoutChange(option.id);
                                setShowLayoutMenu(false);
                              }}
                              aria-label={text(option.label)}
                              aria-pressed={chartLayout === option.id}
                              className={cn(
                                'chart-layout-menu-option',
                                chartLayout === option.id &&
                                  'border-primary bg-primary/15 text-primary',
                                disabled && 'cursor-not-allowed opacity-35',
                              )}
                            >
                              <span
                                className="chart-layout-menu-glyph"
                                aria-hidden="true"
                              >
                                <ChartLayoutGlyph layout={option.id} />
                              </span>
                            </ControlButton>
                          </ToolbarTooltip>
                        );
                      },
                    )}
                  </div>
                </div>
              ))}
            </div>,
            document.body,
          )}
      </div>

      <PineEditorButton />
      {!phone && <ObjectTreeButton />}
      <AssistantButton />

      {phone ? (
        <>
          <ChartToolbarOverflow
            activePlugins={activePlugins}
            onTogglePlugin={onTogglePlugin}
            replay={
              REPLAY_ENABLED && replayEnabled
                ? { active: replayActive, disabled: replayDisabled }
                : undefined
            }
            onToggleReplay={onToggleReplay}
            chartLayout={chartLayout}
            onChartLayoutChange={onChartLayoutChange}
            disableLayoutsAboveTwo={disableLayoutsAboveTwo}
            disableMultiChart={disableMultiChart}
            fullscreen={isFullscreen}
            onToggleFullscreen={() => void toggleFullscreen()}
          />
          <div
            className="flex-1"
            aria-hidden="true"
          />
        </>
      ) : (
        <>
          <div className="h-4 shrink-0 border-l border-border mx-1 hidden md:block" />

          <ToolButton
            icon={isFullscreen ? Minimize : Maximize}
            tooltip={text(isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen')}
            active={isFullscreen}
            onClick={() => void toggleFullscreen()}
          />

          <div
            className="mx-1 h-7 border-l border-border"
            aria-hidden="true"
          />
        </>
      )}
      <ToolbarTooltip content={text(showRightPanel ? 'Hide panel' : 'Show panel')}>
        <ControlButton
          type="button"
          aria-label={text(showRightPanel ? 'Hide panel' : 'Show panel')}
          aria-expanded={showRightPanel}
          onClick={onToggleRightPanel}
          className={CHART_ICON_CONTROL}
        >
          {showRightPanel ? (
            <PanelRightClose aria-hidden="true" />
          ) : (
            <PanelRightOpen aria-hidden="true" />
          )}
        </ControlButton>
      </ToolbarTooltip>
    </div>
  );
}

export function ToolButton({
  icon: Icon,
  tooltip,
  active,
  onClick,
}: {
  icon: LucideIcon;
  tooltip: string;
  active: boolean;
  onClick: () => void;
}) {
  const text = useTerminalText();

  return (
    <ToolbarTooltip content={text(tooltip)}>
      <ControlButton
        onClick={onClick}
        type="button"
        aria-label={text(tooltip)}
        className={cn(CHART_ICON_CONTROL, active && 'bg-primary/10 text-primary')}
        aria-pressed={active}
      >
        <Icon
          className="h-3.5 w-3.5"
          aria-hidden="true"
        />
      </ControlButton>
    </ToolbarTooltip>
  );
}

const CHART_PLUGIN_ICONS: Record<string, LucideIcon> = {
  crosshair: Crosshair,
  session: Clock,
  'session-breaks': CalendarDays,
  bands: AlignCenter,
  tooltip: Info,
  'delta-tooltip': Activity,
};

/** Desktop-only inline buttons for the account's favourite drawing tools. */
function ToolbarFavoriteTools({
  favorites,
  drawingTool,
  onDrawingTool,
}: {
  favorites: readonly DrawingTool[];
  drawingTool: DrawingTool;
  onDrawingTool: (tool: DrawingTool) => void;
}) {
  const text = useTerminalText();
  const toolHint = useToolShortcutHint();
  const tools = ALL_DRAWING_TOOLS.filter(
    (meta) => meta.tool !== 'measure' && favorites.includes(meta.tool),
  );
  if (tools.length === 0) {
    return null;
  }

  return (
    <div
      role="group"
      aria-label={text('Favorites')}
      className="chart-toolbar-favorite-tools flex items-center gap-0.5"
    >
      {tools.map(({ tool, icon: Icon, label, shortcut }) => {
        const active = drawingTool === tool;

        return (
          <ToolbarTooltip
            key={tool}
            content={text(label)}
          >
            <ControlButton
              type="button"
              aria-label={text(label)}
              aria-keyshortcuts={toolHint(tool, shortcut).aria}
              aria-pressed={active}
              onClick={() => onDrawingTool(active ? 'none' : tool)}
              className={cn(
                CHART_ICON_CONTROL,
                active && 'bg-primary/10 text-primary hover:bg-primary/15',
              )}
            >
              <Icon
                className="h-[18px] w-[18px]"
                strokeWidth={1.6}
                aria-hidden="true"
              />
            </ControlButton>
          </ToolbarTooltip>
        );
      })}
    </div>
  );
}

function PluginsDropdown({
  activePlugins,
  onTogglePlugin,
}: {
  activePlugins: string[];
  onTogglePlugin: (id: string) => void;
}) {
  const text = useTerminalText();
  const [open, setOpen] = useState(false);
  const activeCount = countKnownChartPlugins(activePlugins);
  const isActive = activeCount > 0;

  // A portalled popover: the toolbar scrolls horizontally and would clip an inline menu.
  return (
    <Menu.Root
      open={open}
      onOpenChange={setOpen}
    >
      <ToolbarTooltip content={text('Chart Plugins')}>
        <Menu.Trigger asChild>
          <ControlButton
            type="button"
            aria-label={text('Chart Plugins')}
            aria-haspopup="menu"
            aria-expanded={open}
            className={cn(
              CHART_CONTROL,
              'chart-toolbar-plugins-trigger',
              isActive && 'bg-primary/10 text-primary',
            )}
          >
            <SlidersHorizontal
              className="h-3.5 w-3.5"
              aria-hidden="true"
            />
            {isActive && <span className="chart-toolbar-badge">{activeCount}</span>}
          </ControlButton>
        </Menu.Trigger>
      </ToolbarTooltip>
      <Menu.Portal>
        <Menu.Content
          aria-label={text('Chart plugins')}
          align="start"
          sideOffset={5}
          className={cn(CHART_DROPDOWN, 'chart-toolbar-menu')}
        >
          {CHART_PLUGIN_ITEMS.map(({ id, label }) => {
            const isOn = activePlugins.includes(id);
            const Icon = CHART_PLUGIN_ICONS[id] ?? SlidersHorizontal;

            return (
              <ControlButton
                key={id}
                type="button"
                role="menuitemcheckbox"
                aria-checked={isOn}
                onClick={() => onTogglePlugin(id)}
                className={cn(CHART_DROPDOWN_ITEM, isOn && 'bg-primary/10 text-primary')}
              >
                <Icon
                  className="h-3.5 w-3.5 shrink-0"
                  aria-hidden="true"
                />
                <span className="flex-1">{text(label)}</span>
                {isOn && (
                  <span className="text-[10px] text-primary font-medium">
                    {text('ON')}
                  </span>
                )}
              </ControlButton>
            );
          })}
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}

function DrawingOptionToggle({
  icon: Icon,
  label,
  enabled,
  onToggle,
}: {
  icon: LucideIcon;
  label: string;
  enabled: boolean;
  onToggle?: () => void;
}) {
  const text = useTerminalText();
  if (!onToggle) {
    return null;
  }

  return (
    <ControlButton
      type="button"
      role="menuitemcheckbox"
      aria-checked={enabled}
      onClick={onToggle}
      className={cn(CHART_DROPDOWN_ITEM, enabled && 'text-primary')}
    >
      <Icon
        className="h-3.5 w-3.5 shrink-0"
        aria-hidden="true"
      />
      <span className="flex-1">{text(label)}</span>
      {enabled && (
        <span className="text-[10px] text-primary font-medium">{text('ON')}</span>
      )}
    </ControlButton>
  );
}

function DrawingToolsDropdown({
  drawingTool,
  onDrawingTool,
  drawings,
  onClearDrawings,
  magnetMode,
  onCycleMagnet,
  stayInDrawingMode,
  onToggleStayInDrawingMode,
  favorites,
  onToggleFavorite,
}: {
  drawingTool: DrawingTool;
  onDrawingTool: (t: DrawingTool) => void;
  drawings: DrawingLine[];
  onClearDrawings: () => void;
  magnetMode: MagnetMode;
  onCycleMagnet?: () => void;
  stayInDrawingMode: boolean;
  onToggleStayInDrawingMode?: () => void;
  favorites: readonly DrawingTool[];
  onToggleFavorite: (tool: DrawingTool) => void;
}) {
  const text = useTerminalText();
  const toolHint = useToolShortcutHint();
  const [open, setOpen] = useState(false);

  // An inline favourite shows its own active state; the menu trigger covers the rest.
  const isActive =
    drawingTool !== 'none' &&
    (drawingTool === 'measure' || !favorites.includes(drawingTool));

  const handleSelect = (t: DrawingTool) => {
    onDrawingTool(drawingTool === t ? 'none' : t);
    setOpen(false);
  };

  const handleClear = () => {
    onClearDrawings();
    setOpen(false);
  };

  return (
    <Menu.Root
      open={open}
      onOpenChange={setOpen}
    >
      <ToolbarTooltip content={text('Drawing Tools')}>
        <Menu.Trigger asChild>
          <ControlButton
            type="button"
            aria-label={text('Drawing Tools')}
            aria-haspopup="menu"
            aria-expanded={open}
            className={cn(CHART_ICON_CONTROL, isActive && 'bg-primary/10 text-primary')}
          >
            <PenTool
              className="h-[18px] w-[18px]"
              aria-hidden="true"
            />
          </ControlButton>
        </Menu.Trigger>
      </ToolbarTooltip>
      <Menu.Portal>
        <Menu.Content
          aria-label={text('Drawing tools')}
          align="start"
          sideOffset={5}
          className={cn(CHART_DROPDOWN, 'chart-toolbar-menu')}
        >
          {DRAWING_TOOL_GROUPS.map((group) => (
            <div
              key={group.id}
              role="group"
              aria-label={text(group.label)}
              className="mb-1 border-b border-border/60 pb-1"
            >
              <div className="px-2 py-1.5 text-[10px] font-medium text-muted-foreground">
                {text(group.label)}
              </div>
              {group.tools.map(({ tool, icon: Icon, label, shortcut: fixedHint }) => {
                const shortcut = toolHint(tool, fixedHint);

                return (
                  <div
                    key={tool}
                    className="drawing-favorite-row"
                  >
                    <ControlButton
                      type="button"
                      role="menuitemradio"
                      aria-label={text(label)}
                      aria-keyshortcuts={shortcut.aria}
                      aria-checked={drawingTool === tool}
                      onClick={() => handleSelect(tool)}
                      className={cn(
                        CHART_DROPDOWN_ITEM,
                        'min-w-0 flex-1',
                        drawingTool === tool && 'bg-primary/10 text-primary',
                      )}
                    >
                      <Icon
                        className="h-[18px] w-[18px] shrink-0"
                        strokeWidth={1.6}
                        aria-hidden="true"
                      />
                      <span className="flex-1 whitespace-nowrap">{text(label)}</span>
                      {shortcut.label && (
                        <kbd className="text-[10px] text-muted-foreground/60">
                          {shortcut.label}
                        </kbd>
                      )}
                    </ControlButton>
                    <DrawingFavoriteStar
                      label={label}
                      favorite={favorites.includes(tool)}
                      onToggle={() => onToggleFavorite(tool)}
                    />
                  </div>
                );
              })}
            </div>
          ))}

          <div className="my-1 border-t border-border" />
          <DrawingOptionToggle
            icon={Magnet}
            label={text(
              magnetMode === 'strong'
                ? 'Magnet: strong'
                : magnetMode === 'weak'
                  ? 'Magnet: weak'
                  : 'Magnet: off',
            )}
            enabled={magnetMode !== 'none'}
            onToggle={onCycleMagnet}
          />
          <DrawingOptionToggle
            icon={PencilRuler}
            label={text('Stay in drawing mode')}
            enabled={stayInDrawingMode}
            onToggle={onToggleStayInDrawingMode}
          />

          {drawings.length > 0 && (
            <>
              <div className="my-1 border-t border-border" />
              <ControlButton
                type="button"
                role="menuitem"
                onClick={handleClear}
                className={cn(CHART_DROPDOWN_ITEM, 'text-muted-foreground')}
              >
                <Trash2
                  className="h-3.5 w-3.5 shrink-0"
                  aria-hidden="true"
                />
                {text('Clear All')}
              </ControlButton>
            </>
          )}
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}
