# Shared HeroUI component architecture

Current update (2026-12-03): the /ui-lab route, its catalog/examples and the AppHeader dock were removed; /ui-lab redirects to /chart. Shared overlay surfaces and Tailwind class overrides remain. The global sizing editor moved to `features/application-design/components/global-design-settings` and appears as the gated Design tab of Chart settings. Paragraphs below that describe the lab are historical. See workspaces.md and overview.md for the active architecture; old sample-only constraints below are historical.

There are 34 implemented shared components/composites in the active catalog. Every entry has a real example and skeleton state. Historical migration inventories do not define the runtime catalog.

## Component ownership

Symbol collection windowing (2026-12-09): `shared/ui/virtual-list` owns a
fixed/variable-row window hook and a reusable ScrollArea-backed VirtualList.
The hook batches scroll/resize reads with requestAnimationFrame, supports
horizontal lists, extra retained indices and scrolling to unmounted keyboard
targets, and cleans up its observer/listener/frame. Its viewport disables smooth
scroll and scroll anchoring so filter resets and keyboard navigation are immediate.
Ctrl+K uses variable slots for section headings; per-pane and quick/ICT search
use VirtualList; matching uses the hook for two independently sorted columns and
bounded SVG paths. The mobile quick-symbol strip uses horizontal windowing.
Watchlist already windows its rows. Large shared Select collections use HeroUI's
Virtualizer/ListLayout, with the same themed popup and overlay scrollbar.
Small Select collections preserve their existing layout.

ScrollArea accepts object or callback viewport refs through useImperativeHandle;
the actual OverlayScrollbars viewport remains the wheel/touch/keyboard scroll
element. Virtualization bounds mounted DOM, not available symbols: the previous
100-result cutoff has been removed from chart searches and per-pane menus.

Each component owns its implementation, types, local styles, and private helpers in one kebab-case folder:

```text
shared/ui/
  button/
    Button.tsx
    types.ts
    button.css
  popover/
    Popover.tsx
    types.ts
    popover.css
  grid-loader/
    GridLoader.tsx
    types.ts
    gridGeometry.ts
    gridBackground.ts
    logoMask.ts
    createLogoAnimation.ts
    grid-loader.css
  appearance-control/
    AppearanceControl.tsx
    appearance-control.css
  ...
  styles/                  Cross-component layout/overlay utilities only
  types.ts                 Common skeleton capability
  index.ts                 Public exports only; no component implementations
```

Brand, ThemeControl, LanguageControl, and SkeletonBlock follow the same folder convention. Controls compose other shared controls through direct imports, avoiding circular barrel dependencies. The real chart lives in `features/chart/components/candle-chart` with its CSS Module.

Editing a component folder changes every consumer, including the lab's own interface. There are no lab-only visual clones or Save/Export design workflows. Skeletons use the shared HeroUI Skeleton wrapper with explicit dimensions; supported disabled/empty/error states retain actual behavior.

## Pages and examples

PreviewWorkbench centers compact controls horizontally and vertically. Fields and larger compositions keep useful widths. ThemeScope passes preview-specific light/dark choices into portal overlays. Popover owns viewport-height constraints and scrolling so Appearance and other dialog contents remain inside their surfaces at large text sizes and on short screens.

ThemeControl, LanguageControl, and AppearanceControl accept `compact` to render their actual shared Select/Popover controls with icon triggers, selected-value tooltips, accessible names, and left-opening overlays. `shared/ui/styles/icon-trigger.css` owns compact trigger sizing/style across links and controls. Shared compact triggers are 36px with 18px icons. Select values/labels use flex alignment and consistent line height for vertical centering. The chart route uses its compact workspace navbar above the migrated TerminalWorkspace. Global symbol search lives in that navbar; timeframe/tools remain in the lower chart toolbar, and individual symbol selectors remain in multi-chart pane headers.

## Appearance, locale, and formatting

Mode priority is valid saved override, then OS preference. System clears the override. Eleven presets, custom RGB accent and vibrant surfaces are personal application preferences, synchronized across tabs with an in-session fallback when storage is blocked. Radius/root text size are global Core configuration, default 6px/14px. The public design store is shared by every route; personal/local overrides cannot resize the application. The Chart settings Design tab (GlobalDesignSettings via `useGlobalDesignAccess`, an owner-scoped cache of `/api/trading/session` liveAllowed) appears only for an authenticated account whose liveAllowed capability is true. Writes require that same server-side grant and a matching revision; drafts retain their base revision so a stale editor cannot silently overwrite another operator. Other visitors refresh on focus, storage invalidation and a 30-second visible-page interval.

Popover and MenuParts use the default dismissable HeroUI overlay behavior. Setting isNonModal disables outside-press dismissal in React Aria; do not reintroduce it without a tested alternative. Nested Select/ColorPicker overlays remain managed by the same overlay stack.

The common popover surface also takes its corner radius from the global --radius token. Domain components may still override it with an explicit Tailwind class. IndicatorSettingsFrame, under terminal/components, composes the shared dialog adapter and controls for ICT and overlay-indicator editors. It owns header dragging, one padding layer, reset/done actions and short-height behavior; each editor owns only its fields and sections. The Visibility tab of every indicator editor (registry/native, ICT modules, legacy ICT and Pine) is the single features/indicators/components/indicator-visibility component: show/all-timeframes switches, a live summary, quick actions (All, None, Current only, This & higher, This & lower) and timeframe chips grouped by unit over the shared 24-value domain, styled with the popup-surface variables. Overlay field columns have consistent sizes, and the numeric field accepts className overrides through cn. IndicatorManager owns responsive catalog/instance row styles rather than scattered utility sizes. ObjectTreePanel and ObjectTreeRow separate panel/row styling, keep visibility/lock controls accessible, and expose stacking/delete through the same shared Popover source on touch and keyboard.

ColorPicker swatches are filled squares at the shared source: trigger, preview and palette swatches have no inner border or inset shadow, only an outside hairline ring. `ControlInput type="color"` renders the swatch-only `.zt-control-color` variant, which resets padding, border and field background left over from native color inputs (with `!important`, so unlayered consumer CSS and Tailwind utilities cannot reintroduce a dark inset) and keeps the swatch square inside the consumer-sized slot. Alpha colors still show HeroUI's light checkerboard beneath the color layer. On phones (≤600px) the active workspace tab is capped at the visible strip width and the strip scrolls horizontally; the workspace sync recovery button uses the compact 26px/6px navbar control size with a 13px icon. `tests/browser/ui-visual-audit.spec.ts` asserts these.

ChartNavbar is the single global symbol-search entry. Its workspace tab strip uses a muted rail and a surface-colored active tab that connects visually to the chart toolbar. WorkspaceTabs owns its CSS. The lower ChartToolbar contains timeframe/tools only; multi-chart headers retain their symbol selectors. PaneIndicators passes the original terminal glyph and compact mode to IndicatorManager, so the main labeled trigger and each pane's icon trigger share one implementation and catalog. ChartLayoutGlyph uses the same rem-based dimensions as adjacent toolbar icons. SymbolSwitcher retains owner-scoped recent symbols and selection logic, opens on the rebindable `app.symbolSearch` shortcut (Mod+K by default) and, when ChartNavbar passes `workspaces`, adds a Workspaces group built by the pure `symbol-search-popup/searchModel.ts` (diacritic-insensitive, open before closed) whose Enter calls `workspace.select` and focuses the tab; SymbolSearchPopup composes the shared Modal/Input/Button/ScrollArea/SkeletonBlock controls with a dedicated localized result/empty/loading layout. Modal width and max-width are both explicit to avoid the default medium size cap. Accent/surface colors blend in OKLab so a neutral surface does not introduce a pink hue.

ChartPaneControls composes the shared horizontal overlay scrollbar and owns one pane-control contract for symbol, timeframe, type, indicators, presets and backtest participation. All controls share height/border/radius and icon geometry. The row may scroll on narrow panes without shrinking its targets; dropdowns and dialogs remain functional.

Authenticated drawings belong to account + symbol rather than workspace. account-drawings/model defines field-aware rebasing, store owns optimistic records and device drafts, sync serializes writes with Core revisions, and useAccountDrawingSync refreshes visible symbols on focus/online/storage invalidation and every three seconds. Independent additions/field edits merge; same-field edits or edit/delete conflicts preserve both versions until the user chooses the remote version or new copies. MT5 charts normalize that identity to server + broker symbol while retaining provider-qualified IDs for market requests and orders. Core merges the old bare/provider symbol sets once into the composite-key table, leaves source documents intact and never re-imports deleted drawings. Guest alias sets merge only inside their current workspace. Template snapshots read the current account view; applying/importing a template adds their drawing copies explicitly. The ordinary workspace save coordinator does not overwrite account drawings.

ICT modules reuse the original pure engine through trusted definitions in terminal/lib/ict/modules.ts. Each definition declares its calculation gates, input groups, lines and style groups. The settings host targets an instance ID, and the renderer prepares independent normalized settings. The gap profile filters duplicate zone fills while retaining raw volume-history requests. A known legacy bundle converts before terminal preference initialization, with source documents archived under pane.extensions.ictBundleSources; this prevents old toolbar flags from recreating the converted bundle. Unknown versions and pane indicator limits remain preserved.

English and Vietnamese are separate `shared/i18n/locales/en.ts` and `vi.ts` files. `types.ts` derives message keys and checks dictionary parity. React Aria receives the selected locale. Component/brand names remain canonical.

EditorConfig, Prettier, and ESLint enforce consistent indentation, line endings, JSX attribute layout, braces, declarations, type imports, and spacing. The global stylesheet is the first import in `main.tsx`; it declares the Tailwind/HeroUI cascade layer order before any local component styles.

## Loading

The same GridLoader is used on every route and in its lab example. It retains the interactive background grid and radial fade. Logo cells are selected from that same grid using the original ZoneT artwork as a mask. Background lines, logo fill, and pointer mapping share one cell size/origin and a 12-degree Y skew; there is no independent horizontal pixel layer. The enlarged 480px desktop logo is centered by visible artwork bounds and scales to fit smaller/shorter viewports including its skewed height. Loading text and percentages remain hidden, with progressbar semantics accessible.

`gridGeometry.ts` owns projection, inverse pointer mapping, cell bounds, and responsive sizing. `logoMask.ts` samples artwork and selects cells on decode/resize/density changes. `gridBackground.ts` caches grid lines and the radial mask at device pixel ratio. `createLogoAnimation.ts` composites this cache, smoothly fills logo cells toward real completed work, and animates hovered cells on the same grid. Density changes rebuild geometry without resetting progress. Reduced motion applies progress/hover directly; resize observers and pointer listeners are disposed with the animation. HTML bootstrap sets only the theme and background; React paints the single actual loader. Appearance changes repaint without restarting progress. Grid lines use muted contrast and a circular screen-space falloff to black in dark mode. Completion fades opacity without an expensive full-screen blur.

Density is defined in logo coordinates: `cellSize = logoSize / columns`. In dark mode, shade the grid cell faces with dark seams instead of bright white hairlines; fade the continuous surface circularly into black. Skip unchanged ResizeObserver dimensions so the current canvas frame is not cleared unnecessarily.

Loader density is code-only: edit `DEFAULT_LOADER_COLUMNS` in `src/shared/ui/grid-loader/config.ts` (default **88**, validated range 48–480). An optional `columns` prop overrides an instance in code. There are no density controls, loader preference store, or browser-storage reads/writes; obsolete `zonetrading.loader` values are ignored. Preview/full-page keep the same logical detail, native-resolution area sampling, proportional gaps, minimum 2x backing resolution, and skipped idle painting. The PNG is sampled at native resolution; a cached summed-area mask integrates each cell footprint, including fractional edges, preserving thin outlines/wicks.

The lab example starts at 100% so the entire artwork is visible for style/detail inspection. Its slider still previews partial fill states. Actual route progress remains task-driven.

Internal work weights remain route module 35, fonts 20, decoded logos 20, view/chart readiness 25. These represent completed work rather than transfer bytes or elapsed time. Fill interpolation cannot exceed completed work. Content stays inert/hidden until completion, then fades/slides in as the loader fades away. Reduced motion, cancellation, error gating, and retry are supported.

## Workspace scrolling

ScrollArea uses OverlayScrollbars with a single shared thumb theme, transparent pointer-inert tracks, draggable handles, and no reserved gutter. Native wheel/touch/keyboard behavior is retained; programmatic scrolling is smooth with reduced-motion support. `useOverlayScrollbar` enhances existing HeroUI scroll surfaces without moving React-owned children. Select/menu/popover/color picker, drawer/modal bodies, and chart details share the same behavior. Native text controls have a transparent thin fallback. ScrollArea is used by product surfaces such as the indicator catalog and symbol search.

## Tooltips

Hints use the shared `Tooltip` (`shared/ui/tooltip`), never the native `title` attribute. `inline` wraps text and labels in a shrinkable inline trigger; whole setting rows use `wrapTrigger` with `zt-tooltip-block`. `ControlButton` and `ControlInput` convert a `title` prop into the shared tooltip and use it as the accessible name when the control has no other. Do not nest a tooltip trigger inside a button or menu item: wrap the interactive element, or drop a hint that only repeats visible text. React Aria's hidden `<select>` keeps an empty `title`, which shows nothing. `tests/browser/no-native-tooltips.spec.ts` fails if the chart page renders a non-empty `title`.
