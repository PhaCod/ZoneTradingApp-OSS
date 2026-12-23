import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { userEvent } from '../../hero-interactions.ts';
import { sessionStore } from '../../../src/features/auth/session.ts';
import { ChallengeRulesForm } from '../../../src/features/challenge-levels/components/challenge-rules-form/ChallengeRulesForm.tsx';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

const empty = {
  instanceId: 'ft',
  login: 5001,
  server: 'FTMO-Demo',
  revision: 0,
  rules: null,
};

describe('challenge rules form', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    sessionStore.set({
      accessToken: 'token-a',
      refreshToken: 'refresh-a',
      user: { id: 'u1', email: 'a@example.test' },
    });
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    sessionStore.set(null);
  });

  it('saves the suggested FTMO phase 1 rules with the loaded revision', async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValueOnce(json(200, empty));
    render(
      <ChallengeRulesForm
        instanceId="ft"
        balance={100_420}
      />,
    );
    expect(await screen.findByText(/#5001 · FTMO-Demo/)).toBeTruthy();
    fetchMock.mockResolvedValueOnce(
      json(200, { ...empty, revision: 1, rules: { preset: 'ftmo-2step-phase1' } }),
    );
    await user.click(screen.getByRole('button', { name: 'Save levels' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    const [url, init] = fetchMock.mock.calls[1]!;
    expect(url).toBe('/api/trading/challenge/ft/rules');
    expect(init.method).toBe('PUT');
    expect(JSON.parse(init.body as string)).toEqual({
      revision: 0,
      rules: {
        preset: 'ftmo-2step-phase1',
        initialBalance: 100_000,
        dailyLossPercent: 5,
        maxLossPercent: 10,
        maxLossMode: 'static',
        profitTargetPercent: 10,
        dailyResetTimeZone: 'Europe/Prague',
        dailyBasis: 'balance',
      },
    });
  });

  it('reports a revision conflict without overwriting', async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValueOnce(json(200, empty));
    render(<ChallengeRulesForm instanceId="ft" />);
    await screen.findByText(/#5001/);
    fetchMock.mockResolvedValueOnce(
      json(409, {
        detail: { code: 'challenge_revision_conflict', message: 'changed', revision: 3 },
      }),
    );
    await user.click(screen.getByRole('button', { name: 'Save levels' }));
    expect(
      await screen.findByText('Account levels changed elsewhere. Reload before saving.'),
    ).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
