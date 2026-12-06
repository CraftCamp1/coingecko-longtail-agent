import type {
  AgentSettings,
  Citation,
  FeedMode,
  MomentumRegime,
  OhlcvCandle,
  OhlcvMomentum,
  ScreenedPool,
  ToolCallRecord,
} from './types.ts';

const CACHE_TTL_MS = 45_000;

interface CacheItem<T> {
  value: T;
  fetchedAtUtc: string;
  expiresAt: number;
}

const responseCache = new Map<string, CacheItem<unknown>>();
const DEFAULT_PUBLIC_MIN_GAP_MS = 9_500;
let publicPacerChain: Promise<void> = Promise.resolve();
let lastPublicCompletedMs = 0;

export function clearToolCache(): void {
  responseCache.clear();
  publicPacerChain = Promise.resolve();
  lastPublicCompletedMs = 0;
}

export function looksLikeSolanaAddress(input: string): boolean {
  return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(input.trim());
}

/**
 * CoinGecko API endpoint routing:
 * - public ($0): https://api.geckoterminal.com/api/v2
 * - demo:        https://api.coingecko.com/api/v3/onchain (x-cg-demo-api-key)
 * - pro/analyst: https://pro-api.coingecko.com/api/v3/onchain (x-cg-pro-api-key)
 */
export function buildCoinGeckoRequest(
  path: string,
  settings: Pick<AgentSettings, 'coingeckoTier' | 'coingeckoApiKey'>,
): { url: string; headers: Record<string, string> } {
  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  const headers: Record<string, string> = { Accept: 'application/json' };
  const key = settings.coingeckoApiKey.trim();

  if (key && settings.coingeckoTier === 'pro') {
    headers['x-cg-pro-api-key'] = key;
    return { url: `https://pro-api.coingecko.com/api/v3/onchain${cleanPath}`, headers };
  }
  if (key && settings.coingeckoTier === 'demo') {
    headers['x-cg-demo-api-key'] = key;
    return { url: `https://api.coingecko.com/api/v3/onchain${cleanPath}`, headers };
  }
  return {
    url: `https://api.geckoterminal.com/api/v2${cleanPath}`,
    headers: { Accept: 'application/json' },
  };
}

interface RawGeckoResource {
  id?: string;
  type?: string;
  attributes?: Record<string, unknown>;
  relationships?: Record<string, { data?: { id?: string; type?: string } }>;
}

interface RawPoolListPayload {
  data?: RawGeckoResource[];
  included?: RawGeckoResource[];
}

interface RawOhlcvPayload {
  data?: {
    attributes?: {
      ohlcv_list?: unknown[];
    };
  };
}

interface RawTokenInfoPayload {
  data?: {
    attributes?: {
      gt_score?: number | null;
      holders?: {
        count?: number | null;
        distribution_percentage?: {
          top_10?: string | number | null;
        } | null;
      } | null;
    };
  };
}

function toNum(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function stripNetworkPrefix(id?: string): string {
  if (!id) return '';
  return id.replace(/^solana_/, '');
}

async function sleep(ms: number): Promise<void> {
  if (ms <= 0) return;
  await new Promise((resolve) => setTimeout(resolve, ms));
}

export interface FetchJsonResult<T> {
  ok: boolean;
  status: number;
  latencyMs: number;
  fetchedAtUtc: string;
  sourceUrl: string;
  data?: T;
  error?: string;
  rateLimited?: boolean;
  retryAfterSec?: number;
}

export async function fetchCoinGeckoTracked<T>(
  path: string,
  settings: Pick<AgentSettings, 'coingeckoTier' | 'coingeckoApiKey'>,
  options: {
    fetchImpl?: typeof fetch;
    bypassCache?: boolean;
    maxRetries?: number;
    nowFn?: () => number;
    minPublicGapMs?: number;
  } = {},
): Promise<FetchJsonResult<T>> {
  const { url, headers } = buildCoinGeckoRequest(path, settings);
  const nowFn = options.nowFn ?? Date.now;
  const cacheKey = `${settings.coingeckoTier}:${path}`;

  if (!options.bypassCache) {
    const hit = responseCache.get(cacheKey);
    if (hit && hit.expiresAt > nowFn()) {
      return {
        ok: true,
        status: 200,
        latencyMs: 0,
        fetchedAtUtc: hit.fetchedAtUtc,
        sourceUrl: url,
        data: hit.value as T,
      };
    }
  }

  // Serialize and space $0 public calls post-response (>= 9.5s) to stay strictly inside Cloudflare edge limits
  const minGap =
    options.minPublicGapMs ?? (settings.coingeckoTier === 'public' ? DEFAULT_PUBLIC_MIN_GAP_MS : 0);

  const runRequest = async (): Promise<FetchJsonResult<T>> => {
    if (minGap > 0 && lastPublicCompletedMs > 0) {
      const requiredGap = Math.max(minGap, DEFAULT_PUBLIC_MIN_GAP_MS);
      const elapsed = nowFn() - lastPublicCompletedMs;
      if (elapsed < requiredGap) {
        await sleep(requiredGap - elapsed);
      }
    }

    const fetchImpl = options.fetchImpl ?? fetch;
    const maxRetries = options.maxRetries ?? 1;
    let attempt = 0;

    while (true) {
      const started = nowFn();
      try {
        const response = await fetchImpl(url, { headers });
        if (minGap > 0) lastPublicCompletedMs = nowFn();
        const latencyMs = Math.max(0, nowFn() - started);
        const fetchedAtUtc = new Date(nowFn()).toISOString();

        if (response.status === 429) {
          const retryHeader = toNum(response.headers?.get?.('retry-after'));
          const retrySec = retryHeader && retryHeader > 0 ? retryHeader : 10;
          if (attempt < maxRetries && retrySec <= 3) {
            attempt += 1;
            await sleep(retrySec * 1000);
            continue;
          }
          return {
            ok: false,
            status: 429,
            latencyMs,
            fetchedAtUtc,
            sourceUrl: url,
            rateLimited: true,
            retryAfterSec: retrySec,
            error: `CoinGecko HTTP 429 rate limited (retry after ${retrySec}s)`,
          };
        }

        if (!response.ok) {
          return {
            ok: false,
            status: response.status,
            latencyMs,
            fetchedAtUtc,
            sourceUrl: url,
            error: `CoinGecko HTTP ${response.status}`,
          };
        }

        const data = (await response.json()) as T;
        responseCache.set(cacheKey, {
          value: data,
          fetchedAtUtc,
          expiresAt: nowFn() + CACHE_TTL_MS,
        });
        return {
          ok: true,
          status: response.status,
          latencyMs,
          fetchedAtUtc,
          sourceUrl: url,
          data,
        };
      } catch (err) {
        if (minGap > 0) lastPublicCompletedMs = nowFn();
        return {
          ok: false,
          status: 0,
          latencyMs: Math.max(0, nowFn() - started),
          fetchedAtUtc: new Date(nowFn()).toISOString(),
          sourceUrl: url,
          error: err instanceof Error ? err.message : 'Network request failed',
        };
      }
    }
  };

  if (minGap <= 0) {
    return runRequest();
  }

  const queued = publicPacerChain.then(runRequest);
  publicPacerChain = queued.then(
    () => undefined,
    () => undefined,
  );
  return queued;
}

export function normalizePools(
  payload: RawPoolListPayload,
  citationId: string,
  nowMs = Date.now(),
): ScreenedPool[] {
  const includedMap = new Map<string, RawGeckoResource>();
  for (const item of payload.included ?? []) {
    if (item.id) includedMap.set(item.id, item);
  }

  const out: ScreenedPool[] = [];
  for (const item of payload.data ?? []) {
    const attr = item.attributes ?? {};
    const rel = item.relationships ?? {};
    const poolAddress =
      typeof attr.address === 'string' && attr.address
        ? attr.address
        : stripNetworkPrefix(item.id);
    if (!poolAddress) continue;

    const baseId = rel.base_token?.data?.id ?? '';
    const quoteId = rel.quote_token?.data?.id ?? '';
    const dexId = rel.dex?.data?.id ?? '';

    const baseResource = includedMap.get(baseId);
    const quoteResource = includedMap.get(quoteId);
    const dexResource = includedMap.get(dexId);

    const name = typeof attr.name === 'string' ? attr.name : 'Unknown Pool';
    const [fallbackBase, fallbackQuote] = name.split('/').map((s) => s.trim());

    const baseSymbol =
      (typeof baseResource?.attributes?.symbol === 'string' && baseResource.attributes.symbol) ||
      fallbackBase ||
      'TOKEN';
    const quoteSymbol =
      (typeof quoteResource?.attributes?.symbol === 'string' && quoteResource.attributes.symbol) ||
      fallbackQuote ||
      'SOL';
    const baseMint =
      (typeof baseResource?.attributes?.address === 'string' && baseResource.attributes.address) ||
      stripNetworkPrefix(baseId);
    const dexName =
      (typeof dexResource?.attributes?.name === 'string' && dexResource.attributes.name) ||
      dexId ||
      'Solana DEX';

    const volumeUsd = (attr.volume_usd as Record<string, unknown> | undefined) ?? {};
    const priceChange =
      (attr.price_change_percentage as Record<string, unknown> | undefined) ?? {};
    const transactions = (attr.transactions as Record<string, Record<string, unknown>> | undefined) ?? {};
    const h24Tx = transactions.h24 ?? {};

    const createdStr = typeof attr.pool_created_at === 'string' ? attr.pool_created_at : null;
    let ageHours: number | null = null;
    if (createdStr) {
      const ts = Date.parse(createdStr);
      if (Number.isFinite(ts)) {
        ageHours = Math.max(0, (nowMs - ts) / 3_600_000);
      }
    }

    out.push({
      poolAddress,
      name,
      baseSymbol,
      quoteSymbol,
      baseMint,
      dexName,
      priceUsd: toNum(attr.base_token_price_usd),
      reserveUsd: toNum(attr.reserve_in_usd) ?? 0,
      fdvUsd: toNum(attr.fdv_usd),
      marketCapUsd: toNum(attr.market_cap_usd),
      volume24hUsd: toNum(volumeUsd.h24) ?? 0,
      volume1hUsd: toNum(volumeUsd.h1) ?? 0,
      priceChange1hPct: toNum(priceChange.h1),
      priceChange24hPct: toNum(priceChange.h24),
      buys24h: toNum(h24Tx.buys) ?? 0,
      sells24h: toNum(h24Tx.sells) ?? 0,
      poolCreatedAt: createdStr,
      ageHours,
      sourceCitationId: citationId,
    });
  }
  return out;
}

export async function runScanPoolsTool(
  feed: FeedMode,
  targetMint: string | undefined,
  settings: Pick<AgentSettings, 'coingeckoTier' | 'coingeckoApiKey'>,
  nextIds: { nextToolId: () => string; nextCitationId: () => string },
  options: {
    fetchImpl?: typeof fetch;
    bypassCache?: boolean;
    nowFn?: () => number;
    minPublicGapMs?: number;
  } = {},
): Promise<{
  pools: ScreenedPool[];
  toolCall: ToolCallRecord;
  citation?: Citation;
  error?: string;
}> {
  let path = '/networks/solana/new_pools?include=base_token,quote_token,dex&page=1';
  let label = 'CoinGecko Solana New Pools';

  if (feed === 'trending_pools') {
    path = '/networks/solana/trending_pools?include=base_token,quote_token,dex&page=1';
    label = 'CoinGecko Solana Trending Pools';
  } else if (feed === 'single_mint') {
    const clean = (targetMint ?? '').trim();
    if (!looksLikeSolanaAddress(clean)) {
      const fetchedAtUtc = new Date((options.nowFn ?? Date.now)()).toISOString();
      const toolCall: ToolCallRecord = {
        id: nextIds.nextToolId(),
        step: 'scan_new_pools',
        toolName: 'scan_new_pools',
        provider: 'coingecko',
        method: 'GET',
        sourceUrl: buildCoinGeckoRequest(`/networks/solana/tokens/${clean}/pools`, settings).url,
        httpStatus: 0,
        latencyMs: 0,
        fetchedAtUtc,
        status: 'error',
        fallbackUsed: false,
        errorMessage: 'Invalid Solana SPL mint address format (base58, 32-44 chars required).',
        summary: 'Rejected invalid mint input before network dispatch.',
      };
      return { pools: [], toolCall, error: toolCall.errorMessage };
    }
    path = `/networks/solana/tokens/${encodeURIComponent(clean)}/pools?include=base_token,quote_token,dex&page=1`;
    label = `CoinGecko Solana Token Pools (${clean.slice(0, 6)}...)`;
  }

  const res = await fetchCoinGeckoTracked<RawPoolListPayload>(path, settings, options);
  const toolId = nextIds.nextToolId();

  if (!res.ok || !res.data) {
    const toolCall: ToolCallRecord = {
      id: toolId,
      step: 'scan_new_pools',
      toolName: 'scan_new_pools',
      provider: 'coingecko',
      method: 'GET',
      sourceUrl: res.sourceUrl,
      httpStatus: res.status,
      latencyMs: res.latencyMs,
      fetchedAtUtc: res.fetchedAtUtc,
      status: 'error',
      fallbackUsed: false,
      errorMessage: res.error ?? 'Failed to scan Solana pools',
      summary: `Failed to scan pools: ${res.error ?? 'HTTP error'}`,
    };
    return { pools: [], toolCall, error: toolCall.errorMessage };
  }

  const citationId = nextIds.nextCitationId();
  const pools = normalizePools(res.data, citationId, (options.nowFn ?? Date.now)());
  const citation: Citation = {
    id: citationId,
    step: 'scan_new_pools',
    provider: 'coingecko',
    label,
    sourceUrl: res.sourceUrl,
    fetchedAtUtc: res.fetchedAtUtc,
    httpStatus: res.status,
    fallbackUsed: false,
    verifiedFields: ['reserveUsd', 'volume24hUsd', 'fdvUsd', 'buys24h', 'sells24h', 'poolCreatedAt'],
  };

  const toolCall: ToolCallRecord = {
    id: toolId,
    step: 'scan_new_pools',
    toolName: 'scan_new_pools',
    provider: 'coingecko',
    method: 'GET',
    sourceUrl: res.sourceUrl,
    httpStatus: res.status,
    latencyMs: res.latencyMs,
    fetchedAtUtc: res.fetchedAtUtc,
    status: 'ok',
    fallbackUsed: false,
    summary: `Scanned ${pools.length} Solana pools from ${label}.`,
    citationId,
  };

  return { pools, toolCall, citation };
}

export function computeOhlcvMetrics(
  pool: ScreenedPool,
  rawList: unknown[],
  timeframeLabel: string,
  citationId: string,
): OhlcvMomentum {
  const parsed: OhlcvCandle[] = [];
  for (const row of rawList) {
    if (!Array.isArray(row) || row.length < 6) continue;
    const timestamp = toNum(row[0]);
    const open = toNum(row[1]);
    const high = toNum(row[2]);
    const low = toNum(row[3]);
    const close = toNum(row[4]);
    const volume = toNum(row[5]);
    if (
      timestamp !== null &&
      open !== null &&
      high !== null &&
      low !== null &&
      close !== null &&
      volume !== null &&
      open > 0 &&
      close > 0
    ) {
      parsed.push({ timestamp, open, high, low, close, volume });
    }
  }

  // Sort chronologically oldest -> newest
  parsed.sort((a, b) => a.timestamp - b.timestamp);

  if (parsed.length < 2) {
    return {
      poolAddress: pool.poolAddress,
      timeframeLabel,
      candles: parsed,
      candleCount: parsed.length,
      returnPct: pool.priceChange1hPct,
      rangeVolatilityPct: null,
      drawdownFromHighPct: null,
      greenCandleRatio: null,
      totalCandleVolumeUsd: parsed.reduce((acc, c) => acc + c.volume, 0),
      regime: 'THIN_OHLCV',
      fallbackUsed: false,
      citationId,
    };
  }

  const firstOpen = parsed[0].open;
  const lastClose = parsed[parsed.length - 1].close;
  const maxHigh = Math.max(...parsed.map((c) => c.high));
  const minLow = Math.min(...parsed.map((c) => c.low));
  const totalVol = parsed.reduce((acc, c) => acc + c.volume, 0);
  const greenCount = parsed.filter((c) => c.close >= c.open).length;

  const returnPct = ((lastClose - firstOpen) / firstOpen) * 100;
  const rangeVolatilityPct = minLow > 0 ? ((maxHigh - minLow) / minLow) * 100 : null;
  const drawdownFromHighPct = maxHigh > 0 ? ((lastClose - maxHigh) / maxHigh) * 100 : null;
  const greenCandleRatio = greenCount / parsed.length;

  let regime: MomentumRegime = 'STEADY';
  if (parsed.length < 4) {
    regime = 'THIN_OHLCV';
  } else if (returnPct >= 10 && greenCandleRatio >= 0.5) {
    regime = 'SURGING';
  } else if (returnPct <= -12 || (drawdownFromHighPct !== null && drawdownFromHighPct <= -20)) {
    regime = 'FADING';
  }

  return {
    poolAddress: pool.poolAddress,
    timeframeLabel,
    candles: parsed,
    candleCount: parsed.length,
    returnPct,
    rangeVolatilityPct,
    drawdownFromHighPct,
    greenCandleRatio,
    totalCandleVolumeUsd: totalVol,
    regime,
    fallbackUsed: false,
    citationId,
  };
}

export async function runFetchOhlcvTool(
  pool: ScreenedPool,
  settings: Pick<AgentSettings, 'coingeckoTier' | 'coingeckoApiKey'>,
  nextIds: { nextToolId: () => string; nextCitationId: () => string },
  options: {
    fetchImpl?: typeof fetch;
    bypassCache?: boolean;
    nowFn?: () => number;
    minPublicGapMs?: number;
  } = {},
): Promise<{
  momentum: OhlcvMomentum;
  toolCall: ToolCallRecord;
  citation?: Citation;
}> {
  const path = `/networks/solana/pools/${encodeURIComponent(pool.poolAddress)}/ohlcv/minute?aggregate=5&limit=24`;
  const res = await fetchCoinGeckoTracked<RawOhlcvPayload>(path, settings, options);
  const toolId = nextIds.nextToolId();

  if (res.ok && res.data?.data?.attributes?.ohlcv_list) {
    const rawList = res.data.data.attributes.ohlcv_list;
    const citationId = nextIds.nextCitationId();
    const momentum = computeOhlcvMetrics(pool, rawList, '5m x 24', citationId);
    const citation: Citation = {
      id: citationId,
      step: 'fetch_ohlcv_momentum',
      provider: 'coingecko',
      label: `CoinGecko 5m OHLCV (${pool.baseSymbol}/${pool.quoteSymbol})`,
      sourceUrl: res.sourceUrl,
      fetchedAtUtc: res.fetchedAtUtc,
      httpStatus: res.status,
      fallbackUsed: false,
      verifiedFields: ['ohlcv_candles', 'returnPct', 'rangeVolatilityPct', 'drawdownFromHighPct'],
    };
    const toolCall: ToolCallRecord = {
      id: toolId,
      step: 'fetch_ohlcv_momentum',
      toolName: 'fetch_ohlcv_momentum',
      provider: 'coingecko',
      method: 'GET',
      sourceUrl: res.sourceUrl,
      httpStatus: res.status,
      latencyMs: res.latencyMs,
      fetchedAtUtc: res.fetchedAtUtc,
      status: 'ok',
      fallbackUsed: false,
      summary: `Fetched ${momentum.candleCount} 5m candles for ${pool.baseSymbol} (regime: ${momentum.regime}).`,
      citationId,
    };
    return { momentum, toolCall, citation };
  }

  // Failure-safe fallback: never fabricate candles; fall back explicitly to pool scan 1h ticker citation.
  const fallbackReason = res.error ?? 'OHLCV endpoint returned empty payload';
  const momentum: OhlcvMomentum = {
    poolAddress: pool.poolAddress,
    timeframeLabel: '1h pool ticker fallback',
    candles: [],
    candleCount: 0,
    returnPct: pool.priceChange1hPct,
    rangeVolatilityPct: null,
    drawdownFromHighPct: null,
    greenCandleRatio: null,
    totalCandleVolumeUsd: null,
    regime: 'FALLBACK_TICKER',
    fallbackUsed: true,
    fallbackReason,
    citationId: pool.sourceCitationId,
  };

  const toolCall: ToolCallRecord = {
    id: toolId,
    step: 'fetch_ohlcv_momentum',
    toolName: 'fetch_ohlcv_momentum',
    provider: 'coingecko',
    method: 'GET',
    sourceUrl: res.sourceUrl,
    httpStatus: res.status,
    latencyMs: res.latencyMs,
    fetchedAtUtc: res.fetchedAtUtc,
    status: 'fallback',
    fallbackUsed: true,
    fallbackReason,
    errorMessage: res.error,
    summary: `OHLCV unavailable for ${pool.baseSymbol} (${fallbackReason}); fell back to cited pool 1h ticker.`,
    citationId: pool.sourceCitationId,
  };

  return { momentum, toolCall };
}

export async function runTokenInfoFallbackTool(
  mintAddress: string,
  symbol: string,
  settings: Pick<AgentSettings, 'coingeckoTier' | 'coingeckoApiKey'>,
  nextIds: { nextToolId: () => string; nextCitationId: () => string },
  options: {
    fetchImpl?: typeof fetch;
    bypassCache?: boolean;
    nowFn?: () => number;
    minPublicGapMs?: number;
  } = {},
): Promise<{
  top10Pct: number | null;
  gtScore: number | null;
  toolCall: ToolCallRecord;
  citation?: Citation;
}> {
  const path = `/networks/solana/tokens/${encodeURIComponent(mintAddress)}/info`;
  const res = await fetchCoinGeckoTracked<RawTokenInfoPayload>(path, settings, options);
  const toolId = nextIds.nextToolId();

  if (!res.ok || !res.data?.data?.attributes) {
    return {
      top10Pct: null,
      gtScore: null,
      toolCall: {
        id: toolId,
        step: 'verify_solana_rpc_authorities',
        toolName: 'coingecko_token_info_fallback',
        provider: 'coingecko',
        method: 'GET',
        sourceUrl: res.sourceUrl,
        httpStatus: res.status,
        latencyMs: res.latencyMs,
        fetchedAtUtc: res.fetchedAtUtc,
        status: 'error',
        fallbackUsed: true,
        fallbackReason: 'Fallback after Solana RPC secondary index unavailable',
        errorMessage: res.error ?? 'Token info unavailable',
        summary: `CoinGecko token info fallback unavailable for ${symbol} (${res.error ?? 'HTTP error'}).`,
      },
    };
  }

  const attr = res.data.data.attributes;
  const top10Pct = toNum(attr.holders?.distribution_percentage?.top_10);
  const gtScore = toNum(attr.gt_score);
  const citationId = nextIds.nextCitationId();

  const citation: Citation = {
    id: citationId,
    step: 'verify_solana_rpc_authorities',
    provider: 'coingecko',
    label: `CoinGecko Token Info (${symbol})`,
    sourceUrl: res.sourceUrl,
    fetchedAtUtc: res.fetchedAtUtc,
    httpStatus: res.status,
    fallbackUsed: true,
    verifiedFields: [
      ...(top10Pct !== null ? ['top10ConcentrationPct'] : []),
      ...(gtScore !== null ? ['gtScore'] : []),
    ],
  };

  const toolCall: ToolCallRecord = {
    id: toolId,
    step: 'verify_solana_rpc_authorities',
    toolName: 'coingecko_token_info_fallback',
    provider: 'coingecko',
    method: 'GET',
    sourceUrl: res.sourceUrl,
    httpStatus: res.status,
    latencyMs: res.latencyMs,
    fetchedAtUtc: res.fetchedAtUtc,
    status: top10Pct !== null ? 'fallback' : 'fallback',
    fallbackUsed: true,
    fallbackReason: 'Solana RPC getTokenLargestAccounts secondary index unavailable on public node',
    summary:
      top10Pct !== null
        ? `Fallback CoinGecko token info returned Top-10 ${top10Pct.toFixed(1)}% for ${symbol}.`
        : `Fallback CoinGecko token info returned gt_score=${gtScore !== null ? gtScore.toFixed(1) : 'null'}, top_10=null (fail-closed unverified).`,
    citationId,
  };

  return { top10Pct, gtScore, toolCall, citation };
}
