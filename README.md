# LongTail Sentinel — Grounded Autonomous Solana Screening Agent

**Live Demo:** https://craftcamp1.github.io/coingecko-longtail-agent/

**Powered by CoinGecko API.** Built for **The Long Tail: A CoinGecko API Hackathon on Solana — Track 4 (AI Agents)** with a focus on **reliable grounded autonomy**.

## What It Does

Long-tail Solana pools move fast, and ungrounded LLM wrappers frequently hallucinate liquidity numbers, omit mint/freeze risks, or fail silently under public API rate limits. **LongTail Sentinel** executes a verifiable 5-step autonomous screening plan in both the browser and Node CLI with **zero paid LLM keys required**:

1. **`scan_new_pools`** — Scans live Solana trending pools, new pools, or a targeted SPL mint via CoinGecko's on-chain Solana API and selects top unique mint candidates.
2. **`fetch_ohlcv_momentum`** — Pulls live 5-minute OHLCV candles from CoinGecko to compute grounded return %, range volatility %, drawdown from high, and momentum regime (`SURGING` / `STEADY` / `FADING` / `THIN_OHLCV`).
3. **`verify_solana_rpc_authorities`** — Queries live Solana mainnet JSON-RPC (`getAccountInfo` with `jsonParsed` encoding + `getTokenLargestAccounts`) to verify SPL / Token-2022 **Mint Authority**, **Freeze Authority**, total supply, and top-10 holder concentration, with an audited fallback to CoinGecko token info when public RPC secondary indexes are restricted.
4. **`score_rug_and_liquidity`** — Applies deterministic, editable policy rules (`Balanced`, `Strict Rug-Guard`, `Momentum Watch`) with strict **fail-closed guards** (an unverified RPC response can never emit `WATCH`).
5. **`emit_cited_alerts`** — Emits deterministic `WATCH` / `FLAG` / `REJECT` alerts where every numeric claim binds to a clickable citation (`[C1]..[Cn]`) recording exact `sourceUrl`, `fetchedAtUtc`, and HTTP status, plus a live chronological Tool Call Trace and JSON evidence export.

Optional BYOK settings (stored strictly in local `localStorage` or `.env`) let operators plug in a CoinGecko Demo/Analyst key, a custom indexed Solana RPC (Helius/QuickNode), or an OpenAI-compatible LLM for grounded 2-sentence executive briefs.

## Screenshots

| Autonomous 5-Step Mission Dashboard | New Pools Evidence & Citations Ledger | Targeted BONK Grounded Audit |
| --- | --- | --- |
| ![Autonomous Mission Dashboard](docs/screenshots/01-autonomous-mission-dashboard.png) | ![New Pools Evidence and Citations](docs/screenshots/02-new-pools-evidence-citations.png) | ![BONK Single-Mint Audit](docs/screenshots/03-bonk-mint-grounded-audit.png) |

## How CoinGecko API Is Used

CoinGecko's Solana on-chain market data powers discovery, OHLCV momentum, and holder-distribution fallback across `src/agent/coingeckoTools.ts`, `src/agent/planner.ts`, and `scripts/verify-live-api.mjs`:

- `GET /networks/solana/new_pools?include=base_token,quote_token,dex&page=1` — discovers newly launched Solana pools with reserves, FDV, 24h volume, buy/sell counts, and creation timestamps.
- `GET /networks/solana/trending_pools?include=base_token,quote_token,dex&page=1` — scans active trending Solana pools for autonomous screening missions.
- `GET /networks/solana/tokens/{mint}/pools?include=base_token,quote_token,dex&page=1` — resolves top pools for any pasted Solana SPL mint (`BONK`, `WIF`, `JUP`, or arbitrary mint).
- `GET /networks/solana/pools/{pool}/ohlcv/minute?aggregate=5&limit=24` — fetches real 5-minute OHLCV candles to compute verified momentum return, volatility, drawdown, and SVG sparklines.
- `GET /networks/solana/tokens/{mint}/info` — provides cited `gt_score` and `holders.distribution_percentage.top_10` fallback when public Solana RPC nodes restrict secondary-index queries.

Tier routing in `src/agent/coingeckoTools.ts`:
- **Public tier (default, `$0`):** `https://api.geckoterminal.com/api/v2` with built-in public-tier rate-budget guard so default missions avoid HTTP 429 bursts.
- **Demo tier:** `https://api.coingecko.com/api/v3/onchain` (`x-cg-demo-api-key`).
- **Analyst / Pro tier:** `https://pro-api.coingecko.com/api/v3/onchain` (`x-cg-pro-api-key`).

## How Solana Is Used

- **Live On-Chain Authority Verification (`src/agent/solanaRpcTools.ts`):** Every screened candidate triggers read-only Solana mainnet JSON-RPC `getAccountInfo` (`encoding: "jsonParsed"`) against `VITE_SOLANA_RPC_URL` (default `https://solana.api.pocket.network`, with automatic failover to `https://solana-rpc.publicnode.com`) to verify SPL Token / Token-2022 **Mint Authority**, **Freeze Authority**, `supply`, and `decimals`.
- **On-Chain Holder Concentration (`src/agent/solanaRpcTools.ts`):** Calls `getTokenLargestAccounts` to compute exact top-10 concentration (`sum(top10) / totalSupply * 100`) on indexed Solana RPC nodes; when a public RPC reports secondary indexes unavailable, logs the exact RPC status and falls back to CoinGecko token info or marks concentration `UNVERIFIED (fail-closed)`.
- **Solana Explorer & DEX Deep Links:** Every cited alert links directly to Solscan (`/token/{mint}`) and GeckoTerminal (`/solana/pools/{pool}`).

## Local Development, CLI & Verification

Copy `.env.example` to `.env` if you want build-time or CLI overrides (no API keys required for `$0` public operation; never commit real keys):

```bash
cp .env.example .env
npm install
npm test             # Vitest unit suite (planner, citations, 429/RPC fail-closed, scoring)
npm run build        # Strict TypeScript check (tsc --noEmit) + Vite production build
npm run verify:live  # Real CoinGecko API + live Solana RPC HTTP 200 verification
npm run agent        # Run the 5-step autonomous screening agent from Node CLI
npm run agent -- --feed trending_pools --limit 3 --preset strict
npm run agent -- --mint DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263 --json
npm run dev          # Local Vite dev server
```

## Disclaimer

LongTail Sentinel produces deterministic, citation-backed informational risk alerts from public CoinGecko and Solana RPC data. It is not financial advice.
