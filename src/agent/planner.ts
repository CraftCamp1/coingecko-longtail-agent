import { generateOptionalByokBrief } from './byokAnalyst.ts';
import { runFetchOhlcvTool, runScanPoolsTool } from './coingeckoTools.ts';
import { buildCitedAlert, scoreRugAndLiquidity } from './scoring.ts';
import { runVerifySolanaRpcTool } from './solanaRpcTools.ts';
import type {
  AgentMissionReport,
  Citation,
  CitedAlert,
  MissionConfig,
  OhlcvMomentum,
  PlanStepId,
  PlanStepSummary,
  ScreenedPool,
  SolanaAuthorityVerification,
  ToolCallRecord,
  Verdict,
} from './types.ts';

export const PLAN_STEP_DEFINITIONS: Array<{
  id: PlanStepId;
  label: string;
  description: string;
}> = [
  {
    id: 'scan_new_pools',
    label: 'scan_new_pools',
    description: 'Scan live Solana pools via CoinGecko GeckoTerminal API and rank candidates.',
  },
  {
    id: 'fetch_ohlcv_momentum',
    label: 'fetch_ohlcv_momentum',
    description: 'Fetch 5m OHLCV candles per candidate and compute grounded return & volatility.',
  },
  {
    id: 'verify_solana_rpc_authorities',
    label: 'verify_solana_rpc_authorities',
    description: 'Query Solana JSON-RPC getAccountInfo & getTokenLargestAccounts (with cited fallback).',
  },
  {
    id: 'score_rug_and_liquidity',
    label: 'score_rug_and_liquidity',
    description: 'Compute deterministic 0-100 rug & liquidity risk scores with fail-closed guards.',
  },
  {
    id: 'emit_cited_alerts',
    label: 'emit_cited_alerts',
    description: 'Emit WATCH / FLAG / REJECT alerts with verifiable source URLs & UTC timestamps.',
  },
];

function createInitialSteps(): PlanStepSummary[] {
  return PLAN_STEP_DEFINITIONS.map((def) => ({
    id: def.id,
    label: def.label,
    description: def.description,
    status: 'pending',
    latencyMs: 0,
    toolCallCount: 0,
    citationCount: 0,
    fallbackCount: 0,
    errorCount: 0,
    note: 'Queued',
  }));
}

function selectCandidates(pools: ScreenedPool[], maxCandidates: number): ScreenedPool[] {
  // Prefer distinct base mints with non-zero liquidity/activity so the agent inspects meaningful pools
  const seenMints = new Set<string>();
  const deduped: ScreenedPool[] = [];
  const sorted = [...pools].sort((a, b) => {
    const scoreA = a.reserveUsd + a.volume24hUsd * 0.5;
    const scoreB = b.reserveUsd + b.volume24hUsd * 0.5;
    return scoreB - scoreA;
  });

  for (const pool of sorted) {
    const key = pool.baseMint || pool.poolAddress;
    if (seenMints.has(key)) continue;
    seenMints.add(key);
    deduped.push(pool);
    if (deduped.length >= maxCandidates) break;
  }
  return deduped;
}

async function pause(ms: number): Promise<void> {
  if (ms <= 0) return;
  await new Promise((resolve) => setTimeout(resolve, ms));
}

export interface PlannerDeps {
  fetchImpl?: typeof fetch;
  nowFn?: () => number;
  onUpdate?: (snapshot: AgentMissionReport) => void;
}

/**
 * Executes the verifiable 5-step LongTail Sentinel autonomous screening mission.
 * Works identically in browser and Node CLI with zero paid LLM keys required.
 */
export async function runSentinelMission(
  config: MissionConfig,
  deps: PlannerDeps = {},
): Promise<AgentMissionReport> {
  const nowFn = deps.nowFn ?? Date.now;
  const fetchImpl = deps.fetchImpl ?? fetch;
  const pacingMs = config.pacingMs ?? 280;
  const missionStartMs = nowFn();
  const startedAtUtc = new Date(missionStartMs).toISOString();
  const missionId = `mission-${missionStartMs.toString(36)}`;

  let toolCounter = 0;
  let citationCounter = 0;
  const nextIds = {
    nextToolId: () => `T${++toolCounter}`,
    nextCitationId: () => `C${++citationCounter}`,
  };

  const steps = createInitialSteps();
  const toolCalls: ToolCallRecord[] = [];
  const citations: Citation[] = [];
  const alerts: CitedAlert[] = [];
  let scannedPoolCount = 0;
  let screenedCandidateCount = 0;
  let fatalError: string | undefined;

  const getStep = (id: PlanStepId): PlanStepSummary => {
    const found = steps.find((s) => s.id === id);
    if (!found) throw new Error(`Unknown plan step: ${id}`);
    return found;
  };

  const buildSnapshot = (): AgentMissionReport => {
    const verdictCounts: Record<Verdict, number> = { WATCH: 0, FLAG: 0, REJECT: 0 };
    for (const alert of alerts) {
      verdictCounts[alert.verdict] += 1;
    }
    const nowMs = nowFn();
    return {
      missionId,
      startedAtUtc,
      finishedAtUtc: new Date(nowMs).toISOString(),
      durationMs: Math.max(0, nowMs - missionStartMs),
      feed: config.feed,
      targetMint: config.targetMint,
      policyPreset: config.policyPreset,
      rules: config.rules,
      scannedPoolCount,
      screenedCandidateCount,
      steps: steps.map((s) => ({ ...s })),
      alerts: [...alerts],
      toolCalls: [...toolCalls],
      citations: [...citations],
      verdictCounts,
      fallbackCount: toolCalls.filter((t) => t.fallbackUsed).length,
      errorCount: toolCalls.filter((t) => t.status === 'error').length,
      fatalError,
    };
  };

  const emitProgress = () => {
    if (deps.onUpdate) {
      deps.onUpdate(buildSnapshot());
    }
  };

  // STEP 1: scan_new_pools
  const step1 = getStep('scan_new_pools');
  step1.status = 'running';
  step1.startedAtUtc = new Date(nowFn()).toISOString();
  step1.note = 'Querying CoinGecko Solana pools...';
  emitProgress();

  const step1Start = nowFn();
  const scanRes = await runScanPoolsTool(
    config.feed,
    config.targetMint,
    config.settings,
    nextIds,
    { fetchImpl, bypassCache: config.bypassCache, nowFn, minPublicGapMs: pacingMs },
  );
  toolCalls.push(scanRes.toolCall);
  if (scanRes.citation) citations.push(scanRes.citation);

  step1.latencyMs = Math.max(0, nowFn() - step1Start);
  step1.finishedAtUtc = new Date(nowFn()).toISOString();
  step1.toolCallCount = 1;
  step1.citationCount = scanRes.citation ? 1 : 0;

  if (scanRes.error || scanRes.pools.length === 0) {
    step1.status = 'failed';
    step1.errorCount = 1;
    step1.note = scanRes.error ?? 'No Solana pools returned for this query.';
    fatalError = step1.note;
    for (const restId of [
      'fetch_ohlcv_momentum',
      'verify_solana_rpc_authorities',
      'score_rug_and_liquidity',
      'emit_cited_alerts',
    ] as PlanStepId[]) {
      const st = getStep(restId);
      st.status = 'failed';
      st.note = 'Halted fail-closed: upstream pool scan did not produce candidates.';
    }
    emitProgress();
    return buildSnapshot();
  }

  scannedPoolCount = scanRes.pools.length;
  const maxC = Math.max(1, Math.min(8, config.maxCandidates));
  const candidates = selectCandidates(scanRes.pools, maxC);
  screenedCandidateCount = candidates.length;
  step1.status = 'done';
  step1.note = `Scanned ${scannedPoolCount} pools; selected top ${screenedCandidateCount} unique mints.`;
  emitProgress();

  // STEP 2: fetch_ohlcv_momentum
  const step2 = getStep('fetch_ohlcv_momentum');
  step2.status = 'running';
  step2.startedAtUtc = new Date(nowFn()).toISOString();
  step2.note = `Fetching 5m OHLCV for ${candidates.length} candidates...`;
  emitProgress();

  const step2Start = nowFn();
  const detailBudget =
    config.publicTierDetailBudget ??
    (config.settings.coingeckoTier === 'public' ? 1 : candidates.length);
  const momentumMap = new Map<string, OhlcvMomentum>();
  for (let i = 0; i < candidates.length; i++) {
    const pool = candidates[i];
    if (i < detailBudget) {
      const ohlcvRes = await runFetchOhlcvTool(pool, config.settings, nextIds, {
        fetchImpl,
        bypassCache: config.bypassCache,
        nowFn,
        minPublicGapMs: pacingMs,
      });
      momentumMap.set(pool.poolAddress, ohlcvRes.momentum);
      toolCalls.push(ohlcvRes.toolCall);
      step2.toolCallCount += 1;
      if (ohlcvRes.citation) {
        citations.push(ohlcvRes.citation);
        step2.citationCount += 1;
      }
      if (ohlcvRes.toolCall.fallbackUsed) step2.fallbackCount += 1;
      if (ohlcvRes.toolCall.status === 'error') step2.errorCount += 1;
    } else {
      const budgetReason =
        'Conserved $0 public CoinGecko rate budget; using cited pool scan 1h ticker (add Demo/Analyst key for all-pool OHLCV)';
      momentumMap.set(pool.poolAddress, {
        poolAddress: pool.poolAddress,
        timeframeLabel: '1h pool ticker (budget guard)',
        candles: [],
        candleCount: 0,
        returnPct: pool.priceChange1hPct,
        rangeVolatilityPct: null,
        drawdownFromHighPct: null,
        greenCandleRatio: null,
        totalCandleVolumeUsd: null,
        regime: 'FALLBACK_TICKER',
        fallbackUsed: true,
        fallbackReason: budgetReason,
        citationId: pool.sourceCitationId,
      });
      toolCalls.push({
        id: nextIds.nextToolId(),
        step: 'fetch_ohlcv_momentum',
        toolName: 'fetch_ohlcv_budget_guard',
        provider: 'deterministic-engine',
        method: 'LOCAL',
        sourceUrl: 'local://longtail-sentinel/rate-budget-guard',
        httpStatus: 200,
        latencyMs: 0,
        fetchedAtUtc: new Date(nowFn()).toISOString(),
        status: 'fallback',
        fallbackUsed: true,
        fallbackReason: budgetReason,
        summary: `Used cited pool 1h ticker for ${pool.baseSymbol} to stay inside CoinGecko $0 public rate budget.`,
        citationId: pool.sourceCitationId,
      });
      step2.toolCallCount += 1;
      step2.fallbackCount += 1;
    }
    step2.note = `Processed OHLCV ${i + 1}/${candidates.length} (${pool.baseSymbol}).`;
    emitProgress();
  }
  step2.latencyMs = Math.max(0, nowFn() - step2Start);
  step2.finishedAtUtc = new Date(nowFn()).toISOString();
  step2.status = step2.fallbackCount > 0 || step2.errorCount > 0 ? 'degraded' : 'done';
  step2.note =
    step2.fallbackCount > 0
      ? `Completed with ${step2.fallbackCount} cited ticker fallback(s).`
      : `Fetched live 5m OHLCV for all ${candidates.length} candidates.`;
  emitProgress();

  // STEP 3: verify_solana_rpc_authorities
  const step3 = getStep('verify_solana_rpc_authorities');
  step3.status = 'running';
  step3.startedAtUtc = new Date(nowFn()).toISOString();
  step3.note = `Verifying live Solana RPC mint/freeze & holders for ${candidates.length} mints...`;
  emitProgress();

  const step3Start = nowFn();
  const authorityMap = new Map<string, SolanaAuthorityVerification>();
  for (let i = 0; i < candidates.length; i++) {
    const pool = candidates[i];
    if (i > 0 && pacingMs > 0) {
      await pause(Math.min(180, pacingMs));
    }
    const rpcRes = await runVerifySolanaRpcTool(
      pool.baseMint,
      pool.baseSymbol,
      config.settings,
      nextIds,
      {
        fetchImpl,
        bypassCache: config.bypassCache,
        nowFn,
        minPublicGapMs: pacingMs,
        allowCoinGeckoTokenInfoFallback: i < detailBudget,
      },
    );
    authorityMap.set(pool.poolAddress, rpcRes.verification);
    for (const tc of rpcRes.toolCalls) {
      toolCalls.push(tc);
      step3.toolCallCount += 1;
      if (tc.fallbackUsed) step3.fallbackCount += 1;
      if (tc.status === 'error') step3.errorCount += 1;
    }
    for (const cit of rpcRes.citations) {
      citations.push(cit);
      step3.citationCount += 1;
    }
    step3.note = `Verified RPC ${i + 1}/${candidates.length} (${pool.baseSymbol}).`;
    emitProgress();
  }
  step3.latencyMs = Math.max(0, nowFn() - step3Start);
  step3.finishedAtUtc = new Date(nowFn()).toISOString();
  const rpcVerifiedCount = Array.from(authorityMap.values()).filter((a) => a.rpcVerified).length;
  step3.status =
    rpcVerifiedCount === 0
      ? 'failed'
      : step3.fallbackCount > 0 || step3.errorCount > 0
        ? 'degraded'
        : 'done';
  step3.note = `Verified ${rpcVerifiedCount}/${candidates.length} mints on Solana RPC (${step3.fallbackCount} fallback event(s)).`;
  emitProgress();

  // STEP 4: score_rug_and_liquidity
  const step4 = getStep('score_rug_and_liquidity');
  step4.status = 'running';
  step4.startedAtUtc = new Date(nowFn()).toISOString();
  step4.note = 'Evaluating deterministic rug, liquidity, and fail-closed rules...';
  emitProgress();

  const step4Start = nowFn();
  const scoredAlerts: CitedAlert[] = [];
  for (const pool of candidates) {
    const momentum = momentumMap.get(pool.poolAddress)!;
    const authority = authorityMap.get(pool.poolAddress)!;
    const score = scoreRugAndLiquidity(pool, momentum, authority, config.rules);
    const alert = buildCitedAlert(pool, momentum, authority, score);
    scoredAlerts.push(alert);
  }
  const step4Ms = Math.max(0, nowFn() - step4Start);
  toolCalls.push({
    id: nextIds.nextToolId(),
    step: 'score_rug_and_liquidity',
    toolName: 'score_rug_and_liquidity',
    provider: 'deterministic-engine',
    method: 'LOCAL',
    sourceUrl: 'local://longtail-sentinel/scoring-engine-v1',
    httpStatus: 200,
    latencyMs: step4Ms,
    fetchedAtUtc: new Date(nowFn()).toISOString(),
    status: 'ok',
    fallbackUsed: false,
    summary: `Scored ${scoredAlerts.length} candidates deterministically under "${config.policyPreset}" policy.`,
  });
  step4.latencyMs = step4Ms;
  step4.finishedAtUtc = new Date(nowFn()).toISOString();
  step4.toolCallCount = 1;
  step4.status = 'done';
  step4.note = `Evaluated ${scoredAlerts.length} candidates with zero ungrounded metrics.`;
  emitProgress();

  // STEP 5: emit_cited_alerts (+ optional BYOK LLM brief if user configured a key)
  const step5 = getStep('emit_cited_alerts');
  step5.status = 'running';
  step5.startedAtUtc = new Date(nowFn()).toISOString();
  step5.note = 'Binding citations and emitting deterministic alerts...';
  emitProgress();

  const step5Start = nowFn();
  // Sort alerts: WATCH first, then FLAG, then REJECT; prefer verified OHLCV sparklines on close scores
  const verdictOrder: Record<Verdict, number> = { WATCH: 0, FLAG: 1, REJECT: 2 };
  scoredAlerts.sort((a, b) => {
    if (verdictOrder[a.verdict] !== verdictOrder[b.verdict]) {
      return verdictOrder[a.verdict] - verdictOrder[b.verdict];
    }
    const diff = a.score.totalScore - b.score.totalScore;
    if (Math.abs(diff) <= 8) {
      const aHasOhlcv = a.momentum.candleCount >= 2 ? 0 : 1;
      const bHasOhlcv = b.momentum.candleCount >= 2 ? 0 : 1;
      if (aHasOhlcv !== bHasOhlcv) return aHasOhlcv - bHasOhlcv;
    }
    return diff;
  });

  for (const alert of scoredAlerts) {
    const byok = await generateOptionalByokBrief(
      alert,
      config.settings,
      nextIds.nextToolId,
      fetchImpl,
      nowFn,
    );
    if (byok.brief) alert.byokBrief = byok.brief;
    if (byok.toolCall) {
      toolCalls.push(byok.toolCall);
      step5.toolCallCount += 1;
      if (byok.toolCall.fallbackUsed) step5.fallbackCount += 1;
    }
    alerts.push(alert);
  }

  const step5Ms = Math.max(0, nowFn() - step5Start);
  toolCalls.push({
    id: nextIds.nextToolId(),
    step: 'emit_cited_alerts',
    toolName: 'emit_cited_alerts',
    provider: 'deterministic-engine',
    method: 'LOCAL',
    sourceUrl: 'local://longtail-sentinel/alert-emitter-v1',
    httpStatus: 200,
    latencyMs: step5Ms,
    fetchedAtUtc: new Date(nowFn()).toISOString(),
    status: 'ok',
    fallbackUsed: false,
    summary: `Emitted ${alerts.length} cited alerts (${alerts.filter((a) => a.verdict === 'WATCH').length} WATCH, ${alerts.filter((a) => a.verdict === 'FLAG').length} FLAG, ${alerts.filter((a) => a.verdict === 'REJECT').length} REJECT) backed by ${citations.length} citations.`,
  });
  step5.toolCallCount += 1;
  step5.latencyMs = step5Ms;
  step5.finishedAtUtc = new Date(nowFn()).toISOString();
  step5.status = step5.fallbackCount > 0 ? 'degraded' : 'done';
  step5.note = `Emitted ${alerts.length} grounded alerts with ${citations.length} verified citations.`;
  emitProgress();

  return buildSnapshot();
}
