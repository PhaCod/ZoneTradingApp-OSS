import type { ResolveResponse } from '../../../../copy-trading/types.ts';
import type { Mt5Account } from '../../../services/liveTrading.ts';
import type { ReplayOrderInput } from '../../../services/replayTradingStore.ts';

export interface OrderReviewState {
  input: ReplayOrderInput;
  account: Mt5Account | null;
  priceOffset: number;
  mapping?: ResolveResponse;
  targetAccounts: string[];
}
