import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent } from '../../hero-interactions.ts';
import { DesktopWindowControls } from '../../../src/features/desktop-shell/components/desktop-window-controls/DesktopWindowControls.tsx';
import { useDesktopTitleBar } from '../../../src/features/desktop-shell/bridge.ts';
import { notifications } from '../../../src/shared/lib/notifications.ts';

type TestWindow = Window & { pywebview?: unknown };

afterEach(() => {
  cleanup();
  delete (window as TestWindow).pywebview;
  vi.restoreAllMocks();
});

function installApi(
  overrides: Record<string, (...args: never[]) => Promise<unknown>> = {},
) {
  const api = {
    settings: vi.fn(async () => true),
    update: vi.fn(async () => true),
    guide: vi.fn(async () => true),
    version: vi.fn(async () => '0.3.0'),
    window_command: vi.fn(async (_name: string) => true),
    window_begin: vi.fn(async (_region: string) => true),
    window_state: vi.fn(async () => ({ framed: true, maximized: false })),
    ...overrides,
  };
  (window as TestWindow).pywebview = { api };

  return api;
}

function TitleBar() {
  return (
    <header
      data-testid="bar"
      {...useDesktopTitleBar()}
    >
      <button type="button">tab</button>
    </header>
  );
}

describe('desktop window controls', () => {
  it('stays out of ordinary browsers and Share links', () => {
    const { container } = render(<DesktopWindowControls />);
    expect(container).toBeEmptyDOMElement();
  });

  it('appears when pywebview becomes ready and drives the app and the window', async () => {
    render(<DesktopWindowControls />);
    expect(screen.queryByRole('toolbar')).toBeNull();
    const api = installApi();
    await act(async () => {
      window.dispatchEvent(new Event('pywebviewready'));
    });
    expect(screen.getByRole('toolbar', { name: 'App controls' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Update' }));
    fireEvent.click(screen.getByRole('button', { name: 'App settings' }));
    fireEvent.click(screen.getByRole('button', { name: 'User guide' }));
    fireEvent.click(screen.getByRole('button', { name: 'Minimize' }));
    fireEvent.click(screen.getByRole('button', { name: 'Maximize' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close window' }));
    await act(async () => {});
    expect(api.update).toHaveBeenCalledOnce();
    expect(api.settings).toHaveBeenCalledOnce();
    expect(api.guide).toHaveBeenCalledOnce();
    expect(api.window_command.mock.calls.map(([name]) => name)).toEqual([
      'minimize',
      'maximize',
      'close',
    ]);
  });

  it('shows restore when maximised and keeps window buttons off without the native frame', async () => {
    installApi({ window_state: async () => ({ framed: true, maximized: true }) });
    const { unmount } = render(<DesktopWindowControls />);
    await act(async () => {});
    expect(screen.getByRole('button', { name: 'Restore down' })).toBeVisible();
    unmount();
    installApi({ window_state: async () => ({ framed: false, maximized: false }) });
    render(<DesktopWindowControls />);
    await act(async () => {});
    expect(screen.queryByRole('button', { name: 'Minimize' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Update' })).toBeVisible();
  });

  it('explains a missing guide instead of failing silently', async () => {
    installApi({ guide: async () => false });
    const error = vi.spyOn(notifications, 'error').mockImplementation(() => '');
    render(<DesktopWindowControls />);
    await act(async () => {});
    fireEvent.click(screen.getByRole('button', { name: 'User guide' }));
    await act(async () => {});
    expect(error).toHaveBeenCalledWith(
      'App controls',
      'The user guide is not installed with this app.',
    );
  });

  it('resizes from the top strip without also starting a window move', async () => {
    const api = installApi();

    function Navbar() {
      return (
        <header {...useDesktopTitleBar()}>
          <DesktopWindowControls />
        </header>
      );
    }

    const { container } = render(<Navbar />);
    await act(async () => {});
    container
      .querySelector('[data-edge="top"]')!
      .dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    expect(api.window_begin.mock.calls).toEqual([['top']]);
  });

  it('turns empty navbar space into a title bar without stealing control clicks', () => {
    const api = installApi();
    render(<TitleBar />);
    const bar = screen.getByTestId('bar');
    bar.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    screen
      .getByRole('button', { name: 'tab' })
      .dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    expect(api.window_begin.mock.calls).toEqual([['caption']]);
    bar.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    expect(api.window_command).toHaveBeenCalledWith('maximize');
  });
});
