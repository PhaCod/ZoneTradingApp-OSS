import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { ReplayPaneNotice } from '../../../../src/features/terminal/pages/trading/replay-pane-notice/ReplayPaneNotice.tsx';

afterEach(cleanup);

describe('replay pane notice', () => {
  it('renders nothing while the pane has replay candles', () => {
    const { container } = render(
      <ReplayPaneNotice
        visible={false}
        loading
        timeframe="30s"
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('shows loading without an empty-history explanation', () => {
    render(
      <ReplayPaneNotice
        visible
        loading
        timeframe="30s"
      />,
    );
    expect(screen.getByRole('status')).toHaveTextContent('Loading replay candles');
    expect(screen.queryByText(/broker ticks/)).toBeNull();
  });

  it('explains missing tick history for second timeframes only', () => {
    const { rerender } = render(
      <ReplayPaneNotice
        visible
        loading={false}
        timeframe="30s"
      />,
    );
    expect(screen.getByRole('status')).toHaveTextContent(
      'No candles at this replay time',
    );
    expect(screen.getByText(/broker ticks/)).toBeInTheDocument();
    rerender(
      <ReplayPaneNotice
        visible
        loading={false}
        timeframe="5m"
      />,
    );
    expect(screen.queryByText(/broker ticks/)).toBeNull();
    expect(screen.getByText(/no history this far back/)).toBeInTheDocument();
  });
});
