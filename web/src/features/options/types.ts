export type OptionRight = 'CALL' | 'PUT';
export type ExerciseStyle = 'EUROPEAN' | 'AMERICAN';

export interface OptionSpec {
  underlying: string;
  expiryDate: string;
  strike: number;
  right: OptionRight;
  exerciseStyle: ExerciseStyle;
  contractMultiplier: number;
}

export interface OptionGreeks {
  price: number;
  delta: number;
  gamma: number;
  theta: number;
  vega: number;
  rho: number;
  impliedVol: number;
}

export interface OptionQuote {
  spec: OptionSpec;
  bid: number;
  ask: number;
  mid: number;
  last: number;
  volume: number;
  openInterest: number;
  greeks: OptionGreeks;
}

export interface OptionChainRow {
  strike: number;
  call: OptionQuote;
  put: OptionQuote;
}

export interface OptionChainSnapshot {
  underlying: string;
  spot: number;
  rate: number;
  dividendYield: number;
  valuationDate: string;
  expiries: string[];
  chains: Record<string, OptionChainRow[]>;
}

export interface PortfolioGreeksSummary {
  underlying: string;
  netDelta: number;
  netGamma: number;
  netTheta: number;
  netVega: number;
  netRho: number;
  netValue: number;
  positionCount: number;
  hasNakedShort: boolean;
  nakedShortWarnings: string[];
}

export interface NakedShortRiskReport {
  hasNakedShort: boolean;
  blocked: boolean;
  warnings: string[];
  unboundedCallQty: number;
  uncoveredPutQty: number;
}

export interface OptionChainQuery {
  underlying: string;
  spot?: number;
  expiry?: string;
  rate?: number;
  vol?: number;
  dividendYield?: number;
  strikesCount?: number;
}

export interface OptionLegInput {
  underlying: string;
  expiryDate: string;
  strike: number;
  right: OptionRight;
  exerciseStyle?: ExerciseStyle;
  contractMultiplier?: number;
  quantity: number;
  avgPrice?: number;
  marketPrice?: number;
}

export interface GreeksRequest {
  spot: number;
  rate?: number;
  vol?: number;
  dividendYield?: number;
  valuationDate?: string;
  underlyingShares?: number;
  cashAvailable?: number;
  blockNakedShorts?: boolean;
  positions: OptionLegInput[];
}

export interface GreeksResponse {
  spot: number;
  rate: number;
  vol: number;
  dividendYield: number;
  valuationDate: string;
  legs: {
    spec: OptionSpec;
    quantity: number;
    timeToExpiryYears: number;
    greeks: OptionGreeks;
  }[];
  portfolio: Record<string, PortfolioGreeksSummary>;
  risk: NakedShortRiskReport;
}
