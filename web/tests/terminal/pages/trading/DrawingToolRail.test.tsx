import { userEvent } from '../../../hero-interactions.ts';
import { render, screen, waitFor, within } from '@testing-library/react';

import { useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { DrawingToolRail } from '../../../../src/features/terminal/pages/trading/drawing-tool-rail/DrawingToolRail.tsx';
import { ELLIOTT_PATTERNS } from '../../../../src/features/terminal/lib/chart-plugins/drawing-tools/elliott.ts';
import type { MagnetMode } from '../../../../src/features/terminal/pages/trading/constants.ts';
import { DRAWING_TOOL_GROUPS } from '../../../../src/features/terminal/pages/trading/drawingToolCatalog.ts';

const INLINE_GROUPS = DRAWING_TOOL_GROUPS.filter((group) => !group.alwaysGrouped);
const MENU_GROUPS = DRAWING_TOOL_GROUPS.filter((group) => group.alwaysGrouped);

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});
it('cycles Magnet off/weak/strong without disarming the active drawing tool', async () => {
  const user = userEvent.setup();
  const select = vi.fn();

  function Harness() {
    const [mode, setMode] = useState<MagnetMode>('none');

    return (
      <DrawingToolRail
        drawingTool="trendline"
        onDrawingTool={select}
        stick
        magnetMode={mode}
        onCycleMagnet={() =>
          setMode((value) =>
            value === 'none' ? 'weak' : value === 'weak' ? 'strong' : 'none',
          )
        }
      />
    );
  }

  render(<Harness />);
  await user.click(screen.getByRole('button', { name: 'Magnet: off' }));
  expect(screen.getByRole('button', { name: 'Magnet: weak' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await user.click(screen.getByRole('button', { name: 'Magnet: weak' }));
  expect(screen.getByRole('button', { name: 'Magnet: strong' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await user.click(screen.getByRole('button', { name: 'Magnet: strong' }));
  expect(screen.getByRole('button', { name: 'Magnet: off' })).toHaveAttribute(
    'aria-pressed',
    'false',
  );
  expect(select).not.toHaveBeenCalled();
});
it('keeps Head and Shoulders in Patterns in both grouped and expanded toolbars', async () => {
  const user = userEvent.setup();
  const select = vi.fn();
  const view = render(
    <DrawingToolRail
      drawingTool="none"
      onDrawingTool={select}
      stick
    />,
  );
  await user.click(screen.getByRole('button', { name: 'Patterns' }));
  await user.click(screen.getByRole('menuitemradio', { name: 'Head and Shoulders' }));
  expect(select).toHaveBeenLastCalledWith('head-and-shoulders');
  view.rerender(
    <DrawingToolRail
      drawingTool="head-and-shoulders"
      onDrawingTool={select}
      stick
      grouped={false}
    />,
  );
  await user.click(screen.getByRole('button', { name: 'Patterns' }));
  expect(screen.getByRole('menuitemradio', { name: 'Head and Shoulders' })).toBeChecked();
});
it('exposes the harmonic patterns and every Elliott structure in one menu', async () => {
  const user = userEvent.setup();
  const select = vi.fn();
  render(
    <DrawingToolRail
      drawingTool="none"
      onDrawingTool={select}
      stick
    />,
  );
  for (const [pattern, meta] of Object.entries(ELLIOTT_PATTERNS)) {
    await user.click(screen.getByRole('button', { name: 'Patterns' }));
    expect(
      screen.getByRole('menuitemradio', { name: 'XABCD Pattern' }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('menuitemradio', { name: meta.label }));
    expect(select).toHaveBeenLastCalledWith('elliott-' + pattern);
  }
});

it('shows each tool once in expanded mode, selects directly, and restores category dropdowns', async () => {
  const user = userEvent.setup();
  const select = vi.fn();
  const mounted = render(
    <DrawingToolRail
      drawingTool="none"
      onDrawingTool={select}
      stick
      grouped={false}
    />,
  );
  const toolbar = screen.getByRole('toolbar', { name: 'Drawing toolbar' });
  for (const group of INLINE_GROUPS) {
    expect(within(toolbar).getByRole('group', { name: group.label })).toBeInTheDocument();
  }
  expect(within(toolbar).getAllByRole('separator')).toHaveLength(
    INLINE_GROUPS.length + 1,
  );
  expect(within(toolbar).getAllByRole('button', { name: /Measure/ })).toHaveLength(1);
  expect(toolbar.querySelectorAll('[aria-haspopup="menu"]')).toHaveLength(
    MENU_GROUPS.length,
  );
  expect(within(toolbar).getByRole('button', { name: 'Patterns' })).toHaveAttribute(
    'aria-expanded',
    'false',
  );
  expect(
    within(toolbar).queryByRole('button', { name: /Elliott Impulse/ }),
  ).not.toBeInTheDocument();
  await user.click(within(toolbar).getByRole('button', { name: 'Patterns' }));
  await user.click(
    screen.getByRole('menuitemradio', { name: ELLIOTT_PATTERNS.impulse.label }),
  );
  expect(select).toHaveBeenLastCalledWith('elliott-impulse');
  await user.click(within(toolbar).getByRole('button', { name: 'Rectangle' }));
  expect(select).toHaveBeenLastCalledWith('rectangle');
  mounted.rerender(
    <DrawingToolRail
      drawingTool="rectangle"
      onDrawingTool={select}
      stick
      grouped
    />,
  );
  await user.click(within(toolbar).getByRole('button', { name: 'Geometric shapes' }));
  expect(screen.getByRole('menuitemradio', { name: 'Rectangle' })).toBeChecked();
  mounted.rerender(
    <DrawingToolRail
      drawingTool="rectangle"
      onDrawingTool={select}
      stick
      grouped={false}
    />,
  );
  expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  await user.click(within(toolbar).getByRole('button', { name: 'Rectangle' }));
  expect(select).toHaveBeenLastCalledWith('none');
});

it.each(['horizontal', 'vertical'] as const)(
  'auto-groups overflow from the far end of a %s rail',
  async (orientation) => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.getAttribute('aria-label') === 'Drawing toolbar' ? 250 : 0;
    });
    vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this.getAttribute('aria-label') !== 'Drawing toolbar') {
        return 0;
      }

      return 500 - this.querySelectorAll('[data-auto-grouped]').length * 100;
    });
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.getAttribute('aria-label') === 'Drawing toolbar' ? 250 : 0;
    });
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this.getAttribute('aria-label') !== 'Drawing toolbar') {
        return 0;
      }

      return 500 - this.querySelectorAll('[data-auto-grouped]').length * 100;
    });

    render(
      <DrawingToolRail
        drawingTool="none"
        onDrawingTool={vi.fn()}
        stick
        dock={orientation === 'vertical' ? 'left' : 'bottom'}
        grouped={false}
        orientation={orientation}
      />,
    );

    // Three overflow steps collapse the last three groups (some already menus).
    const expected = DRAWING_TOOL_GROUPS.filter(
      (group, index) => group.alwaysGrouped || index >= DRAWING_TOOL_GROUPS.length - 3,
    ).map((group) => group.label);
    const toolbar = screen.getByRole('toolbar', { name: 'Drawing toolbar' });
    await waitFor(() => {
      expect(
        within(toolbar)
          .getAllByRole('button')
          .filter((button) => button.hasAttribute('aria-haspopup'))
          .map((button) => button.getAttribute('aria-label')),
      ).toEqual(expected);
    });
  },
);

it('floating rail keeps favorites inline and folds every other tool into one menu', async () => {
  const user = userEvent.setup();
  const select = vi.fn();
  render(
    <DrawingToolRail
      drawingTool="none"
      onDrawingTool={select}
    />,
  );
  const toolbar = screen.getByRole('toolbar', { name: 'Drawing toolbar' });
  const menus = () =>
    within(toolbar)
      .getAllByRole('button')
      .filter((button) => button.hasAttribute('aria-haspopup'))
      .map((button) => button.getAttribute('aria-label'));
  expect(menus()).toEqual(['All drawing tools']);
  expect(within(toolbar).queryByRole('group', { name: 'Favorites' })).toBeNull();

  await user.click(within(toolbar).getByRole('button', { name: 'All drawing tools' }));
  const menu = screen.getByRole('dialog', { name: 'All drawing tools' });
  for (const group of DRAWING_TOOL_GROUPS) {
    expect(within(menu).getByRole('group', { name: group.label })).toBeInTheDocument();
  }
  await user.click(
    within(menu).getByRole('menuitemcheckbox', { name: 'Favorite: Rectangle' }),
  );
  await user.click(
    within(menu).getByRole('menuitemcheckbox', { name: 'Favorite: Pitchfork' }),
  );

  // The open popover hides the rail from the accessibility tree.
  await user.keyboard('{Escape}');
  const favorites = await within(toolbar).findByRole('group', { name: 'Favorites' });
  expect(
    within(favorites)
      .getAllByRole('button')
      .map((button) => button.getAttribute('aria-label')),
  ).toEqual(['Pitchfork', 'Rectangle']);
  expect(menus()).toEqual(['All drawing tools']);
  await user.click(within(favorites).getByRole('button', { name: 'Pitchfork' }));
  expect(select).toHaveBeenLastCalledWith('pitchfork');

  await user.click(within(toolbar).getByRole('button', { name: 'All drawing tools' }));
  const reopened = screen.getByRole('dialog', { name: 'All drawing tools' });
  const pinned = within(reopened).getByRole('group', { name: 'Favorites' });
  expect(
    within(pinned).getByRole('menuitemcheckbox', { name: 'Favorite: Rectangle' }),
  ).toBeChecked();
  expect(
    within(within(reopened).getByRole('group', { name: 'Geometric shapes' })).queryByRole(
      'menuitemradio',
      { name: 'Rectangle' },
    ),
  ).toBeNull();
  await user.click(
    within(pinned).getByRole('menuitemcheckbox', { name: 'Favorite: Rectangle' }),
  );
  await user.keyboard('{Escape}');
  await waitFor(() =>
    expect(within(toolbar).getByRole('group', { name: 'Favorites' })).toBeInTheDocument(),
  );
  expect(within(toolbar).queryByRole('button', { name: 'Rectangle' })).toBeNull();
  expect(within(toolbar).getByRole('button', { name: 'Pitchfork' })).toBeInTheDocument();
});
