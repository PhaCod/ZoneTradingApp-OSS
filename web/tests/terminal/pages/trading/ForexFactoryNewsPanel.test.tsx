import { fireEvent, userEvent } from '../../../hero-interactions.ts';
import { act, render, screen, waitFor } from '@testing-library/react';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ForexFactoryNewsPanel } from '../../../../src/features/terminal/pages/trading/forex-factory-news-panel/ForexFactoryNewsPanel.tsx';
import { clearForexFactoryCalendarCache } from '../../../../src/features/terminal/services/forexFactoryCalendar.ts';
import { useI18n } from '../../../../src/shared/i18n/useI18n.ts';

describe('ForexFactoryNewsPanel filters', () => {
  beforeEach(() => clearForexFactoryCalendarCache());
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('closes the impact menu when clicking outside and has no shadow', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => [],
      }),
    );
    const user = userEvent.setup();
    render(<ForexFactoryNewsPanel symbol="EURUSD" />);

    await user.click(screen.getByRole('button', { name: 'Filter' }));
    await user.click(screen.getByRole('button', { name: 'All impact' }));
    const menu = screen.getByRole('menu', { name: 'Impact filter' });
    expect(menu).toBeVisible();
    expect(menu).not.toHaveClass('shadow-lg');

    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('menu', { name: 'Impact filter' })).not.toBeInTheDocument();
  });

  it('closes the impact menu with Escape', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => [],
      }),
    );
    const user = userEvent.setup();
    render(<ForexFactoryNewsPanel />);

    await user.click(screen.getByRole('button', { name: 'Filter' }));
    await user.click(screen.getByRole('button', { name: 'All impact' }));
    fireEvent.keyDown(document, { key: 'Escape' });

    expect(screen.queryByRole('menu', { name: 'Impact filter' })).not.toBeInTheDocument();
  });

  it('keeps filter controls usable and closes on outside chart presses even when propagation stops', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => [] }));
    const user = userEvent.setup();
    render(
      <>
        <ForexFactoryNewsPanel />
        <button onPointerDown={(event) => event.stopPropagation()}>Chart</button>
      </>,
    );
    const filter = screen.getByRole('button', { name: 'Filter' });
    await user.click(filter);
    await user.click(screen.getByRole('button', { name: 'EUR' }));
    await user.click(screen.getByRole('button', { name: 'Date range' }));
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-11-06' } });
    expect(filter).toHaveAttribute('aria-expanded', 'true');
    await user.click(screen.getByRole('button', { name: 'All impact' }));
    await user.click(screen.getByRole('button', { name: 'Chart' }));
    expect(filter).toHaveAttribute('aria-expanded', 'false');
    expect(
      screen.queryByRole('group', { name: 'News date range' }),
    ).not.toBeInTheDocument();
    await user.click(filter);
    expect(screen.queryByRole('menu', { name: 'Impact filter' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('From')).toHaveValue('2026-11-06');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(filter).toHaveAttribute('aria-expanded', 'false');
    await user.click(filter);
    await user.click(filter);
    expect(filter).toHaveAttribute('aria-expanded', 'false');
  });

  it('renders date filters edge-to-edge as connected equal-width buttons', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => [],
      }),
    );
    const user = userEvent.setup();
    render(<ForexFactoryNewsPanel />);
    await user.click(screen.getByRole('button', { name: 'Filter' }));

    // Layout lives in forex-factory-news-panel.css (.news-date-tabs/.news-date-tab).
    const dateGroup = screen.getByRole('group', { name: 'News date range' });
    expect(dateGroup).toHaveClass('news-date-tabs');
    const buttons = screen
      .getAllByRole('button')
      .filter((button) =>
        ['today', 'tomorrow', 'week', 'Date range'].includes(button.textContent ?? ''),
      );
    expect(buttons).toHaveLength(4);
    for (const button of buttons) {
      expect(button).toHaveClass('news-date-tab');
      expect(button.parentElement).toBe(dateGroup);
    }
  });
});

describe('ForexFactoryNewsPanel date requests', () => {
  beforeEach(() => {
    clearForexFactoryCalendarCache();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-08T12:00:00Z'));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });
  const event = (title: string, date: string) => ({
    title,
    country: 'USD',
    date,
    impact: 'High',
  });
  const fromTime = (url: string) =>
    Number(new URL(url, 'https://opencharts.test').searchParams.get('from'));
  const selectRange = async (from: string, to: string) => {
    fireEvent.click(screen.getByRole('button', { name: 'Filter' }));
    fireEvent.click(screen.getByRole('button', { name: 'Date range' }));
    fireEvent.change(screen.getByLabelText('From'), { target: { value: from } });
    fireEvent.change(screen.getByLabelText('To'), { target: { value: to } });
  };
  it('fetches the new week instead of filtering the current-week cache', async () => {
    const fetcher = vi.fn(async (url: string) => ({
      ok: true,
      json: async () =>
        fromTime(url) >= new Date('2026-11-16T00:00:00').getTime()
          ? [event('New week CPI', '2026-11-17T12:00:00Z')]
          : [event('This week CPI', '2026-11-10T12:00:00Z')],
    }));
    vi.stubGlobal('fetch', fetcher);
    render(<ForexFactoryNewsPanel />);
    await screen.findByText('This week CPI');
    await selectRange('2026-11-16', '2026-11-20');
    expect(await screen.findByText('New week CPI')).toBeVisible();
    expect(screen.queryByText('This week CPI')).not.toBeInTheDocument();
    const url = new URL(fetcher.mock.calls.at(-1)![0], 'https://opencharts.test');
    expect(Number(url.searchParams.get('from'))).toBe(
      new Date('2026-11-16T00:00:00').getTime(),
    );
    expect(Number(url.searchParams.get('to'))).toBe(
      new Date('2026-11-21T00:00:00').getTime(),
    );
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('ignores an older response after changing the range again', async () => {
    let finish!: (value: unknown) => void;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => ({
        ok: true,
        json: () =>
          fromTime(url) === new Date('2026-11-16T00:00:00').getTime()
            ? new Promise((resolve) => {
                finish = resolve;
              })
            : Promise.resolve([event('Newest plan', '2026-11-24T12:00:00Z')]),
      })),
    );
    render(<ForexFactoryNewsPanel />);
    await waitFor(() =>
      expect(
        screen.queryByRole('status', { name: 'Loading Forex Factory calendar...' }),
      ).toBeNull(),
    );
    await selectRange('2026-11-16', '2026-11-20');
    await waitFor(() => expect(finish).toBeTypeOf('function'));
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-11-23' } });
    fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-11-27' } });
    await screen.findByText('Newest plan');
    await act(async () => finish([event('Old request', '2026-11-24T14:00:00Z')]));
    expect(screen.queryByText('Old request')).toBeNull();
    expect(screen.getByText('Newest plan')).toBeVisible();
  });
  it('refreshes the selected dates and retains currency and impact filters', async () => {
    let updated = false;
    const fetcher = vi.fn(async () => ({
      ok: true,
      json: async () => [
        event(updated ? 'Updated release' : 'Initial release', '2026-11-17T12:00:00Z'),
      ],
    }));
    vi.stubGlobal('fetch', fetcher);
    render(<ForexFactoryNewsPanel />);
    await waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
    await selectRange('2026-11-16', '2026-11-20');
    await screen.findByText('Initial release');
    fireEvent.click(screen.getByRole('button', { name: /^USD$/ }));
    fireEvent.click(screen.getByRole('button', { name: 'All impact' }));
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'All impact' }));
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: /^High$/ }));
    updated = true;
    await userEvent.click(
      screen.getByRole('button', { name: 'Refresh Forex Factory news' }),
    );
    await screen.findByText('Updated release');
    fireEvent.click(screen.getByRole('button', { name: 'Filter' }));
    expect(screen.getByLabelText('From')).toHaveValue('2026-11-16');
    expect(screen.getByLabelText('To')).toHaveValue('2026-11-20');
    expect(screen.getByRole('button', { name: /^High$/ })).toBeVisible();
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
  it('keeps available news and explains incomplete coverage', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          events: [event('Available release', '2026-11-10T12:00:00Z')],
          warning: 'Some dates could not be loaded. HTTP 403.',
        }),
      })),
    );
    render(<ForexFactoryNewsPanel />);
    await screen.findByText('Available release');
    expect(screen.getByRole('status')).toHaveTextContent(
      'Some dates could not be loaded',
    );
  });
  it('shows loaded events with calm notes for unpublished and unreachable weeks', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          events: [event('Available release', '2026-11-10T12:00:00Z')],
          warning: 'Some dates could not be loaded. Could not load week 2026-11-01.',
          unavailableWeeks: [
            { week: '2026-11-15', reason: 'future' },
            { week: '2026-11-01', reason: 'unreachable' },
          ],
        }),
      })),
    );
    render(<ForexFactoryNewsPanel />);
    await screen.findByText('Available release');
    const notes = screen.getAllByRole('status').map((note) => note.textContent);
    expect(notes).toEqual([
      'Forex Factory is unreachable from this network; showing archived and current-week events only.',
      "Next week's calendar isn't published yet (from Sun, Nov 15).",
    ]);
    expect(screen.queryByText(/Some dates could not be loaded/)).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    for (const note of screen.getAllByRole('status')) {
      expect(note).toHaveClass('news-notice--info');
    }
  });
  it('localizes the unpublished-week note and keeps an empty future range calm', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          events: [],
          unavailableWeeks: [{ week: '2026-12-06', reason: 'future' }],
        }),
      })),
    );
    let setLocale!: ReturnType<typeof useI18n>['setLocale'];

    function LocaleProbe() {
      setLocale = useI18n().setLocale;

      return null;
    }

    render(
      <>
        <LocaleProbe />
        <ForexFactoryNewsPanel />
      </>,
    );
    expect(
      await screen.findByText(
        "Next week's calendar isn't published yet (from Sun, Dec 6).",
      ),
    ).toBeVisible();
    expect(screen.queryByText('No events match these filters.')).toBeNull();
    act(() => setLocale('vi'));
    try {
      expect(
        screen.getByText('Lịch tuần sau chưa được công bố (từ CN, 6/12).'),
      ).toBeVisible();
    } finally {
      act(() => setLocale('en'));
    }
  });
  it('reloads an expired range on returning to the tab without resetting its dates', async () => {
    const fetcher = vi.fn(async () => ({ ok: true, json: async () => [] }));
    vi.stubGlobal('fetch', fetcher);
    render(<ForexFactoryNewsPanel />);
    await waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
    await selectRange('2026-11-16', '2026-11-20');
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
    vi.setSystemTime(new Date('2026-11-16T12:00:00Z'));
    fireEvent(window, new Event('focus'));
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(3));
    expect(screen.getByLabelText('From')).toHaveValue('2026-11-16');
    expect(screen.getByLabelText('To')).toHaveValue('2026-11-20');
  });
  it('rejects a reversed range without sending it to the server', async () => {
    const fetcher = vi.fn(async () => ({ ok: true, json: async () => [] }));
    vi.stubGlobal('fetch', fetcher);
    render(<ForexFactoryNewsPanel />);
    await waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
    await selectRange('2026-11-20', '2026-11-16');
    await screen.findByText('Choose an end date on or after the start date.');
    expect(fetcher).toHaveBeenCalledOnce();
  });
  it('selects several impacts without dismissing the menu or refetching news', async () => {
    const fetcher = vi.fn(async () => ({
      ok: true,
      json: async () => [
        event('High release', '2026-11-10T12:00:00Z'),
        { ...event('Medium release', '2026-11-10T13:00:00Z'), impact: 'Medium' },
        { ...event('Low release', '2026-11-10T14:00:00Z'), impact: 'Low' },
        { ...event('Bank Holiday', '2026-11-10T15:00:00Z'), impact: 'Holiday' },
      ],
    }));
    vi.stubGlobal('fetch', fetcher);
    const user = userEvent.setup();
    render(<ForexFactoryNewsPanel />);
    await screen.findByText('High release');
    await user.click(screen.getByRole('button', { name: 'Filter' }));
    await user.click(screen.getByRole('button', { name: 'All impact' }));
    await user.click(screen.getByRole('menuitemcheckbox', { name: 'All impact' }));
    expect(screen.queryByText('High release')).toBeNull();
    await user.click(screen.getByRole('menuitemcheckbox', { name: /^High$/ }));
    await user.click(screen.getByRole('menuitemcheckbox', { name: 'Medium' }));
    expect(screen.getByText('High release')).toBeVisible();
    expect(screen.getByText('Medium release')).toBeVisible();
    expect(screen.queryByText('Low release')).toBeNull();
    expect(screen.queryByText('Bank Holiday')).toBeNull();
    expect(screen.getByRole('menu', { name: 'Impact filter' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'High + Medium' })).toBeVisible();
    expect(screen.getByRole('menuitemcheckbox', { name: 'All impact' })).toHaveAttribute(
      'aria-checked',
      'mixed',
    );
    await user.click(screen.getByRole('menuitemcheckbox', { name: /^High$/ }));
    expect(screen.queryByText('High release')).toBeNull();
    expect(screen.getByText('Medium release')).toBeVisible();
    await user.click(screen.getByRole('menuitemcheckbox', { name: 'All impact' }));
    expect(screen.getByText('High release')).toBeVisible();
    expect(screen.getByText('Low release')).toBeVisible();
    expect(screen.getByText('Bank Holiday')).toBeVisible();
    expect(fetcher).toHaveBeenCalledOnce();
  });
});
