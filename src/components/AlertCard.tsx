import { useState } from 'react';
import { formatAgeHours, formatPct, formatUsd, shortAddress } from '../agent/format.ts';
import type { CitedAlert } from '../agent/types.ts';
import { OhlcvSparkline } from './OhlcvSparkline.tsx';

interface AlertCardProps {
  alert: CitedAlert;
  onSelectCitation: (citationId: string) => void;
}

export function AlertCard({ alert, onSelectCitation }: AlertCardProps) {
  const [expanded, setExpanded] = useState(false);
  const { pool, momentum, authority, score, verdict } = alert;
  const verdictClass = verdict.toLowerCase();

  return (
    <article className={`alert-card verdict-border-${verdictClass}`}>
      <header className="alert-card-head">
        <div className="alert-title-group">
          <span className={`verdict-pill verdict-${verdictClass}`}>{verdict}</span>
          <div>
            <h3 className="alert-pair">
              {pool.baseSymbol}
              <span className="pair-slash">/{pool.quoteSymbol}</span>
              <span className="dex-badge">{pool.dexName}</span>
            </h3>
            <div className="alert-meta-row">
              <span>Age {formatAgeHours(pool.ageHours)}</span>
              <span>·</span>
              <span title={pool.baseMint}>Mint {shortAddress(pool.baseMint, 5, 4)}</span>
              <span>·</span>
              <span>{authority.tokenProgram}</span>
            </div>
          </div>
        </div>

        <div className="alert-right-metrics">
          <OhlcvSparkline candles={momentum.candles} fallbackUsed={momentum.fallbackUsed} />
          <div className="score-box" title="0 = lowest risk, 100 = highest rug/liquidity risk">
            <span className="score-label">RISK</span>
            <strong className={`score-value verdict-text-${verdictClass}`}>
              {score.totalScore}
              <small>/100</small>
            </strong>
          </div>
        </div>
      </header>

      <p className="alert-rationale">{alert.rationale}</p>

      {alert.byokBrief && (
        <div className="byok-brief-box">
          <span className="byok-tag">BYOK Analyst Brief</span>
          <p>{alert.byokBrief}</p>
        </div>
      )}

      <div className="facts-grid">
        {alert.facts.map((fact) => (
          <div key={fact.label} className={`fact-cell fact-${fact.status}`}>
            <div className="fact-head">
              <span className="fact-label">{fact.label}</span>
              <button
                type="button"
                className="cite-chip"
                onClick={() => onSelectCitation(fact.citationId)}
                title={`Inspect citation ${fact.citationId}`}
              >
                [{fact.citationId}]
              </button>
            </div>
            <span className="fact-value">{fact.value}</span>
          </div>
        ))}
      </div>

      <footer className="alert-card-foot">
        <div className="alert-links">
          <a
            href={`https://www.geckoterminal.com/solana/pools/${pool.poolAddress}`}
            target="_blank"
            rel="noreferrer"
          >
            GeckoTerminal
          </a>
          <a
            href={`https://solscan.io/token/${pool.baseMint}`}
            target="_blank"
            rel="noreferrer"
          >
            Solscan
          </a>
          <span className="citation-list-inline">
            Citations:{' '}
            {alert.citationIds.map((cid) => (
              <button
                key={cid}
                type="button"
                className="cite-chip"
                onClick={() => onSelectCitation(cid)}
              >
                [{cid}]
              </button>
            ))}
          </span>
        </div>

        <button
          type="button"
          className="btn-ghost btn-sm inspect-evidence-btn"
          onClick={() => setExpanded((prev) => !prev)}
          aria-expanded={expanded}
        >
          {expanded ? 'Hide Evidence' : `Inspect Evidence (${score.triggers.length})`}
        </button>
      </footer>

      {expanded && (
        <div className="evidence-drawer">
          <div className="evidence-subgrid">
            <div>
              <h4>Deterministic Rule Triggers</h4>
              <ul className="trigger-list">
                {score.triggers.map((t) => (
                  <li key={`${t.code}-${t.message}`} className={`trigger-item sev-${t.severity}`}>
                    <span className="trigger-pts">
                      {t.points > 0 ? `+${t.points}` : '0'}
                    </span>
                    <span className="trigger-msg">{t.message}</span>
                    <button
                      type="button"
                      className="cite-chip"
                      onClick={() => onSelectCitation(t.citationId)}
                    >
                      [{t.citationId}]
                    </button>
                  </li>
                ))}
              </ul>
            </div>

            <div className="evidence-raw-box">
              <h4>Grounded Telemetry Snapshot</h4>
              <dl className="kv-list">
                <div>
                  <dt>Pool Address</dt>
                  <dd className="mono">{pool.poolAddress}</dd>
                </div>
                <div>
                  <dt>Base Mint</dt>
                  <dd className="mono">{pool.baseMint}</dd>
                </div>
                <div>
                  <dt>FDV / Price</dt>
                  <dd>
                    {formatUsd(pool.fdvUsd)} · {formatUsd(pool.priceUsd)}
                  </dd>
                </div>
                <div>
                  <dt>24h Orders</dt>
                  <dd>
                    {pool.buys24h} buys / {pool.sells24h} sells
                  </dd>
                </div>
                <div>
                  <dt>OHLCV Range / DD</dt>
                  <dd>
                    {momentum.candleCount} candles · Vol {formatPct(momentum.rangeVolatilityPct)} · DD{' '}
                    {formatPct(momentum.drawdownFromHighPct)}
                  </dd>
                </div>
                <div>
                  <dt>Solana RPC Endpoint</dt>
                  <dd className="mono">{authority.rpcEndpointUsed}</dd>
                </div>
                <div>
                  <dt>Supply / Decimals</dt>
                  <dd className="mono">
                    {authority.supplyRaw ?? 'N/A'} (dec {authority.decimals ?? 'N/A'})
                  </dd>
                </div>
              </dl>
            </div>
          </div>
        </div>
      )}
    </article>
  );
}
