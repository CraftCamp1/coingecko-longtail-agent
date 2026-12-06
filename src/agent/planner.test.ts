import { beforeEach, describe, expect, it } from 'vitest';
import { clearToolCache } from './coingeckoTools.ts';
import { runSentinelMission } from './planner.ts';
import { getDefaultSettings, POLICY_PRESETS } from './presets.ts';

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

const SAMPLE_POOLS_PAYLOAD = {
  data: [
    {
      id: 'solana_PoolAddr111111111111111111111111111111111',
      type: 'pool',
      attributes: {
        address: 'PoolAddr111111111111111111111111111111111',
        name: 'ALPHA / SOL',
        base_token_price_usd: '0.012',
        reserve_in_usd: '125000',
        fdv_usd: '2400000',
        market_cap_usd: '2400000',
        volume_usd: { h1: '18000', h24: '95000' },
        price_change_percentage: { h1: '7.5', h24: '14.2' },
        transactions: { h24: { buys: 210, sells: 185 } },
        pool_created_at: '2025-11-01T00:00:00Z',
      },
      relationships: {
        base_token: { data: { id: 'solana_MintAddr111111111111111111111111111111111', type: 'token' } },
        quote_token: { data: { id: 'solana_So11111111111111111111111111111111111111112', type: 'token' } },
        dex: { data: { id: 'raydium', type: 'dex' } },
      },
    },
  ],
  included: [
    {
      id: 'solana_MintAddr111111111111111111111111111111111',
      type: 'token',
      attributes: {
        address: 'MintAddr111111111111111111111111111111111',
        symbol: 'ALPHA',
      },
    },
    {
      id: 'solana_So11111111111111111111111111111111111111112',
      type: 'token',
      attributes: { symbol: 'SOL' },
    },
    {
      id: 'raydium',
      type: 'dex',
      attributes: { name: 'Raydium' },
    },
  ],
};

describe('runSentinelMission 5-step verifiable planner', () => {
  beforeEach(() => {
    clearToolCache();
  });

  it('executes all 5 steps in order with full citations and WATCH verdict', async () => {
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.includes('/new_pools')) {
        return jsonResponse(SAMPLE_POOLS_PAYLOAD);
      }
      if (url.includes('/ohlcv/minute')) {
        return jsonResponse({
          data: {
            attributes: {
              ohlcv_list: [
                [1700001200, 0.011, 0.013, 0.0108, 0.0124, 5000],
                [1700000900, 0.0105, 0.0112, 0.0104, 0.011, 4100],
                [1700000600, 0.0102, 0.0107, 0.0101, 0.0105, 3800],
                [1700000300, 0.01, 0.0104, 0.0099, 0.0102, 3000],
              ],
            },
          },
        });
      }
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as { method: string };
        if (body.method === 'getAccountInfo') {
          return jsonResponse({
            result: {
              value: {
                owner: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
                data: {
                  parsed: {
                    info: {
                      mintAuthority: null,
                      freezeAuthority: null,
                      decimals: 6,
                      supply: '1000000000000',
                    },
                  },
                },
              },
            },
          });
        }
        if (body.method === 'getTokenLargestAccounts') {
          return jsonResponse({
            result: {
              value: [{ amount: '120000000000' }, { amount: '80000000000' }],
            },
          });
        }
      }
      return jsonResponse({ error: 'unexpected' }, 404);
    };

    const report = await runSentinelMission(
      {
        feed: 'new_pools',
        maxCandidates: 1,
        policyPreset: 'balanced',
        rules: POLICY_PRESETS.balanced.rules,
        settings: getDefaultSettings(),
        pacingMs: 0,
      },
      { fetchImpl: mockFetch },
    );

    expect(report.fatalError).toBeUndefined();
    expect(report.steps.map((s) => s.id)).toEqual([
      'scan_new_pools',
      'fetch_ohlcv_momentum',
      'verify_solana_rpc_authorities',
      'score_rug_and_liquidity',
      'emit_cited_alerts',
    ]);
    expect(report.steps.every((s) => s.status === 'done')).toBe(true);
    expect(report.alerts).toHaveLength(1);
    expect(report.alerts[0].verdict).toBe('WATCH');
    expect(report.alerts[0].authority.top10ConcentrationPct).toBe(20);
    expect(report.alerts[0].authority.concentrationSource).toBe('solana-rpc');
    expect(report.citations.length).toBe(4);
    expect(report.citations.every((c) => c.sourceUrl && c.fetchedAtUtc && c.httpStatus === 200)).toBe(
      true,
    );
  });

  it('halts fail-closed on CoinGecko HTTP 429 rate limit during pool scan', async () => {
    const mockFetch: typeof fetch = async () =>
      jsonResponse({ error: 'rate limited' }, 429, { 'retry-after': '30' });

    const report = await runSentinelMission(
      {
        feed: 'new_pools',
        maxCandidates: 3,
        policyPreset: 'balanced',
        rules: POLICY_PRESETS.balanced.rules,
        settings: getDefaultSettings(),
        pacingMs: 0,
      },
      { fetchImpl: mockFetch },
    );

    expect(report.fatalError).toContain('429');
    expect(report.alerts).toHaveLength(0);
    expect(report.steps[0].status).toBe('failed');
    expect(report.steps[4].status).toBe('failed');
    expect(report.toolCalls[0].httpStatus).toBe(429);
  });

  it('executes failure-safe fallbacks when OHLCV returns 429 and RPC secondary index is unavailable', async () => {
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.includes('/new_pools')) {
        return jsonResponse(SAMPLE_POOLS_PAYLOAD);
      }
      if (url.includes('/ohlcv/minute')) {
        return jsonResponse({ error: 'rate limited' }, 429, { 'retry-after': '20' });
      }
      if (url.includes('/tokens/') && url.includes('/info')) {
        return jsonResponse({
          data: {
            attributes: {
              gt_score: 68.5,
              holders: { distribution_percentage: { top_10: '31.5' } },
            },
          },
        });
      }
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as { method: string };
        if (body.method === 'getAccountInfo') {
          return jsonResponse({
            result: {
              value: {
                owner: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
                data: {
                  parsed: {
                    info: {
                      mintAuthority: null,
                      freezeAuthority: null,
                      decimals: 6,
                      supply: '1000000000000',
                    },
                  },
                },
              },
            },
          });
        }
        if (body.method === 'getTokenLargestAccounts') {
          return jsonResponse({
            jsonrpc: '2.0',
            error: { code: -32010, message: 'excluded from account secondary indexes' },
            id: 1,
          });
        }
      }
      return jsonResponse({ error: 'unexpected' }, 404);
    };

    const report = await runSentinelMission(
      {
        feed: 'new_pools',
        maxCandidates: 1,
        policyPreset: 'balanced',
        rules: POLICY_PRESETS.balanced.rules,
        settings: getDefaultSettings(),
        pacingMs: 0,
      },
      { fetchImpl: mockFetch },
    );

    expect(report.fatalError).toBeUndefined();
    expect(report.fallbackCount).toBeGreaterThanOrEqual(2);
    expect(report.alerts[0].momentum.fallbackUsed).toBe(true);
    expect(report.alerts[0].momentum.regime).toBe('FALLBACK_TICKER');
    expect(report.alerts[0].authority.concentrationSource).toBe('coingecko-token-info');
    expect(report.alerts[0].authority.top10ConcentrationPct).toBe(31.5);
    expect(report.steps[1].status).toBe('degraded');
    expect(report.steps[2].status).toBe('degraded');
  });

  it('conserves CoinGecko public-tier quota via rate-budget guard and fails closed on extra candidates', async () => {
    const twoPoolsPayload = {
      ...SAMPLE_POOLS_PAYLOAD,
      data: [
        SAMPLE_POOLS_PAYLOAD.data[0],
        {
          ...SAMPLE_POOLS_PAYLOAD.data[0],
          id: 'solana_PoolAddr222222222222222222222222222222222',
          attributes: {
            ...SAMPLE_POOLS_PAYLOAD.data[0].attributes,
            address: 'PoolAddr222222222222222222222222222222222',
            name: 'BETA / SOL',
            reserve_in_usd: '80000',
          },
          relationships: {
            ...SAMPLE_POOLS_PAYLOAD.data[0].relationships,
            base_token: { data: { id: 'solana_MintAddr222222222222222222222222222222222', type: 'token' } },
          },
        },
      ],
    };

    let cgCalls = 0;
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.includes('geckoterminal.com')) {
        cgCalls += 1;
        if (url.includes('/new_pools')) return jsonResponse(twoPoolsPayload);
        if (url.includes('/ohlcv/minute')) {
          return jsonResponse({
            data: { attributes: { ohlcv_list: [[1700000600, 1, 1.1, 0.9, 1.05, 1000], [1700000300, 1, 1.05, 0.95, 1, 900]] } },
          });
        }
        if (url.includes('/info')) {
          return jsonResponse({ data: { attributes: { gt_score: 70, holders: { distribution_percentage: { top_10: '25' } } } } });
        }
      }
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as { method: string };
        if (body.method === 'getAccountInfo') {
          return jsonResponse({
            result: {
              value: {
                owner: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
                data: { parsed: { info: { mintAuthority: null, freezeAuthority: null, decimals: 6, supply: '1000000' } } },
              },
            },
          });
        }
        return jsonResponse({ error: { code: -32010, message: 'secondary index unavailable' } });
      }
      return jsonResponse({}, 404);
    };

    const report = await runSentinelMission(
      {
        feed: 'new_pools',
        maxCandidates: 2,
        policyPreset: 'balanced',
        rules: POLICY_PRESETS.balanced.rules,
        settings: getDefaultSettings(),
        pacingMs: 0,
        publicTierDetailBudget: 1,
      },
      { fetchImpl: mockFetch },
    );

    expect(cgCalls).toBe(3); // 1 scan + 1 ohlcv + 1 token_info fallback (candidate #2 budget-guarded!)
    expect(report.alerts).toHaveLength(2);
    expect(report.toolCalls.some((t) => t.toolName === 'fetch_ohlcv_budget_guard')).toBe(true);
    expect(report.toolCalls.some((t) => t.toolName === 'coingecko_token_info_budget_guard')).toBe(true);
  });
});
