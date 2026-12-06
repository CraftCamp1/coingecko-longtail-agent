import { describe, expect, it } from 'vitest';
import {
  buildCoinGeckoRequest,
  clearToolCache,
  computeOhlcvMetrics,
  fetchCoinGeckoTracked,
  looksLikeSolanaAddress,
} from './coingeckoTools.ts';
import { computeTop10ConcentrationPct } from './solanaRpcTools.ts';
import type { ScreenedPool } from './types.ts';

describe('coingeckoTools & solanaRpcTools helpers', () => {
  it('routes public, demo, and pro CoinGecko tiers with exact headers', () => {
    const pub = buildCoinGeckoRequest('/networks/solana/new_pools', {
      coingeckoTier: 'public',
      coingeckoApiKey: '',
    });
    expect(pub.url).toBe('https://api.geckoterminal.com/api/v2/networks/solana/new_pools');
    expect(pub.headers['x-cg-demo-api-key']).toBeUndefined();

    const demo = buildCoinGeckoRequest('/networks/solana/new_pools', {
      coingeckoTier: 'demo',
      coingeckoApiKey: 'CG-demo-123',
    });
    expect(demo.url).toBe('https://api.coingecko.com/api/v3/onchain/networks/solana/new_pools');
    expect(demo.headers['x-cg-demo-api-key']).toBe('CG-demo-123');

    const pro = buildCoinGeckoRequest('networks/solana/trending_pools', {
      coingeckoTier: 'pro',
      coingeckoApiKey: 'CG-pro-456',
    });
    expect(pro.url).toBe('https://pro-api.coingecko.com/api/v3/onchain/networks/solana/trending_pools');
    expect(pro.headers['x-cg-pro-api-key']).toBe('CG-pro-456');
  });

  it('validates Solana base58 mint addresses', () => {
    expect(looksLikeSolanaAddress('DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263')).toBe(true);
    expect(looksLikeSolanaAddress('not-a-mint')).toBe(false);
    expect(looksLikeSolanaAddress('0x1234567890abcdef1234567890abcdef12345678')).toBe(false);
  });

  it('computes exact top-10 concentration from Solana RPC raw token amounts', () => {
    const supply = '1000000000000';
    const accounts = [
      { amount: '200000000000' },
      { amount: '150000000000' },
      { amount: '50000000000' },
    ];
    expect(computeTop10ConcentrationPct(accounts, supply)).toBe(40);
    expect(computeTop10ConcentrationPct([], supply)).toBeNull();
    expect(computeTop10ConcentrationPct(accounts, '0')).toBeNull();
  });

  it('computes chronological OHLCV return, volatility, and SURGING regime', () => {
    const pool: ScreenedPool = {
      poolAddress: 'pool1',
      name: 'SOLX / SOL',
      baseSymbol: 'SOLX',
      quoteSymbol: 'SOL',
      baseMint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263',
      dexName: 'Raydium',
      priceUsd: 1.2,
      reserveUsd: 100_000,
      fdvUsd: 1_000_000,
      marketCapUsd: 1_000_000,
      volume24hUsd: 50_000,
      volume1hUsd: 10_000,
      priceChange1hPct: 12,
      priceChange24hPct: 20,
      buys24h: 120,
      sells24h: 90,
      poolCreatedAt: '2026-01-01T00:00:00Z',
      ageHours: 200,
      sourceCitationId: 'C1',
    };
    // Reverse order as GeckoTerminal returns newest-first
    const raw = [
      [1700001200, 1.15, 1.25, 1.14, 1.22, 4000],
      [1700000900, 1.10, 1.16, 1.08, 1.15, 3500],
      [1700000600, 1.05, 1.12, 1.04, 1.10, 3000],
      [1700000300, 1.00, 1.06, 0.99, 1.05, 2500],
    ];
    const m = computeOhlcvMetrics(pool, raw, '5m x 24', 'C2');
    expect(m.candleCount).toBe(4);
    expect(m.regime).toBe('SURGING');
    expect(m.returnPct).toBeCloseTo(22, 1);
    expect(m.candles[0].timestamp).toBe(1700000300);
    expect(m.candles[3].timestamp).toBe(1700001200);
  });

  it('records public pacer completion even when fetch throws a network/CORS error', async () => {
    clearToolCache();
    let calls = 0;
    const mockFetch: typeof fetch = async () => {
      calls += 1;
      if (calls === 1) throw new TypeError('Failed to fetch');
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };
    const first = await fetchCoinGeckoTracked(
      '/test/fail-once',
      { coingeckoTier: 'public', coingeckoApiKey: '' },
      { fetchImpl: mockFetch, minPublicGapMs: 0 },
    );
    expect(first.ok).toBe(false);
    expect(first.status).toBe(0);
    const second = await fetchCoinGeckoTracked<{ ok: boolean }>(
      '/test/after-fail',
      { coingeckoTier: 'public', coingeckoApiKey: '' },
      { fetchImpl: mockFetch, minPublicGapMs: 0 },
    );
    expect(second.ok).toBe(true);
    expect(second.data?.ok).toBe(true);
  });
});
