import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sessionStore } from '../../../src/features/auth/session.ts';
import {
  resetGlobalDesignAccessCache,
  useGlobalDesignAccess,
} from '../../../src/features/application-design/useGlobalDesignAccess.ts';
import { GlobalDesignSettings } from '../../../src/features/application-design/components/global-design-settings/GlobalDesignSettings.tsx';
import { SETTINGS_TABS } from '../../../src/features/terminal/pages/trading/chart-settings-dialog/settings.ts';

const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('../../../src/features/auth/api.ts', () => ({ accountRequest: request }));

function signIn(id: string) {
  act(() => {
    sessionStore.set({
      user: { id, email: `${id}@example.test` },
      accessToken: 'access',
      refreshToken: 'refresh',
    });
  });
}

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('zonetrading.locale', '"en"');
  resetGlobalDesignAccessCache();
  request.mockReset();
});

afterEach(() => {
  act(() => sessionStore.set(null));
});

describe('global design access', () => {
  it('denies guests without asking Core', () => {
    const { result } = renderHook(() => useGlobalDesignAccess());

    expect(result.current).toBe('denied');
    expect(request).not.toHaveBeenCalled();
  });

  it('uses the owner-scoped live-access grant and caches it per account', async () => {
    request.mockImplementation(async () => ({
      liveAllowed: sessionStore.getSnapshot()?.user.id === 'admin',
    }));
    signIn('admin');
    const { result } = renderHook(() => useGlobalDesignAccess());

    expect(result.current).toBe('unknown');
    await waitFor(() => expect(result.current).toBe('allowed'));
    expect(request).toHaveBeenCalledWith('/trading/session');
    signIn('paper');
    await waitFor(() => expect(result.current).toBe('denied'));
    signIn('admin');
    expect(result.current).toBe('allowed');
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('treats a failed grant check as denied', async () => {
    request.mockRejectedValue(new Error('offline'));
    signIn('offline');
    const { result } = renderHook(() => useGlobalDesignAccess());

    await waitFor(() => expect(result.current).toBe('denied'));
  });

  it('lists a Design tab for the chart settings dialog', () => {
    expect(SETTINGS_TABS.some(({ id }) => id === 'design')).toBe(true);
  });
});

describe('GlobalDesignSettings', () => {
  it('renders nothing for accounts without the grant', async () => {
    request.mockResolvedValue({ liveAllowed: false });
    signIn('paper');
    const { container } = render(<GlobalDesignSettings />);

    await waitFor(() => expect(container).toBeEmptyDOMElement());
  });

  it('sends the current revision and reports revision conflicts', async () => {
    request.mockImplementation(async (path: string) => {
      if (path === '/trading/session') {
        return { liveAllowed: true };
      }
      throw new Error('Revision conflict');
    });
    signIn('admin');
    render(<GlobalDesignSettings />);

    const region = await screen.findByRole('region', { name: 'Global UI sizing' });
    const radius = region.querySelector<HTMLInputElement>('input[type="range"]')!;
    fireEvent.change(radius, { target: { value: '9' } });
    const apply = screen.getByRole('button', { name: 'Apply globally' });
    await waitFor(() => expect(apply).not.toBeDisabled());
    fireEvent.click(apply);

    await waitFor(() =>
      expect(request).toHaveBeenCalledWith('/application/design', {
        method: 'PUT',
        body: JSON.stringify({ revision: 0, document: { radius: 9, fontSize: 14 } }),
      }),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent('Revision conflict');
  });
});
