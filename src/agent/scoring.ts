import { formatAgeHours, formatPct, formatUsd } from './format.ts';
import type {
  CitedAlert,
  CitedFact,
  OhlcvMomentum,
  PolicyRules,
  RugLiquidityScore,
  RuleTrigger,
  ScreenedPool,
  SolanaAuthorityVerification,
  Verdict,
} from './types.ts';

/**
 * Deterministic Rug & Liquidity risk engine (0 = lowest risk, 100 = highest risk).
 * Every score contribution binds directly to a verified Citation ID — zero hallucinated numbers.
 */
export function scoreRugAndLiquidity(
  pool: ScreenedPool,
  momentum: OhlcvMomentum,
  authority: SolanaAuthorityVerification,
  rules: PolicyRules,
): RugLiquidityScore {
  const triggers: RuleTrigger[] = [];
  const hardRejectReasons: string[] = [];
  let rawPoints = 0;
  let failClosedApplied = false;

  const poolCite = pool.sourceCitationId;
  const ohlcvCite = momentum.citationId;
  const authCite = authority.accountCitationId ?? poolCite;
  const concCite = authority.concentrationCitationId ?? authCite;

  // 1. Liquidity depth
  if (pool.reserveUsd < rules.criticalLiquidityUsd) {
    rawPoints += 35;
    const msg = `Critical shallow liquidity: ${formatUsd(pool.reserveUsd)} < ${formatUsd(rules.criticalLiquidityUsd)} critical floor.`;
    triggers.push({ code: 'LIQ_CRITICAL', severity: 'critical', points: 35, message: msg, citationId: poolCite });
    hardRejectReasons.push(msg);
  } else if (pool.reserveUsd < rules.minLiquidityUsd) {
    rawPoints += 18;
    triggers.push({
      code: 'LIQ_BELOW_POLICY',
      severity: 'warn',
      points: 18,
      message: `Liquidity ${formatUsd(pool.reserveUsd)} below ${formatUsd(rules.minLiquidityUsd)} policy floor.`,
      citationId: poolCite,
    });
  } else {
    triggers.push({
      code: 'LIQ_OK',
      severity: 'info',
      points: 0,
      message: `Liquidity ${formatUsd(pool.reserveUsd)} meets ${formatUsd(rules.minLiquidityUsd)} floor.`,
      citationId: poolCite,
    });
  }

  // 2. Live Solana RPC Mint & Freeze Authority checks (fail-closed if RPC unavailable)
  if (!authority.rpcVerified) {
    rawPoints += 25;
    failClosedApplied = rules.failClosedOnUnverifiedRpc;
    triggers.push({
      code: 'RPC_UNVERIFIED_FAIL_CLOSED',
      severity: 'critical',
      points: 25,
      message: `Solana RPC getAccountInfo failed (${authority.error ?? 'unavailable'}); fail-closed guard blocks WATCH verdict.`,
      citationId: poolCite,
    });
  } else {
    if (authority.freezeAuthority) {
      rawPoints += 35;
      const msg = `Active SPL Freeze Authority (${authority.freezeAuthority.slice(0, 6)}...) can freeze holder accounts.`;
      triggers.push({ code: 'FREEZE_AUTH_ACTIVE', severity: 'critical', points: 35, message: msg, citationId: authCite });
      if (rules.rejectActiveFreezeAuthority) {
        hardRejectReasons.push(msg);
      }
    }
    if (authority.mintAuthority) {
      rawPoints += 28;
      const msg = `Active SPL Mint Authority (${authority.mintAuthority.slice(0, 6)}...) allows uncapped supply dilution.`;
      triggers.push({ code: 'MINT_AUTH_ACTIVE', severity: 'critical', points: 28, message: msg, citationId: authCite });
      if (rules.rejectActiveMintAuthority) {
        hardRejectReasons.push(msg);
      }
    }
    if (!authority.freezeAuthority && !authority.mintAuthority) {
      triggers.push({
        code: 'AUTHORITIES_REVOKED',
        severity: 'info',
        points: 0,
        message: `Solana RPC confirmed both Mint & Freeze authorities are revoked (${authority.tokenProgram}).`,
        citationId: authCite,
      });
    }
  }

  // 3. Top-10 Holder Concentration (fail-closed if unverified)
  if (authority.top10ConcentrationPct !== null) {
    if (authority.top10ConcentrationPct > rules.maxTop10Pct) {
      const severe = authority.top10ConcentrationPct >= 70;
      const pts = severe ? 24 : 14;
      rawPoints += pts;
      triggers.push({
        code: 'TOP10_CONCENTRATED',
        severity: severe ? 'critical' : 'warn',
        points: pts,
        message: `Top-10 holder concentration ${authority.top10ConcentrationPct.toFixed(1)}% exceeds ${rules.maxTop10Pct}% limit (${authority.concentrationSource}).`,
        citationId: concCite,
      });
    } else {
      triggers.push({
        code: 'TOP10_OK',
        severity: 'info',
        points: 0,
        message: `Top-10 concentration ${authority.top10ConcentrationPct.toFixed(1)}% within ${rules.maxTop10Pct}% limit (${authority.concentrationSource}).`,
        citationId: concCite,
      });
    }
  } else {
    rawPoints += 12;
    triggers.push({
      code: 'TOP10_UNVERIFIED',
      severity: 'warn',
      points: 12,
      message: 'Top-10 concentration unverified on public RPC & CoinGecko token info (fail-closed +12 risk weight).',
      citationId: concCite,
    });
  }

  // 4. FDV / Liquidity stretch & 24h Volume / Liquidity wash check
  if (pool.fdvUsd !== null && pool.reserveUsd > 0) {
    const fdvToLiq = pool.fdvUsd / pool.reserveUsd;
    if (fdvToLiq > rules.maxFdvToLiq) {
      rawPoints += 15;
      triggers.push({
        code: 'FDV_LIQ_STRETCHED',
        severity: 'warn',
        points: 15,
        message: `FDV/Liquidity ratio ${fdvToLiq.toFixed(0)}x exceeds ${rules.maxFdvToLiq}x cap.`,
        citationId: poolCite,
      });
    }
  }

  if (pool.reserveUsd > 0) {
    const volToLiq = pool.volume24hUsd / pool.reserveUsd;
    if (volToLiq > 50) {
      rawPoints += 12;
      triggers.push({
        code: 'WASH_TURNOVER_HIGH',
        severity: 'warn',
        points: 12,
        message: `24h Volume/Liquidity turnover ${volToLiq.toFixed(1)}x signals potential bot churn.`,
        citationId: poolCite,
      });
    } else if (pool.volume24hUsd < 1_000) {
      rawPoints += 10;
      triggers.push({
        code: 'VOLUME_DEAD',
        severity: 'warn',
        points: 10,
        message: `Low 24h volume (${formatUsd(pool.volume24hUsd)}) indicates weak exit demand.`,
        citationId: poolCite,
      });
    }
  }

  // 5. Order-flow imbalance & OHLCV structure
  const totalTx = pool.buys24h + pool.sells24h;
  if (pool.buys24h >= 20 && pool.sells24h === 0) {
    rawPoints += 25;
    const msg = `Order-flow anomaly: ${pool.buys24h} buys and 0 sells in 24h (potential sell restriction).`;
    triggers.push({ code: 'ZERO_SELLS_HONEYPOT', severity: 'critical', points: 25, message: msg, citationId: poolCite });
    hardRejectReasons.push(msg);
  } else if (totalTx >= 20 && pool.sells24h / totalTx > 0.72) {
    rawPoints += 10;
    triggers.push({
      code: 'SELL_PRESSURE_HEAVY',
      severity: 'warn',
      points: 10,
      message: `Heavy sell skew: ${pool.sells24h} sells vs ${pool.buys24h} buys in 24h.`,
      citationId: poolCite,
    });
  }

  if (momentum.drawdownFromHighPct !== null && momentum.drawdownFromHighPct <= -25) {
    rawPoints += 10;
    triggers.push({
      code: 'OHLCV_SHARP_DRAWDOWN',
      severity: 'warn',
      points: 10,
      message: `5m OHLCV shows ${formatPct(momentum.drawdownFromHighPct)} drawdown from recent high.`,
      citationId: ohlcvCite,
    });
  } else if (momentum.fallbackUsed) {
    rawPoints += 6;
    triggers.push({
      code: 'OHLCV_FALLBACK_DEGRADED',
      severity: 'warn',
      points: 6,
      message: `OHLCV fell back to 1h ticker (${momentum.fallbackReason ?? 'unavailable'}); +6 uncertainty weight.`,
      citationId: ohlcvCite,
    });
  }

  // 6. Pool age maturity
  if (pool.ageHours !== null && pool.ageHours < 1) {
    rawPoints += 14;
    triggers.push({
      code: 'POOL_BRAND_NEW',
      severity: 'warn',
      points: 14,
      message: `Brand-new pool (${formatAgeHours(pool.ageHours)} old): elevated rug window.`,
      citationId: poolCite,
    });
  } else if (pool.ageHours !== null && pool.ageHours < 6) {
    rawPoints += 7;
    triggers.push({
      code: 'POOL_YOUNG',
      severity: 'warn',
      points: 7,
      message: `Young pool (${formatAgeHours(pool.ageHours)} old).`,
      citationId: poolCite,
    });
  }

  const totalScore = Math.max(0, Math.min(100, Math.round(rawPoints)));

  let verdict: Verdict = 'WATCH';
  if (hardRejectReasons.length > 0 || totalScore >= rules.rejectScoreMin) {
    verdict = 'REJECT';
  } else if (failClosedApplied || totalScore >= rules.flagScoreMin) {
    verdict = 'FLAG';
  }

  return {
    totalScore,
    verdict,
    hardRejectReasons,
    triggers,
    failClosedApplied,
  };
}

export function buildCitedAlert(
  pool: ScreenedPool,
  momentum: OhlcvMomentum,
  authority: SolanaAuthorityVerification,
  score: RugLiquidityScore,
): CitedAlert {
  const poolCite = pool.sourceCitationId;
  const ohlcvCite = momentum.citationId;
  const authCite = authority.accountCitationId ?? poolCite;
  const concCite = authority.concentrationCitationId ?? authCite;

  const facts: CitedFact[] = [
    {
      label: 'Pool Liquidity',
      value: formatUsd(pool.reserveUsd),
      citationId: poolCite,
      status: pool.reserveUsd < 5_000 ? 'critical' : pool.reserveUsd < 25_000 ? 'warn' : 'ok',
    },
    {
      label: '24h Volume',
      value: formatUsd(pool.volume24hUsd),
      citationId: poolCite,
      status: pool.volume24hUsd < 1_000 ? 'warn' : 'ok',
    },
    {
      label: momentum.fallbackUsed ? '1h Return (Fallback)' : `${momentum.timeframeLabel} Return`,
      value:
        momentum.returnPct !== null
          ? `${formatPct(momentum.returnPct, true)} (${momentum.regime})`
          : `N/A (${momentum.regime})`,
      citationId: ohlcvCite,
      status: momentum.fallbackUsed ? 'unverified' : momentum.regime === 'FADING' ? 'warn' : 'ok',
    },
    {
      label: 'Mint Authority',
      value: !authority.rpcVerified
        ? 'UNVERIFIED (RPC fail-closed)'
        : authority.mintAuthority
          ? 'ACTIVE (Mintable)'
          : 'REVOKED',
      citationId: authCite,
      status: !authority.rpcVerified
        ? 'unverified'
        : authority.mintAuthority
          ? 'critical'
          : 'ok',
    },
    {
      label: 'Freeze Authority',
      value: !authority.rpcVerified
        ? 'UNVERIFIED (RPC fail-closed)'
        : authority.freezeAuthority
          ? 'ACTIVE (Freezable)'
          : 'REVOKED',
      citationId: authCite,
      status: !authority.rpcVerified
        ? 'unverified'
        : authority.freezeAuthority
          ? 'critical'
          : 'ok',
    },
    {
      label: 'Top-10 Holders',
      value:
        authority.top10ConcentrationPct !== null
          ? `${authority.top10ConcentrationPct.toFixed(1)}% (${authority.concentrationSource})`
          : 'UNVERIFIED (fail-closed)',
      citationId: concCite,
      status:
        authority.top10ConcentrationPct === null
          ? 'unverified'
          : authority.top10ConcentrationPct > 45
            ? 'warn'
            : 'ok',
    },
  ];

  const citationSet = new Set<string>([poolCite, ohlcvCite]);
  if (authority.accountCitationId) citationSet.add(authority.accountCitationId);
  if (authority.concentrationCitationId) citationSet.add(authority.concentrationCitationId);
  const citationIds = Array.from(citationSet);

  const primaryRisk = score.triggers.find((t) => t.severity === 'critical') ??
    score.triggers.find((t) => t.severity === 'warn');

  const headline =
    score.verdict === 'REJECT'
      ? `REJECT ${pool.baseSymbol}/${pool.quoteSymbol} — Risk ${score.totalScore}/100`
      : score.verdict === 'FLAG'
        ? `FLAG ${pool.baseSymbol}/${pool.quoteSymbol} — Risk ${score.totalScore}/100`
        : `WATCH ${pool.baseSymbol}/${pool.quoteSymbol} — Risk ${score.totalScore}/100`;

  const rationale = primaryRisk
    ? primaryRisk.code.startsWith('LIQ_')
      ? `${primaryRisk.message} [${primaryRisk.citationId}] 24h volume ${formatUsd(pool.volume24hUsd)}, ${pool.buys24h} buys / ${pool.sells24h} sells [${poolCite}].`
      : `${primaryRisk.message} [${primaryRisk.citationId}] Liquidity ${formatUsd(pool.reserveUsd)}, 24h vol ${formatUsd(pool.volume24hUsd)} [${poolCite}].`
    : `All grounded liquidity, OHLCV (${momentum.regime}), and Solana RPC authority checks passed [${citationIds.join(', ')}].`;

  return {
    id: `alert-${pool.poolAddress.slice(0, 8)}`,
    pool,
    momentum,
    authority,
    score,
    verdict: score.verdict,
    headline,
    rationale,
    facts,
    citationIds,
  };
}
