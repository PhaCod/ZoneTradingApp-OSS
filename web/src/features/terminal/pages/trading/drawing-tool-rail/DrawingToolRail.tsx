import { useTerminalText } from '../../../i18n/useTerminalText.ts';
import {
  Crosshair,
  EyeOff,
  GripVertical,
  LayoutGrid,
  Magnet,
  PenTool,
  Ruler,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { ControlButton } from '../../../../../shared/ui/control-primitives/ControlPrimitives.tsx';
import * as Menu from '../../../../../shared/ui/menu-parts/MenuParts.tsx';
import { Button, Tooltip } from '../../../../../shared/ui/index.ts';
import { useOverlayScrollbar } from '../../../../../shared/ui/scroll-area/useOverlayScrollbar.ts';
import { DrawingFavoriteStar } from '../drawing-favorites/DrawingFavoriteStar.tsx';
import { useFavoriteDrawingTools } from './favorites.ts';
import { useFloatingRailPosition } from './useFloatingRailPosition.ts';
import { useToolShortcutHint } from '../../../../keyboard-shortcuts/index.ts';
import './drawing-tool-rail.css';
import { cn } from '../../../lib/utils.ts';
import type { DrawingIcon } from '../chart-tool-icons/ChartToolIcons.tsx';
import type { DrawingTool, MagnetMode } from '../constants.ts';
import {
  ALL_DRAWING_TOOLS,
  DRAWING_TOOL_GROUPS,
  type DrawingToolMeta,
} from '../drawingToolCatalog.ts';

export type DrawingToolRailBounds = {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
};

type RailPlacement = 'top' | 'bottom' | 'left' | 'right';

function getRailPlacement(
  orientation: 'vertical' | 'horizontal',
  dock: 'left' | 'right' | 'top' | 'bottom',
): RailPlacement {
  return orientation === 'horizontal'
    ? dock === 'bottom'
      ? 'top'
      : 'bottom'
    : dock === 'right'
      ? 'left'
      : 'right';
}

/** Keep custom menu/drag buttons as the actual interactive elements. */
function RailControlTooltip({
  content,
  placement,
  children,
}: {
  content: string;
  placement: RailPlacement;
  children: ReactNode;
}) {
  return (
    <Tooltip
      content={content}
      placement={placement}
      delay={180}
      closeDelay={0}
      offset={6}
      wrapTrigger
      triggerClassName="drawing-tool-rail__tooltip-trigger"
    >
      {children}
    </Tooltip>
  );
}

function RailButton({
  icon: Icon,
  title,
  active,
  placement,
  onClick,
}: {
  icon: DrawingIcon;
  title: string;
  active?: boolean;
  placement: RailPlacement;
  onClick: () => void;
}) {
  return (
    <Tooltip
      content={title}
      placement={placement}
      delay={180}
      closeDelay={0}
      offset={6}
    >
      <Button
        type="button"
        variant="ghost"
        isIconOnly
        aria-label={title}
        aria-pressed={active}
        className="drawing-tool-rail__button"
        onPress={onClick}
      >
        <Icon
          className="drawing-tool-rail__icon"
          strokeWidth={1.7}
          aria-hidden="true"
        />
      </Button>
    </Tooltip>
  );
}

interface RailMenuSection {
  label?: string;
  tools: DrawingToolMeta[];
  /** Favorites already shown inline; they do not mark the trigger active. */
  pinned?: boolean;
}

function RailGroup({
  label,
  icon: GroupIcon,
  sections,
  activeTool,
  orientation,
  dock,
  open,
  favorites,
  onToggle,
  onSelect,
  onToggleFavorite,
}: {
  label: string;
  icon: DrawingIcon;
  sections: RailMenuSection[];
  activeTool: DrawingTool;
  orientation: 'vertical' | 'horizontal';
  dock: 'left' | 'right' | 'top' | 'bottom';
  open: boolean;
  favorites: readonly DrawingTool[];
  onToggle: () => void;
  onSelect: (t: DrawingTool) => void;
  onToggleFavorite: (t: DrawingTool) => void;
}) {
  const text = useTerminalText();
  const toolHint = useToolShortcutHint();
  const activeMeta = sections
    .filter((section) => !section.pinned)
    .flatMap((section) => section.tools)
    .find((t) => t.tool === activeTool);
  const Icon = activeMeta?.icon ?? GroupIcon;

  return (
    <Menu.Root
      open={open}
      onOpenChange={(next) => {
        if (next !== open) {
          onToggle();
        }
      }}
    >
      <RailControlTooltip
        content={text(label)}
        placement={getRailPlacement(orientation, dock)}
      >
        <Menu.Trigger asChild>
          <ControlButton
            type="button"
            aria-label={text(label)}
            aria-haspopup="menu"
            aria-expanded={open}
            data-active={Boolean(activeMeta) || open}
            className="drawing-tool-rail__button drawing-tool-rail__button--group"
          >
            <Icon
              className="drawing-tool-rail__icon"
              strokeWidth={1.7}
              aria-hidden="true"
            />
          </ControlButton>
        </Menu.Trigger>
      </RailControlTooltip>
      {open && (
        <Menu.Content
          aria-label={text(label)}
          side={getRailPlacement(orientation, dock)}
          className="drawing-tool-rail-menu"
        >
          {sections.map((section, index) => (
            <div
              key={section.label ?? index}
              role="group"
              aria-label={section.label ? text(section.label) : undefined}
              className="drawing-tool-rail-menu__section"
            >
              {section.label && (
                <div
                  aria-hidden="true"
                  className="drawing-tool-rail-menu__heading"
                >
                  {text(section.label)}
                </div>
              )}
              {section.tools.map((t) => {
                const favorite = favorites.includes(t.tool);
                const shortcut = toolHint(t.tool, t.shortcut);

                return (
                  <div
                    key={t.tool}
                    className="drawing-favorite-row"
                  >
                    <ControlButton
                      type="button"
                      role="menuitemradio"
                      aria-label={text(t.label)}
                      aria-keyshortcuts={shortcut.aria}
                      aria-checked={activeTool === t.tool}
                      onClick={() => onSelect(t.tool)}
                      className="drawing-tool-rail-menu__item"
                    >
                      <t.icon
                        className="drawing-tool-rail-menu__icon"
                        strokeWidth={1.7}
                        aria-hidden="true"
                      />
                      <span className="drawing-tool-rail-menu__label">
                        {text(t.label)}
                      </span>
                      {shortcut.label && (
                        <kbd
                          aria-hidden="true"
                          className="drawing-tool-rail-menu__shortcut"
                        >
                          {shortcut.label}
                        </kbd>
                      )}
                    </ControlButton>
                    <DrawingFavoriteStar
                      label={t.label}
                      favorite={favorite}
                      onToggle={() => onToggleFavorite(t.tool)}
                    />
                  </div>
                );
              })}
            </div>
          ))}
        </Menu.Content>
      )}
    </Menu.Root>
  );
}

function RailSeparator({ orientation }: { orientation: 'vertical' | 'horizontal' }) {
  return (
    <div
      role="separator"
      aria-orientation={orientation === 'horizontal' ? 'vertical' : 'horizontal'}
      className="drawing-tool-rail__separator"
    />
  );
}

export function DrawingToolRail({
  drawingTool,
  onDrawingTool,
  orientation = 'vertical',
  stick = false,
  grouped = true,
  dock = 'left',
  onBoundsChange,
  multipleChartsLayout = false,
  accessory,
  magnetMode = 'none',
  onCycleMagnet,
  positionStorageKey,
}: {
  drawingTool: DrawingTool;
  onDrawingTool: (t: DrawingTool) => void;
  orientation?: 'vertical' | 'horizontal';
  stick?: boolean;
  grouped?: boolean;
  dock?: 'left' | 'right' | 'top' | 'bottom';
  onBoundsChange?: (bounds: DrawingToolRailBounds | null) => void;
  multipleChartsLayout?: boolean;
  accessory?: ReactNode;
  magnetMode?: MagnetMode;
  onCycleMagnet?: () => void;
  positionStorageKey?: string;
}) {
  const scrollbar = useOverlayScrollbar(orientation);
  const [openGroup, setOpenGroup] = useState<string | null>(null);
  const [hidden, setHidden] = useState(false);
  const [autoGroupedCount, setAutoGroupedCount] = useState(0);
  const [layoutRevision, setLayoutRevision] = useState(0);
  const ref = useRef<HTMLElement | null>(null);
  const layoutKeyRef = useRef('');
  const text = useTerminalText();
  const { favorites, toggle: toggleFavorite } = useFavoriteDrawingTools();
  // Floating rail: favorites stay inline, everything else shares one menu.
  const floating = !stick;
  const drag = useFloatingRailPosition(
    ref,
    stick,
    `${orientation}:${dock}:${grouped}:${hidden}:${layoutRevision}`,
    positionStorageKey,
  );
  const attachRail = useCallback(
    (element: HTMLDivElement | null) => {
      ref.current = element;
      scrollbar(element);
    },
    [scrollbar],
  );

  useEffect(() => setOpenGroup(null), [grouped, stick, dock, orientation]);
  useEffect(() => {
    const parent = ref.current?.parentElement;
    if (!parent || typeof ResizeObserver === 'undefined') {
      return;
    }
    let width = parent.clientWidth;
    let height = parent.clientHeight;
    const observer = new ResizeObserver(() => {
      if (width === parent.clientWidth && height === parent.clientHeight) {
        return;
      }
      width = parent.clientWidth;
      height = parent.clientHeight;
      setLayoutRevision((revision) => revision + 1);
    });
    observer.observe(parent);

    return () => observer.disconnect();
  }, [hidden]);

  const layoutKey = `${layoutRevision}:${orientation}:${stick}:${dock}:${grouped}:${Boolean(accessory)}`;
  useLayoutEffect(() => {
    if (layoutKeyRef.current !== layoutKey) {
      layoutKeyRef.current = layoutKey;
      if (autoGroupedCount > 0) {
        setAutoGroupedCount(0);

        return;
      }
    }
    if (hidden || grouped || floating) {
      return;
    }
    const rail = ref.current;
    if (!rail) {
      return;
    }
    const overflowing =
      orientation === 'horizontal'
        ? rail.scrollWidth > rail.clientWidth + 1
        : rail.scrollHeight > rail.clientHeight + 1;
    if (overflowing && autoGroupedCount < DRAWING_TOOL_GROUPS.length) {
      setAutoGroupedCount((count) => count + 1);
    }
  }, [autoGroupedCount, floating, grouped, hidden, layoutKey, orientation]);

  const select = (t: DrawingTool) => {
    onDrawingTool(drawingTool === t ? 'none' : t);
    setOpenGroup(null);
  };

  const hide = () => {
    setOpenGroup(null);
    setHidden(true);
  };

  const dockClass =
    dock === 'right'
      ? 'right-0 top-0 bottom-0 h-auto'
      : dock === 'top'
        ? 'left-0 right-0 top-0 w-auto'
        : dock === 'bottom'
          ? 'left-0 right-0 bottom-0 w-auto'
          : 'left-0 top-0 bottom-0 h-auto';
  const positionClass = stick ? dockClass : 'left-1 top-1';
  const tooltipPlacement = getRailPlacement(orientation, stick ? dock : 'left');
  const dragStyle = drag.style;
  const positionKey = `${dragStyle?.left ?? ''}:${dragStyle?.top ?? ''}`;
  const restorePositionClass = !stick
    ? 'left-1 top-1'
    : dock === 'right'
      ? 'right-1 top-1'
      : dock === 'bottom'
        ? 'left-1 bottom-1'
        : 'left-1 top-1';

  useLayoutEffect(() => {
    if (hidden) {
      onBoundsChange?.(null);

      return;
    }
    const rail = ref.current;
    const parent = rail?.parentElement;
    if (!rail || !parent || !onBoundsChange) {
      return;
    }
    const measureBounds = () => {
      const railRect = rail.getBoundingClientRect();
      const parentRect = parent.getBoundingClientRect();
      onBoundsChange({
        left: railRect.left - parentRect.left,
        top: railRect.top - parentRect.top,
        right: parentRect.right - railRect.right,
        bottom: parentRect.bottom - railRect.bottom,
        width: railRect.width,
        height: railRect.height,
      });
    };
    measureBounds();
    const observer = new ResizeObserver(measureBounds);
    observer.observe(rail);
    observer.observe(parent);

    return () => observer.disconnect();
  }, [dock, grouped, hidden, onBoundsChange, orientation, positionKey, stick]);

  useEffect(() => () => onBoundsChange?.(null), [onBoundsChange]);

  // Collapsed: a small restorable button where the rail was last positioned.
  if (hidden) {
    return (
      <div
        ref={(element) => {
          ref.current = element;
        }}
        style={dragStyle}
        className={cn(
          'absolute z-40 drawing-tool-rail__restore-anchor',
          restorePositionClass,
        )}
      >
        <RailControlTooltip
          content="Show drawing tools"
          placement={tooltipPlacement}
        >
          <ControlButton
            type="button"
            aria-label="Show drawing tools"
            onClick={() => setHidden(false)}
            className="drawing-tool-rail__restore"
          >
            <PenTool
              size={15}
              strokeWidth={1.7}
              aria-hidden="true"
            />
          </ControlButton>
        </RailControlTooltip>
      </div>
    );
  }

  return (
    <div
      ref={attachRail}
      style={dragStyle}
      className={cn('drawing-toolbar drawing-tool-rail', positionClass)}
      role="toolbar"
      aria-label="Drawing toolbar"
      aria-orientation={orientation}
      data-docked={stick}
      data-dock={dock}
      data-multiple-charts={multipleChartsLayout}
      data-wrap={Boolean(accessory && orientation === 'horizontal' && grouped)}
    >
      <div
        className={cn(
          'drawing-tool-rail__content',
          accessory &&
            orientation === 'horizontal' &&
            grouped &&
            'drawing-tool-rail__content--wrap',
        )}
      >
        {!stick && (
          <RailControlTooltip
            content="Drag to move"
            placement={tooltipPlacement}
          >
            <ControlButton
              onPointerDown={drag.onPointerDown}
              onKeyDown={drag.onKeyDown}
              aria-label="Move drawing toolbar"
              aria-description="Drag or use arrow keys to move. Hold Shift for precise movement."
              type="button"
              className="drawing-tool-rail__grip"
            >
              <GripVertical
                size={13}
                strokeWidth={1.7}
                aria-hidden="true"
              />
            </ControlButton>
          </RailControlTooltip>
        )}
        <RailButton
          placement={tooltipPlacement}
          icon={Crosshair}
          title="Cursor"
          active={drawingTool === 'none'}
          onClick={() => {
            onDrawingTool('none');
            setOpenGroup(null);
          }}
        />
        {floating ? (
          <>
            <RailSeparator orientation={orientation} />
            {favorites.length > 0 && (
              <div
                role="group"
                aria-label={text('Favorites')}
                className="drawing-tool-rail__group"
              >
                {ALL_DRAWING_TOOLS.filter(
                  (t) => t.tool !== 'measure' && favorites.includes(t.tool),
                ).map((t) => (
                  <RailButton
                    placement={tooltipPlacement}
                    key={t.tool}
                    icon={t.icon}
                    title={text(t.label)}
                    active={drawingTool === t.tool}
                    onClick={() => select(t.tool)}
                  />
                ))}
              </div>
            )}
            <RailGroup
              label="All drawing tools"
              icon={LayoutGrid}
              sections={[
                {
                  label: 'Favorites',
                  pinned: true,
                  tools: ALL_DRAWING_TOOLS.filter((t) => favorites.includes(t.tool)),
                },
                ...DRAWING_TOOL_GROUPS.map((g) => ({
                  label: g.label,
                  tools: g.tools.filter((t) => !favorites.includes(t.tool)),
                })),
              ].filter((section) => section.tools.length > 0)}
              activeTool={drawingTool}
              orientation={orientation}
              dock="left"
              open={openGroup === 'all'}
              favorites={favorites}
              onToggle={() => setOpenGroup((o) => (o === 'all' ? null : 'all'))}
              onSelect={select}
              onToggleFavorite={toggleFavorite}
            />
            <RailSeparator orientation={orientation} />
          </>
        ) : (
          <>
            {!grouped && <RailSeparator orientation={orientation} />}
            {DRAWING_TOOL_GROUPS.map((g, index) => {
              const autoGrouped =
                !grouped && index >= DRAWING_TOOL_GROUPS.length - autoGroupedCount;
              if (grouped || autoGrouped || g.alwaysGrouped) {
                return (
                  <div
                    key={g.id}
                    data-auto-grouped={autoGrouped || undefined}
                  >
                    <RailGroup
                      label={g.label}
                      icon={g.icon}
                      sections={[{ tools: g.tools }]}
                      activeTool={drawingTool}
                      orientation={orientation}
                      dock={dock}
                      open={openGroup === g.id}
                      favorites={favorites}
                      onToggle={() => setOpenGroup((o) => (o === g.id ? null : g.id))}
                      onSelect={select}
                      onToggleFavorite={toggleFavorite}
                    />
                  </div>
                );
              }

              return (
                <div
                  key={g.id}
                  className="drawing-tool-rail__group"
                >
                  <div
                    role="group"
                    aria-label={g.label}
                    className="drawing-tool-rail__group"
                  >
                    {g.tools
                      .filter((t) => t.tool !== 'measure')
                      .map((t) => (
                        <RailButton
                          placement={tooltipPlacement}
                          key={t.tool}
                          icon={t.icon}
                          title={t.label}
                          active={drawingTool === t.tool}
                          onClick={() => select(t.tool)}
                        />
                      ))}
                  </div>
                  <RailSeparator orientation={orientation} />
                </div>
              );
            })}
            {grouped && <RailSeparator orientation={orientation} />}
          </>
        )}
        <RailButton
          placement={tooltipPlacement}
          icon={Ruler}
          title="Measure (Shift + drag)"
          active={drawingTool === 'measure'}
          onClick={() => select('measure')}
        />
        {onCycleMagnet && (
          <RailButton
            placement={tooltipPlacement}
            icon={Magnet}
            title={`Magnet: ${magnetMode === 'none' ? 'off' : magnetMode}`}
            active={magnetMode !== 'none'}
            onClick={() => {
              onCycleMagnet();
              setOpenGroup(null);
            }}
          />
        )}
        {accessory && (
          <>
            <RailSeparator orientation={orientation} />
            {accessory}
          </>
        )}
        <RailButton
          placement={tooltipPlacement}
          icon={EyeOff}
          title="Hide toolbar"
          onClick={hide}
        />
      </div>
    </div>
  );
}
