export type PlanStepId =
  | 'scan_new_pools'
  | 'fetch_ohlcv_momentum'
  | 'verify_solana_rpc_authorities'
  | 'score_rug_and_liquidity'
  | 'emit_cited_alerts';

export type StepStatus = 'pending' | 'running' | 'done' | 'degraded' | 'failed';
export type Verdict = 'WATCH' | 'FLAG' | 'REJECT';
export type FeedMode = 'new_pools' | 'trending_pools' | 'single_mint';
export type PolicyPreset = 'balanced' | 'strict' | 'momentum';
export type CoinGeckoTier = 'public' | 'demo' | 'pro';

export interface PolicyRules {
  minLiquidityUsd: number;
  criticalLiquidityUsd: number;
  maxTop10Pct: number;
  maxFdvToLiq: number;
  rejectActiveMintAuthority: boolean;
  rejectActiveFreezeAuthority: boolean;
  failClosedOnUnverifiedRpc: boolean;
  flagScoreMin: number;
  rejectScoreMin: number;
}

export interface AgentSettings {
  coingeckoTier: CoinGeckoTier;
  coingeckoApiKey: string;
  solanaRpcUrl: string;
  solanaRpcFallbackUrl: string;
  byokBaseUrl: string;
  byokModel: string;
  byokApiKey: string;
}

export interface MissionConfig {
  feed: FeedMode;
  targetMint?: string;
  maxCandidates: number;
  policyPreset: PolicyPreset;
  rules: PolicyRules;
  settings: AgentSettings;
  bypassCache?: boolean;
  pacingMs?: number;
  /** Cap secondary CoinGecko calls (OHLCV / token_info) on $0 public tier to prevent 429 bursts. */
  publicTierDetailBudget?: number;
}

export interface Citation {
  id: string;
  step: PlanStepId;
  provider: 'coingecko' | 'solana-rpc';
  label: string;
  sourceUrl: string;
  fetchedAtUtc: string;
  httpStatus: number;
  fallbackUsed: boolean;
  verifiedFields: string[];
}

export interface ToolCallRecord {
  id: string;
  step: PlanStepId;
  toolName: string;
  provider: 'coingecko' | 'solana-rpc' | 'deterministic-engine' | 'byok-llm';
  method: 'GET' | 'POST' | 'LOCAL';
  sourceUrl: string;
  httpStatus: number;
  latencyMs: number;
  fetchedAtUtc: string;
  status: 'ok' | 'fallback' | 'error';
  fallbackUsed: boolean;
  fallbackReason?: string;
  errorMessage?: string;
  summary: string;
  citationId?: string;
}

export interface PlanStepSummary {
  id: PlanStepId;
  label: string;
  description: string;
  status: StepStatus;
  startedAtUtc?: string;
  finishedAtUtc?: string;
  latencyMs: number;
  toolCallCount: number;
  citationCount: number;
  fallbackCount: number;
  errorCount: number;
  note: string;
}

export interface ScreenedPool {
  poolAddress: string;
  name: string;
  baseSymbol: string;
  quoteSymbol: string;
  baseMint: string;
  dexName: string;
  priceUsd: number | null;
  reserveUsd: number;
  fdvUsd: number | null;
  marketCapUsd: number | null;
  volume24hUsd: number;
  volume1hUsd: number;
  priceChange1hPct: number | null;
  priceChange24hPct: number | null;
  buys24h: number;
  sells24h: number;
  poolCreatedAt: string | null;
  ageHours: number | null;
  sourceCitationId: string;
}

export type MomentumRegime =
  | 'SURGING'
  | 'STEADY'
  | 'FADING'
  | 'THIN_OHLCV'
  | 'FALLBACK_TICKER';

export interface OhlcvCandle {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface OhlcvMomentum {
  poolAddress: string;
  timeframeLabel: string;
  candles: OhlcvCandle[];
  candleCount: number;
  returnPct: number | null;
  rangeVolatilityPct: number | null;
  drawdownFromHighPct: number | null;
  greenCandleRatio: number | null;
  totalCandleVolumeUsd: number | null;
  regime: MomentumRegime;
  fallbackUsed: boolean;
  fallbackReason?: string;
  citationId: string;
}

export type ConcentrationSource = 'solana-rpc' | 'coingecko-token-info' | 'unverified';

export interface SolanaAuthorityVerification {
  mintAddress: string;
  rpcVerified: boolean;
  rpcEndpointUsed: string;
  tokenProgram: 'SPL Token' | 'Token-2022' | 'Unknown';
  mintAuthority: string | null;
  freezeAuthority: string | null;
  decimals: number | null;
  supplyRaw: string | null;
  top10ConcentrationPct: number | null;
  concentrationSource: ConcentrationSource;
  gtScore: number | null;
  fallbackUsed: boolean;
  fallbackReason?: string;
  error?: string;
  accountCitationId?: string;
  concentrationCitationId?: string;
}

export interface RuleTrigger {
  code: string;
  severity: 'info' | 'warn' | 'critical';
  points: number;
  message: string;
  citationId: string;
}

export interface CitedFact {
  label: string;
  value: string;
  citationId: string;
  status: 'ok' | 'warn' | 'critical' | 'unverified';
}

export interface RugLiquidityScore {
  totalScore: number; // 0 = safest, 100 = highest rug/liquidity risk
  verdict: Verdict;
  hardRejectReasons: string[];
  triggers: RuleTrigger[];
  failClosedApplied: boolean;
}

export interface CitedAlert {
  id: string;
  pool: ScreenedPool;
  momentum: OhlcvMomentum;
  authority: SolanaAuthorityVerification;
  score: RugLiquidityScore;
  verdict: Verdict;
  headline: string;
  rationale: string;
  facts: CitedFact[];
  citationIds: string[];
  byokBrief?: string;
}

export interface AgentMissionReport {
  missionId: string;
  startedAtUtc: string;
  finishedAtUtc: string;
  durationMs: number;
  feed: FeedMode;
  targetMint?: string;
  policyPreset: PolicyPreset;
  rules: PolicyRules;
  scannedPoolCount: number;
  screenedCandidateCount: number;
  steps: PlanStepSummary[];
  alerts: CitedAlert[];
  toolCalls: ToolCallRecord[];
  citations: Citation[];
  verdictCounts: Record<Verdict, number>;
  fallbackCount: number;
  errorCount: number;
  fatalError?: string;
}
