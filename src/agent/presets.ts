import type { AgentSettings, CoinGeckoTier, PolicyPreset, PolicyRules } from './types.ts';

const SETTINGS_STORAGE_KEY = 'longtail_sentinel_settings_v1';

export const POLICY_PRESETS: Record<PolicyPreset, { label: string; description: string; rules: PolicyRules }> = {
  balanced: {
    label: 'Balanced',
    description: 'Flags thin pools & high concentration; rejects active freeze authority or >=70 risk score.',
    rules: {
      minLiquidityUsd: 25_000,
      criticalLiquidityUsd: 5_000,
      maxTop10Pct: 45,
      maxFdvToLiq: 150,
      rejectActiveMintAuthority: false,
      rejectActiveFreezeAuthority: true,
      failClosedOnUnverifiedRpc: true,
      flagScoreMin: 40,
      rejectScoreMin: 70,
    },
  },
  strict: {
    label: 'Strict Rug-Guard',
    description: 'Zero tolerance for active mint/freeze authority, thin liquidity (<$50K), or >30% top-10 concentration.',
    rules: {
      minLiquidityUsd: 50_000,
      criticalLiquidityUsd: 15_000,
      maxTop10Pct: 30,
      maxFdvToLiq: 80,
      rejectActiveMintAuthority: true,
      rejectActiveFreezeAuthority: true,
      failClosedOnUnverifiedRpc: true,
      flagScoreMin: 30,
      rejectScoreMin: 60,
    },
  },
  momentum: {
    label: 'Momentum Watch',
    description: 'Lower liquidity floor ($15K) to surface early surges while keeping freeze & RPC fail-closed guards active.',
    rules: {
      minLiquidityUsd: 15_000,
      criticalLiquidityUsd: 3_000,
      maxTop10Pct: 55,
      maxFdvToLiq: 250,
      rejectActiveMintAuthority: false,
      rejectActiveFreezeAuthority: true,
      failClosedOnUnverifiedRpc: true,
      flagScoreMin: 45,
      rejectScoreMin: 75,
    },
  },
};

function readEnv(key: string): string {
  // Browser (Vite)
  try {
    const metaEnv = (import.meta as unknown as { env?: Record<string, string | undefined> }).env;
    if (metaEnv && typeof metaEnv[key] === 'string') return metaEnv[key] ?? '';
  } catch {
    // ignore
  }
  // Node CLI
  if (typeof process !== 'undefined' && process.env && typeof process.env[key] === 'string') {
    return process.env[key] ?? '';
  }
  return '';
}

export function getDefaultSettings(): AgentSettings {
  const tierRaw = readEnv('VITE_COINGECKO_API_TIER') || 'public';
  const apiKey = readEnv('VITE_COINGECKO_API_KEY') || '';
  const coingeckoTier: CoinGeckoTier =
    apiKey && (tierRaw === 'demo' || tierRaw === 'pro') ? tierRaw : 'public';

  return {
    coingeckoTier,
    coingeckoApiKey: apiKey,
    solanaRpcUrl: readEnv('VITE_SOLANA_RPC_URL') || 'https://solana-rpc.publicnode.com',
    solanaRpcFallbackUrl:
      readEnv('VITE_SOLANA_RPC_FALLBACK_URL') || 'https://solana.api.pocket.network',
    byokBaseUrl: readEnv('VITE_BYOK_LLM_BASE_URL') || '',
    byokModel: readEnv('VITE_BYOK_LLM_MODEL') || '',
    byokApiKey: readEnv('VITE_BYOK_LLM_API_KEY') || '',
  };
}

export function loadAgentSettings(): AgentSettings {
  const defaults = getDefaultSettings();
  if (typeof window === 'undefined' || !window.localStorage) return defaults;
  try {
    const raw = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<AgentSettings>;
    const tier: CoinGeckoTier =
      parsed.coingeckoTier === 'demo' ||
      parsed.coingeckoTier === 'pro' ||
      parsed.coingeckoTier === 'public'
        ? parsed.coingeckoTier
        : defaults.coingeckoTier;
    return {
      coingeckoTier: tier,
      coingeckoApiKey:
        typeof parsed.coingeckoApiKey === 'string' ? parsed.coingeckoApiKey.trim() : defaults.coingeckoApiKey,
      solanaRpcUrl:
        typeof parsed.solanaRpcUrl === 'string' && parsed.solanaRpcUrl.startsWith('http')
          ? parsed.solanaRpcUrl.trim()
          : defaults.solanaRpcUrl,
      solanaRpcFallbackUrl:
        typeof parsed.solanaRpcFallbackUrl === 'string' && parsed.solanaRpcFallbackUrl.startsWith('http')
          ? parsed.solanaRpcFallbackUrl.trim()
          : defaults.solanaRpcFallbackUrl,
      byokBaseUrl:
        typeof parsed.byokBaseUrl === 'string' ? parsed.byokBaseUrl.trim() : defaults.byokBaseUrl,
      byokModel: typeof parsed.byokModel === 'string' ? parsed.byokModel.trim() : defaults.byokModel,
      byokApiKey:
        typeof parsed.byokApiKey === 'string' ? parsed.byokApiKey.trim() : defaults.byokApiKey,
    };
  } catch {
    return defaults;
  }
}

export function saveAgentSettings(settings: AgentSettings): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota errors
  }
}
