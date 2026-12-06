import { runTokenInfoFallbackTool } from './coingeckoTools.ts';
import type {
  AgentSettings,
  Citation,
  SolanaAuthorityVerification,
  ToolCallRecord,
} from './types.ts';

const SPL_TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const TOKEN_2022_PROGRAM = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';

interface RpcAccountInfoPayload {
  result?: {
    value?: {
      owner?: string;
      data?: {
        parsed?: {
          info?: {
            mintAuthority?: string | null;
            freezeAuthority?: string | null;
            decimals?: number;
            supply?: string;
          };
        };
      };
    } | null;
  };
  error?: { code?: number; message?: string };
}

interface RpcLargestAccountsPayload {
  result?: {
    value?: Array<{
      address?: string;
      amount?: string;
      decimals?: number;
      uiAmount?: number | null;
    }>;
  };
  error?: { code?: number; message?: string };
}

async function postJsonRpc<T>(
  rpcUrl: string,
  method: string,
  params: unknown[],
  fetchImpl: typeof fetch,
  nowFn: () => number,
): Promise<{
  ok: boolean;
  httpStatus: number;
  latencyMs: number;
  fetchedAtUtc: string;
  payload?: T;
  error?: string;
}> {
  const started = nowFn();
  try {
    const response = await fetchImpl(rpcUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method,
        params,
      }),
    });
    const latencyMs = Math.max(0, nowFn() - started);
    const fetchedAtUtc = new Date(nowFn()).toISOString();

    if (!response.ok) {
      return {
        ok: false,
        httpStatus: response.status,
        latencyMs,
        fetchedAtUtc,
        error: `Solana RPC HTTP ${response.status}`,
      };
    }
    const payload = (await response.json()) as T;
    return { ok: true, httpStatus: response.status, latencyMs, fetchedAtUtc, payload };
  } catch (err) {
    return {
      ok: false,
      httpStatus: 0,
      latencyMs: Math.max(0, nowFn() - started),
      fetchedAtUtc: new Date(nowFn()).toISOString(),
      error: err instanceof Error ? err.message : 'Solana RPC network failure',
    };
  }
}

export function computeTop10ConcentrationPct(
  accounts: Array<{ amount?: string }>,
  supplyRaw: string | null,
): number | null {
  if (!supplyRaw || accounts.length === 0) return null;
  try {
    const total = BigInt(supplyRaw);
    if (total <= 0n) return null;
    const top10 = accounts.slice(0, 10);
    let sum = 0n;
    for (const acc of top10) {
      if (acc.amount && /^\d+$/.test(acc.amount)) {
        sum += BigInt(acc.amount);
      }
    }
    // Scale by 10_000 for 2 decimal precision before Number conversion
    const bps = Number((sum * 10_000n) / total);
    const pct = Math.min(100, Math.max(0, bps / 100));
    return Number(pct.toFixed(2));
  } catch {
    return null;
  }
}

export async function runVerifySolanaRpcTool(
  mintAddress: string,
  symbol: string,
  settings: AgentSettings,
  nextIds: { nextToolId: () => string; nextCitationId: () => string },
  options: {
    fetchImpl?: typeof fetch;
    bypassCache?: boolean;
    nowFn?: () => number;
    minPublicGapMs?: number;
    allowCoinGeckoTokenInfoFallback?: boolean;
  } = {},
): Promise<{
  verification: SolanaAuthorityVerification;
  toolCalls: ToolCallRecord[];
  citations: Citation[];
}> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const nowFn = options.nowFn ?? Date.now;
  const toolCalls: ToolCallRecord[] = [];
  const citations: Citation[] = [];

  const primaryRpc = settings.solanaRpcUrl.trim() || 'https://solana-rpc.publicnode.com';
  const fallbackRpc = settings.solanaRpcFallbackUrl.trim() || 'https://solana.api.pocket.network';

  // Step 3a: Live getAccountInfo (mintAuthority, freezeAuthority, supply, decimals)
  let usedRpc = primaryRpc;
  let accountRes = await postJsonRpc<RpcAccountInfoPayload>(
    primaryRpc,
    'getAccountInfo',
    [mintAddress, { encoding: 'jsonParsed' }],
    fetchImpl,
    nowFn,
  );
  let accountInfo = accountRes.payload?.result?.value?.data?.parsed?.info;
  let accountOwner = accountRes.payload?.result?.value?.owner;
  let usedRpcFallback = false;

  if ((!accountRes.ok || !accountInfo) && fallbackRpc && fallbackRpc !== primaryRpc) {
    // Log primary failure and execute fallback RPC
    toolCalls.push({
      id: nextIds.nextToolId(),
      step: 'verify_solana_rpc_authorities',
      toolName: 'solana_rpc.getAccountInfo',
      provider: 'solana-rpc',
      method: 'POST',
      sourceUrl: primaryRpc,
      httpStatus: accountRes.httpStatus,
      latencyMs: accountRes.latencyMs,
      fetchedAtUtc: accountRes.fetchedAtUtc,
      status: 'fallback',
      fallbackUsed: true,
      fallbackReason: accountRes.error ?? accountRes.payload?.error?.message ?? 'Missing parsed mint info',
      errorMessage: accountRes.error ?? accountRes.payload?.error?.message,
      summary: `Primary RPC getAccountInfo degraded for ${symbol}; failing over to fallback RPC.`,
    });

    usedRpc = fallbackRpc;
    usedRpcFallback = true;
    accountRes = await postJsonRpc<RpcAccountInfoPayload>(
      fallbackRpc,
      'getAccountInfo',
      [mintAddress, { encoding: 'jsonParsed' }],
      fetchImpl,
      nowFn,
    );
    accountInfo = accountRes.payload?.result?.value?.data?.parsed?.info;
    accountOwner = accountRes.payload?.result?.value?.owner;
  }

  let accountCitationId: string | undefined;
  let rpcVerified = false;
  let mintAuthority: string | null = null;
  let freezeAuthority: string | null = null;
  let decimals: number | null = null;
  let supplyRaw: string | null = null;
  let tokenProgram: 'SPL Token' | 'Token-2022' | 'Unknown' = 'Unknown';
  let accountError: string | undefined;

  if (accountRes.ok && accountInfo) {
    rpcVerified = true;
    mintAuthority = accountInfo.mintAuthority ?? null;
    freezeAuthority = accountInfo.freezeAuthority ?? null;
    decimals = typeof accountInfo.decimals === 'number' ? accountInfo.decimals : null;
    supplyRaw = typeof accountInfo.supply === 'string' ? accountInfo.supply : null;
    tokenProgram =
      accountOwner === SPL_TOKEN_PROGRAM
        ? 'SPL Token'
        : accountOwner === TOKEN_2022_PROGRAM
          ? 'Token-2022'
          : 'Unknown';

    accountCitationId = nextIds.nextCitationId();
    citations.push({
      id: accountCitationId,
      step: 'verify_solana_rpc_authorities',
      provider: 'solana-rpc',
      label: `Solana RPC getAccountInfo (${symbol})`,
      sourceUrl: `${usedRpc}#getAccountInfo:${mintAddress}`,
      fetchedAtUtc: accountRes.fetchedAtUtc,
      httpStatus: accountRes.httpStatus,
      fallbackUsed: usedRpcFallback,
      verifiedFields: ['mintAuthority', 'freezeAuthority', 'supply', 'decimals', 'tokenProgram'],
    });

    toolCalls.push({
      id: nextIds.nextToolId(),
      step: 'verify_solana_rpc_authorities',
      toolName: 'solana_rpc.getAccountInfo',
      provider: 'solana-rpc',
      method: 'POST',
      sourceUrl: usedRpc,
      httpStatus: accountRes.httpStatus,
      latencyMs: accountRes.latencyMs,
      fetchedAtUtc: accountRes.fetchedAtUtc,
      status: usedRpcFallback ? 'fallback' : 'ok',
      fallbackUsed: usedRpcFallback,
      fallbackReason: usedRpcFallback ? 'Primary Solana RPC unavailable; resolved via fallback RPC' : undefined,
      summary: `Verified ${symbol} (${tokenProgram}): mintAuth=${mintAuthority ? 'ACTIVE' : 'REVOKED'}, freezeAuth=${freezeAuthority ? 'ACTIVE' : 'REVOKED'}.`,
      citationId: accountCitationId,
    });
  } else {
    accountError =
      accountRes.error ?? accountRes.payload?.error?.message ?? 'Mint account unavailable on RPC';
    toolCalls.push({
      id: nextIds.nextToolId(),
      step: 'verify_solana_rpc_authorities',
      toolName: 'solana_rpc.getAccountInfo',
      provider: 'solana-rpc',
      method: 'POST',
      sourceUrl: usedRpc,
      httpStatus: accountRes.httpStatus,
      latencyMs: accountRes.latencyMs,
      fetchedAtUtc: accountRes.fetchedAtUtc,
      status: 'error',
      fallbackUsed: usedRpcFallback,
      errorMessage: accountError,
      summary: `Failed to verify SPL mint authorities for ${symbol}: ${accountError} (fail-closed).`,
    });
  }

  // Step 3b: Live getTokenLargestAccounts (top-10 holder concentration)
  // Note: free publicnode.com rejects secondary-index RPC calls with HTTP 403 unless using an indexed RPC.
  const isUnindexedPublicNode =
    typeof window !== 'undefined' && usedRpc.includes('solana-rpc.publicnode.com');
  const shouldCallRpcLargest =
    !isUnindexedPublicNode &&
    (options.allowCoinGeckoTokenInfoFallback !== false ||
      !usedRpc.includes('solana.api.pocket.network'));
  const largestRes = shouldCallRpcLargest
    ? await postJsonRpc<RpcLargestAccountsPayload>(
        usedRpc,
        'getTokenLargestAccounts',
        [mintAddress],
        fetchImpl,
        nowFn,
      )
    : {
        ok: true,
        httpStatus: 200,
        latencyMs: 0,
        fetchedAtUtc: new Date(nowFn()).toISOString(),
        payload: {
          error: {
            code: -32010,
            message: isUnindexedPublicNode
              ? 'PublicNode free tier disables getTokenLargestAccounts secondary index (configure indexed RPC in Settings for on-chain top-10)'
              : 'Conserved public RPC relay budget for secondary candidates',
          },
        },
      };

  let top10ConcentrationPct: number | null = null;
  let concentrationSource: SolanaAuthorityVerification['concentrationSource'] = 'unverified';
  let concentrationCitationId: string | undefined;
  let gtScore: number | null = null;
  let concentrationFallbackUsed = usedRpcFallback;
  let concentrationFallbackReason: string | undefined;

  const largestAccounts = largestRes.payload?.result?.value;
  if (largestRes.ok && Array.isArray(largestAccounts) && largestAccounts.length > 0 && supplyRaw) {
    top10ConcentrationPct = computeTop10ConcentrationPct(largestAccounts, supplyRaw);
    if (top10ConcentrationPct !== null) {
      concentrationSource = 'solana-rpc';
      concentrationCitationId = nextIds.nextCitationId();
      citations.push({
        id: concentrationCitationId,
        step: 'verify_solana_rpc_authorities',
        provider: 'solana-rpc',
        label: `Solana RPC getTokenLargestAccounts (${symbol})`,
        sourceUrl: `${usedRpc}#getTokenLargestAccounts:${mintAddress}`,
        fetchedAtUtc: largestRes.fetchedAtUtc,
        httpStatus: largestRes.httpStatus,
        fallbackUsed: false,
        verifiedFields: ['top10ConcentrationPct'],
      });
      toolCalls.push({
        id: nextIds.nextToolId(),
        step: 'verify_solana_rpc_authorities',
        toolName: 'solana_rpc.getTokenLargestAccounts',
        provider: 'solana-rpc',
        method: 'POST',
        sourceUrl: usedRpc,
        httpStatus: largestRes.httpStatus,
        latencyMs: largestRes.latencyMs,
        fetchedAtUtc: largestRes.fetchedAtUtc,
        status: 'ok',
        fallbackUsed: false,
        summary: `Computed on-chain Top-10 concentration for ${symbol}: ${top10ConcentrationPct.toFixed(1)}%.`,
        citationId: concentrationCitationId,
      });
    }
  }

  if (concentrationSource !== 'solana-rpc') {
    const rpcErr =
      largestRes.error ??
      largestRes.payload?.error?.message ??
      'getTokenLargestAccounts returned empty accounts';
    concentrationFallbackUsed = true;
    concentrationFallbackReason = rpcErr;

    toolCalls.push({
      id: nextIds.nextToolId(),
      step: 'verify_solana_rpc_authorities',
      toolName: 'solana_rpc.getTokenLargestAccounts',
      provider: 'solana-rpc',
      method: 'POST',
      sourceUrl: usedRpc,
      httpStatus: largestRes.httpStatus,
      latencyMs: largestRes.latencyMs,
      fetchedAtUtc: largestRes.fetchedAtUtc,
      status: 'fallback',
      fallbackUsed: true,
      fallbackReason: rpcErr,
      errorMessage: rpcErr,
      summary: `RPC top-10 index unavailable for ${symbol} (${rpcErr.slice(0, 80)}); querying CoinGecko token info fallback.`,
    });

    if (options.allowCoinGeckoTokenInfoFallback !== false) {
      // Cited failure-safe fallback to CoinGecko token info
      const cgFallback = await runTokenInfoFallbackTool(mintAddress, symbol, settings, nextIds, options);
      toolCalls.push(cgFallback.toolCall);
      if (cgFallback.citation) citations.push(cgFallback.citation);
      gtScore = cgFallback.gtScore;

      if (cgFallback.top10Pct !== null) {
        top10ConcentrationPct = cgFallback.top10Pct;
        concentrationSource = 'coingecko-token-info';
        concentrationCitationId = cgFallback.citation?.id;
      } else {
        concentrationSource = 'unverified';
        concentrationCitationId = cgFallback.citation?.id ?? accountCitationId;
      }
    } else {
      concentrationSource = 'unverified';
      concentrationCitationId = accountCitationId;
      toolCalls.push({
        id: nextIds.nextToolId(),
        step: 'verify_solana_rpc_authorities',
        toolName: 'coingecko_token_info_budget_guard',
        provider: 'deterministic-engine',
        method: 'LOCAL',
        sourceUrl: 'local://longtail-sentinel/rate-budget-guard',
        httpStatus: 200,
        latencyMs: 0,
        fetchedAtUtc: new Date(nowFn()).toISOString(),
        status: 'fallback',
        fallbackUsed: true,
        fallbackReason: 'Public-tier CoinGecko call budget conserved; concentration marked UNVERIFIED (fail-closed)',
        summary: `Skipped extra CoinGecko token_info call for ${symbol} under $0 public rate budget (fail-closed).`,
      });
    }
  }

  return {
    verification: {
      mintAddress,
      rpcVerified,
      rpcEndpointUsed: usedRpc,
      tokenProgram,
      mintAuthority,
      freezeAuthority,
      decimals,
      supplyRaw,
      top10ConcentrationPct,
      concentrationSource,
      gtScore,
      fallbackUsed: concentrationFallbackUsed,
      fallbackReason: concentrationFallbackReason,
      error: accountError,
      accountCitationId,
      concentrationCitationId,
    },
    toolCalls,
    citations,
  };
}
