# Conventions

Use strict TypeScript and unchecked-index checking in app, tools, and tests. Narrow unknown inputs. Use named exports, descriptive camelCase helpers, PascalCase components, and kebab-case directories. EditorConfig/Prettier enforce UTF-8/LF, 2 spaces, single quotes, semicolons, trailing commas, 90-column preferred width, and one JSX attribute per line. ESLint enforces braces, one variable per declaration, type-only imports, and blank lines before returns/between functions. Put imports at the top; group third-party, local modules/types, and local styles clearly.

Use HeroUI v3 APIs, never v2 examples or Radix/native lookalikes. Import product controls from `shared/ui` or their owning folder; all HeroUI package imports stay in that layer. Every component owns one folder with implementation, types, CSS, and helpers as needed. `shared/ui/index.ts` contains exports only. Common layout/overlay utilities live under `shared/ui/styles`, while component-specific BEM overrides live beside the component. Tailwind 4 utilities and CSS share HeroUI semantic variables. Keep the global stylesheet first in `main.tsx` and declare the CSS layer order before component rules. Use Inter Variable and separate typed dictionaries in `shared/i18n/locales`.

Shared components offer loading/skeleton states where their consumers need them, using the shared HeroUI Skeleton. Supported states must behave, not merely change labels. All controls use the same shared source, including popup theme inheritance.

There is no component preview route (UI Lab was removed 2026-12-03; /ui-lab redirects to /chart) and no save/export of design changes. Application mode, accent/preset, sizing, and language preferences are ordinary user settings and can persist locally. The original ZoneT artwork is preserved; no generated redraw is used.

The loader keeps the interactive, radially faded background grid. Fill its actual cells to form the centered ZoneT logo: background lines, logo fill, and pointer hit testing share one origin, cell size, and 12-degree Y skew. Keep loading/percentage text hidden and actual internal progress accessible. Visual smoothing cannot advance beyond completed tasks. Do not fabricate progress timers or reveal before completion. Handle errors/retry/cancellation and reduced motion. Browser tests assert pending assets prevent early reveal.

Dialog popovers constrain height to available viewport space and scroll their contents; no controls may overflow their surface.

Use shared ScrollArea for owned scrolling layouts and useOverlayScrollbar for existing HeroUI scroll surfaces. Only thumbs accept pointer input; rails stay transparent and pass clicks through without reserving a gutter. Keep native wheel/touch/keyboard behavior and reduced-motion support.

Loader density is code-only DEFAULT_LOADER_COLUMNS (88, range 48–480), with an optional columns prop. No UI/storage setting changes density.

Node 24 is recommended. Use `npm ci` for the lockfile. Tests enforce dependency directions, no raw interactive JSX controls, no Radix/execution code, complete live catalog rendering/skeletons, actual interactions, responsive themes/locale, and loading gates. Production browser tests use Vite preview after a successful build.
