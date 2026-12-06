import { describe, expect, it } from 'vitest';
import { POLICY_PRESETS } from './presets.ts';
import { buildCitedAlert, scoreRugAndLiquidity } from './scoring.ts';
import type { OhlcvMomentum, ScreenedPool, SolanaAuthorityVerification } from './types.ts';

function makeHealthyInputs(): {
  pool: ScreenedPool;
  momentum: OhlcvMomentum;
  authority: SolanaAuthorityVerification;
} {
  return {
    pool: {
      poolAddress: '3ne4mWqdYuNiYrYZC9TrA3FcfuFdErghH97vNPbjicr1',
      name: 'BONK / SOL',
      baseSymbol: 'BONK',
      quoteSymbol: 'SOL',
      baseMint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263',
      dexName: 'Raydium',
      priceUsd: 0.00002,
      reserveUsd: 420_000,
      fdvUsd: 12_000_000,
      marketCapUsd: 12_000_000,
      volume24hUsd: 260_000,
      volume1hUsd: 24_000,
      priceChange1hPct: 3.2,
      priceChange24hPct: 8.5,
      buys24h: 410,
      sells24h: 360,
      poolCreatedAt: '2024-01-01T00:00:00Z',
      ageHours: 720,
      sourceCitationId: 'C1',
    },
    momentum: {
      poolAddress: '3ne4mWqdYuNiYrYZC9TrA3FcfuFdErghH97vNPbjicr1',
      timeframeLabel: '5m x 24',
      candles: [
        { timestamp: 1, open: 1, high: 1.05, low: 0.99, close: 1.02, volume: 1000 },
        { timestamp: 2, open: 1.02, high: 1.06, low: 1.01, close: 1.04, volume: 1100 },
      ],
      candleCount: 2,
      returnPct: 4.0,
      rangeVolatilityPct: 7.0,
      drawdownFromHighPct: -1.8,
      greenCandleRatio: 1,
      totalCandleVolumeUsd: 2100,
      regime: 'STEADY',
      fallbackUsed: false,
      citationId: 'C2',
    },
    authority: {
      mintAddress: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263',
      rpcVerified: true,
      rpcEndpointUsed: 'https://solana.api.pocket.network',
      tokenProgram: 'SPL Token',
      mintAuthority: null,
      freezeAuthority: null,
      decimals: 5,
      supplyRaw: '880000000000000000',
      top10ConcentrationPct: 21.4,
      concentrationSource: 'solana-rpc',
      gtScore: 76,
      fallbackUsed: false,
      accountCitationId: 'C3',
      concentrationCitationId: 'C4',
    },
  };
}

describe('scoreRugAndLiquidity & buildCitedAlert', () => {
  it('emits WATCH with 0 risk score when all grounded checks pass', () => {
    const { pool, momentum, authority } = makeHealthyInputs();
    const score = scoreRugAndLiquidity(pool, momentum, authority, POLICY_PRESETS.balanced.rules);
    expect(score.totalScore).toBe(0);
    expect(score.verdict).toBe('WATCH');
    expect(score.failClosedApplied).toBe(false);

    const alert = buildCitedAlert(pool, momentum, authority, score);
    expect(alert.citationIds).toEqual(['C1', 'C2', 'C3', 'C4']);
    expect(alert.facts.every((f) => Boolean(f.citationId))).toBe(true);
  });

  it('auto-REJECTS active Freeze Authority regardless of healthy liquidity', () => {
    const { pool, momentum, authority } = makeHealthyInputs();
    authority.freezeAuthority = 'Freezer111111111111111111111111111111111111';
    const score = scoreRugAndLiquidity(pool, momentum, authority, POLICY_PRESETS.balanced.rules);
    expect(score.verdict).toBe('REJECT');
    expect(score.hardRejectReasons.length).toBeGreaterThan(0);
    expect(score.triggers.some((t) => t.code === 'FREEZE_AUTH_ACTIVE')).toBe(true);
  });

  it('fails closed (blocks WATCH -> FLAG) when Solana RPC verification fails', () => {
    const { pool, momentum, authority } = makeHealthyInputs();
    authority.rpcVerified = false;
    authority.error = 'RPC timeout';
    const score = scoreRugAndLiquidity(pool, momentum, authority, POLICY_PRESETS.balanced.rules);
    expect(score.failClosedApplied).toBe(true);
    expect(score.verdict).toBe('FLAG');
    expect(score.triggers.some((t) => t.code === 'RPC_UNVERIFIED_FAIL_CLOSED')).toBe(true);
  });

  it('auto-REJECTS zero-sell honeypot order flow and critical shallow liquidity', () => {
    const { pool, momentum, authority } = makeHealthyInputs();
    pool.buys24h = 45;
    pool.sells24h = 0;
    pool.reserveUsd = 1800;
    const score = scoreRugAndLiquidity(pool, momentum, authority, POLICY_PRESETS.balanced.rules);
    expect(score.verdict).toBe('REJECT');
    expect(score.triggers.some((t) => t.code === 'ZERO_SELLS_HONEYPOT')).toBe(true);
    expect(score.triggers.some((t) => t.code === 'LIQ_CRITICAL')).toBe(true);
  });

  it('enforces Strict Rug-Guard active mint authority hard reject', () => {
    const { pool, momentum, authority } = makeHealthyInputs();
    authority.mintAuthority = 'Minter1111111111111111111111111111111111111';
    const balanced = scoreRugAndLiquidity(pool, momentum, authority, POLICY_PRESETS.balanced.rules);
    const strict = scoreRugAndLiquidity(pool, momentum, authority, POLICY_PRESETS.strict.rules);
    expect(balanced.verdict).toBe('WATCH'); // 28 pts < 40 in balanced when everything else is pristine
    expect(strict.verdict).toBe('REJECT'); // strict auto-rejects active mint authority
  });
});
