import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import * as navigation from '../../shared/navigation/navigation.ts';
import { TopWorkspaceNav } from '../../shared/ui/index.ts';

describe('TopWorkspaceNav', () => {
  beforeAll(() => {
    if (typeof Element !== 'undefined' && !Element.prototype.getAnimations) {
      Element.prototype.getAnimations = () => [];
    }
  });

  beforeEach(() => {
    vi.restoreAllMocks();
    navigation.navigate('/chart');
  });

  afterEach(() => {
    cleanup();
  });

  it('renders Chart, Portfolio, Strategies, and AI Agent tabs with the active prop highlighted', () => {
    const { rerender } = render(<TopWorkspaceNav active="chart" />);

    const nav = screen.getByRole('navigation', { name: /workspace navigation/i });
    expect(nav).toBeInTheDocument();

    const chartBtn = screen.getByRole('button', { name: /^Chart$/i });
    const portfolioBtn = screen.getByRole('button', { name: /^Portfolio$/i });
    const strategiesBtn = screen.getByRole('button', { name: /^Strategies$/i });
    const agentBtn = screen.getByRole('button', { name: /^AI Agent$/i });

    expect(chartBtn).toHaveAttribute('aria-current', 'page');
    expect(chartBtn).toHaveAttribute('data-active', 'true');
    expect(portfolioBtn).not.toHaveAttribute('aria-current');
    expect(portfolioBtn).toHaveAttribute('data-active', 'false');
    expect(strategiesBtn).not.toHaveAttribute('aria-current');
    expect(strategiesBtn).toHaveAttribute('data-active', 'false');
    expect(agentBtn).not.toHaveAttribute('aria-current');
    expect(agentBtn).toHaveAttribute('data-active', 'false');

    rerender(<TopWorkspaceNav active="portfolio" />);
    expect(portfolioBtn).toHaveAttribute('aria-current', 'page');
    expect(portfolioBtn).toHaveAttribute('data-active', 'true');
    expect(chartBtn).not.toHaveAttribute('aria-current');

    rerender(<TopWorkspaceNav active="strategies" />);
    expect(strategiesBtn).toHaveAttribute('aria-current', 'page');
    expect(strategiesBtn).toHaveAttribute('data-active', 'true');
    expect(portfolioBtn).not.toHaveAttribute('aria-current');

    rerender(<TopWorkspaceNav active="agent" />);
    expect(agentBtn).toHaveAttribute('aria-current', 'page');
    expect(agentBtn).toHaveAttribute('data-active', 'true');
    expect(strategiesBtn).not.toHaveAttribute('aria-current');
  });

  it('triggers 1-click SPA navigation to /portfolio, /strategies, /agent-console, and /chart and tracks active route by default', async () => {
    const user = userEvent.setup();
    const navigateSpy = vi.spyOn(navigation, 'navigate');

    render(<TopWorkspaceNav />);

    const chartBtn = screen.getByRole('button', { name: /^Chart$/i });
    const portfolioBtn = screen.getByRole('button', { name: /^Portfolio$/i });
    const strategiesBtn = screen.getByRole('button', { name: /^Strategies$/i });
    const agentBtn = screen.getByRole('button', { name: /^AI Agent$/i });

    expect(chartBtn).toHaveAttribute('aria-current', 'page');
    expect(window.location.pathname).toBe('/chart');

    await user.click(portfolioBtn);
    expect(navigateSpy).toHaveBeenCalledWith('/portfolio');
    expect(window.location.pathname).toBe('/portfolio');
    expect(portfolioBtn).toHaveAttribute('aria-current', 'page');
    expect(chartBtn).not.toHaveAttribute('aria-current');

    await user.click(strategiesBtn);
    expect(navigateSpy).toHaveBeenCalledWith('/strategies');
    expect(window.location.pathname).toBe('/strategies');
    expect(strategiesBtn).toHaveAttribute('aria-current', 'page');
    expect(portfolioBtn).not.toHaveAttribute('aria-current');

    await user.click(agentBtn);
    expect(navigateSpy).toHaveBeenCalledWith('/agent-console');
    expect(window.location.pathname).toBe('/agent-console');
    expect(agentBtn).toHaveAttribute('aria-current', 'page');
    expect(strategiesBtn).not.toHaveAttribute('aria-current');

    await user.click(chartBtn);
    expect(navigateSpy).toHaveBeenCalledWith('/chart');
    expect(window.location.pathname).toBe('/chart');
    expect(chartBtn).toHaveAttribute('aria-current', 'page');
    expect(agentBtn).not.toHaveAttribute('aria-current');
  });
});
