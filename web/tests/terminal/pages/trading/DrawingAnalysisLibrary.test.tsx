import { fireEvent } from '../../../hero-interactions.ts';
import { render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { DrawingAnalysisLibrary } from '../../../../src/features/terminal/pages/trading/drawing-analysis-library/DrawingAnalysisLibrary.tsx';
import { getDrawingAnalysis } from '../../../../src/features/terminal/services/drawingAnalyses.ts';
import type { ChartAnalysisHost } from '../../../../src/features/terminal/pages/trading/chart-analysis-context/ChartAnalysisContext.tsx';
import type { DrawingLine } from '../../../../src/features/terminal/pages/trading/constants.ts';
const archive = vi.hoisted(() => ({
  id: 'saved-a',
  symbol: 'XAUUSD',
  name: 'Plan A',
  timeframe: '5m' as const,
  createdAt: '2026-11-08T00:00:00Z',
  drawingCount: 1,
  status: 'synced' as const,
  revision: 'r1',
}));
vi.mock('../../../../src/features/terminal/services/drawingAnalyses.ts', () => ({
  ANALYSES_CHANGED_EVENT: 'analysis-test-change',
  getCachedDrawingAnalyses: () => [archive],
  listDrawingAnalyses: vi.fn(async () => [archive]),
  getDrawingAnalysis: vi.fn(),
  deleteDrawingAnalysis: vi.fn(),
  retryDrawingAnalyses: vi.fn(),
}));
const line = { id: 'current', type: 'horizontal', price: 100 } as DrawingLine;
const host = (): ChartAnalysisHost => ({
  scope: 'user:XAUUSD',
  symbol: 'XAUUSD',
  timeframe: '5m',
  drawings: [line],
  saving: false,
  canStartNew: true,
  open: vi.fn(),
  close: vi.fn(),
  deleted: vi.fn(),
  save: vi.fn(async () => ({
    meta: archive,
    startedNew: false,
    changedDuringSave: false,
  })),
});
beforeEach(() => vi.clearAllMocks());
it('offers separate overwrite and save-as-new actions for a saved analysis', async () => {
  const h = { ...host(), current: { id: archive.id, name: 'Plan A', dirty: true } };
  render(
    <DrawingAnalysisLibrary
      host={h}
      onClose={vi.fn()}
    />,
  );
  expect(screen.getByRole('textbox', { name: 'Analysis name' })).toHaveValue('Plan A');
  fireEvent.change(screen.getByRole('textbox', { name: 'Analysis name' }), {
    target: { value: 'Revised' },
  });
  fireEvent.click(screen.getByRole('button', { name: /^Save changes$/ }));
  await waitFor(() => expect(h.save).toHaveBeenCalledWith({ name: 'Revised' }));
  fireEvent.click(screen.getByRole('button', { name: /^Save as new$/ }));
  await waitFor(() =>
    expect(h.save).toHaveBeenCalledWith({ name: 'Revised', asNew: true }),
  );
  expect(screen.queryByRole('button', { name: 'Save & start new' })).toBeNull();
});
it('allows an empty edited analysis to overwrite its previous drawings', async () => {
  render(
    <DrawingAnalysisLibrary
      host={{
        ...host(),
        drawings: [],
        current: { id: archive.id, name: 'Plan A', dirty: true },
      }}
      onClose={vi.fn()}
    />,
  );
  expect(screen.getByRole('button', { name: /^Save changes$/ })).toBeEnabled();
  await waitFor(() => expect(screen.queryByText('Loading analyses…')).toBeNull());
});
it('opens a saved analysis even when the working chart is empty', async () => {
  const h = { ...host(), drawings: [] };
  const close = vi.fn();
  const saved = { ...archive, drawings: [line] };
  vi.mocked(getDrawingAnalysis).mockResolvedValue(saved);
  render(
    <DrawingAnalysisLibrary
      host={h}
      onClose={close}
    />,
  );
  expect(screen.getByRole('button', { name: /^Save analysis$/ })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Open Plan A' }));
  await waitFor(() => expect(h.open).toHaveBeenCalledWith(saved));
  expect(close).toHaveBeenCalledOnce();
});
it('shows pending save feedback and keeps the library open', async () => {
  const h = host();
  const close = vi.fn();
  vi.mocked(h.save).mockResolvedValue({
    meta: { ...archive, status: 'pending' },
    startedNew: false,
    changedDuringSave: false,
  });
  render(
    <DrawingAnalysisLibrary
      host={h}
      onClose={close}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Save & start new' }));
  await waitFor(() =>
    expect(screen.getByRole('status')).toHaveTextContent('Waiting to sync'),
  );
  expect(close).not.toHaveBeenCalled();
});
it('disables actions while saving and needs explicit confirmation before deleting', async () => {
  const h = { ...host(), saving: true };
  render(
    <DrawingAnalysisLibrary
      host={h}
      onClose={vi.fn()}
    />,
  );
  expect(screen.getByRole('button', { name: 'Open Plan A' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled();
  expect(screen.queryByRole('button', { name: 'Delete analysis' })).toBeNull();
  await waitFor(() => expect(screen.queryByText('Loading analyses…')).toBeNull());
});
