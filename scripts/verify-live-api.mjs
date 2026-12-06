/**
 * Real live-API verification script (zero mocks).
 * Runs the full 5-step LongTail Sentinel planner against live CoinGecko GeckoTerminal Solana API
 * + live Solana mainnet JSON-RPC (getAccountInfo & getTokenLargestAccounts), plus direct endpoint probes.
 */

import { runSentinelMission } from '../src/agent/planner.ts';
import { getDefaultSettings, POLICY_PRESETS } from '../src/agent/presets.ts';

const BONK_MINT = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263';
const BASE = 'https://api.geckoterminal.com/api/v2';
const SOLANA_RPC = process.env.VITE_SOLANA_RPC_URL || 'https://solana.api.pocket.network';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function checkGet(label, url) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const started = Date.now();
    const res = await fetch(url, {
      headers: { Accept: 'application/json;version=20230302' },
    });
    const ms = Date.now() - started;
    if (res.status === 429 && attempt < 4) {
      await sleep(6500);
      continue;
    }
    if (!res.ok) {
      throw new Error(`${label} returned HTTP ${res.status}`);
    }
    const json = await res.json();
    return { label, status: res.status, ms, json };
  }
  throw new Error(`${label} exhausted retries`);
}

async function main() {
  const checks = [];

  // 1. Live CoinGecko endpoints (paced politely for $0 public tier)
  const newPools = await checkGet(
    'new_pools',
    `${BASE}/networks/solana/new_pools?include=base_token,quote_token,dex&page=1`,
  );
  const samplePool = newPools.json?.data?.[0];
  const samplePoolAddr = samplePool?.attributes?.address;
  if (!samplePoolAddr) throw new Error('new_pools returned 0 pools');
  checks.push({
    label: 'new_pools',
    status: newPools.status,
    ms: newPools.ms,
    records: newPools.json.data.length,
    sample: samplePool.attributes.name,
  });

  await sleep(6500);
  const trending = await checkGet(
    'trending_pools',
    `${BASE}/networks/solana/trending_pools?include=base_token,quote_token,dex&page=1`,
  );
  if (!trending.json?.data?.length) throw new Error('trending_pools returned 0 pools');
  checks.push({
    label: 'trending_pools',
    status: trending.status,
    ms: trending.ms,
    records: trending.json.data.length,
    sample: trending.json.data[0].attributes.name,
  });

  await sleep(6500);
  const ohlcv = await checkGet(
    'ohlcv_5m',
    `${BASE}/networks/solana/pools/${samplePoolAddr}/ohlcv/minute?aggregate=5&limit=12`,
  );
  checks.push({
    label: 'ohlcv_5m',
    status: ohlcv.status,
    ms: ohlcv.ms,
    candles: ohlcv.json?.data?.attributes?.ohlcv_list?.length ?? 0,
  });

  await sleep(6500);
  const tokenInfo = await checkGet(
    'token_info_bonk',
    `${BASE}/networks/solana/tokens/${BONK_MINT}/info`,
  );
  checks.push({
    label: 'token_info_bonk',
    status: tokenInfo.status,
    ms: tokenInfo.ms,
    gtScore: tokenInfo.json?.data?.attributes?.gt_score ?? null,
    top10Pct: tokenInfo.json?.data?.attributes?.holders?.distribution_percentage?.top_10 ?? null,
  });

  // 2. Live Solana mainnet RPC getAccountInfo + getTokenLargestAccounts
  const rpcStarted = Date.now();
  const acctRes = await fetch(SOLANA_RPC, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'getAccountInfo',
      params: [BONK_MINT, { encoding: 'jsonParsed' }],
    }),
  });
  const acctMs = Date.now() - rpcStarted;
  if (!acctRes.ok) throw new Error(`Solana RPC getAccountInfo HTTP ${acctRes.status}`);
  const acctJson = await acctRes.json();
  const parsedInfo = acctJson?.result?.value?.data?.parsed?.info;
  if (!parsedInfo) throw new Error('Solana RPC getAccountInfo missing parsed info');

  const largestStarted = Date.now();
  const largestRes = await fetch(SOLANA_RPC, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 2,
      method: 'getTokenLargestAccounts',
      params: [BONK_MINT],
    }),
  });
  const largestMs = Date.now() - largestStarted;
  if (!largestRes.ok) throw new Error(`Solana RPC getTokenLargestAccounts HTTP ${largestRes.status}`);
  const largestJson = await largestRes.json().catch(() => ({}));

  // 3. End-to-end 5-step autonomous mission verification (paced for $0 public tier)
  await sleep(6500);
  const mission = await runSentinelMission({
    feed: 'new_pools',
    maxCandidates: 2,
    policyPreset: 'balanced',
    rules: POLICY_PRESETS.balanced.rules,
    settings: getDefaultSettings(),
    bypassCache: true,
    pacingMs: 6500,
    publicTierDetailBudget: 1,
  });

  if (mission.fatalError || mission.alerts.length === 0) {
    throw new Error(`End-to-end agent mission failed: ${mission.fatalError ?? '0 alerts'}`);
  }

  console.log(
    JSON.stringify(
      {
        checkedAtUtc: new Date().toISOString(),
        coingeckoEndpoints: checks,
        solanaRpc: {
          endpoint: SOLANA_RPC,
          getAccountInfo: {
            status: acctRes.status,
            ms: acctMs,
            mintAuthority: parsedInfo.mintAuthority,
            freezeAuthority: parsedInfo.freezeAuthority,
            decimals: parsedInfo.decimals,
          },
          getTokenLargestAccounts: {
            status: largestRes.status,
            ms: largestMs,
            accountsCount: largestJson?.result?.value?.length ?? 0,
            rpcError: largestJson?.error?.message ?? null,
          },
        },
        agentMissionSmoke: {
          missionId: mission.missionId,
          alerts: mission.alerts.length,
          citations: mission.citations.length,
          toolCalls: mission.toolCalls.length,
          verdictCounts: mission.verdictCounts,
          sampleHeadline: mission.alerts[0].headline,
        },
      },
      null,
      2,
    ),
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
