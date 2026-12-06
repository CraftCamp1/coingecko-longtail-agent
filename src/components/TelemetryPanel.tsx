import { formatUtcTime } from '../agent/format.ts';
import type {
  Citation,
  PlanStepId,
  PolicyRules,
  ToolCallRecord,
} from '../agent/types.ts';

export type AuditTab = 'trace' | 'citations' | 'rules';

interface TelemetryPanelProps {
  activeTab: AuditTab;
  onTabChange: (tab: AuditTab) => void;
  stepFilter: PlanStepId | 'all';
  onClearStepFilter: () => void;
  toolCalls: ToolCallRecord[];
  citations: Citation[];
  highlightedCitationId: string | null;
  rules: PolicyRules;
  onRulesChange: (next: PolicyRules) => void;
  onRescoreLocal: () => void;
  hasAlerts: boolean;
}

export function TelemetryPanel({
  activeTab,
  onTabChange,
  stepFilter,
  onClearStepFilter,
  toolCalls,
  citations,
  highlightedCitationId,
  rules,
  onRulesChange,
  onRescoreLocal,
  hasAlerts,
}: TelemetryPanelProps) {
  const filteredCalls =
    stepFilter === 'all' ? toolCalls : toolCalls.filter((t) => t.step === stepFilter);

  return (
    <aside className="telemetry-panel" aria-label="Agent audit telemetry">
      <div className="telemetry-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'trace'}
          className={`tab-btn ${activeTab === 'trace' ? 'active' : ''}`}
          onClick={() => onTabChange('trace')}
        >
          Tool Trace ({toolCalls.length})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'citations'}
          className={`tab-btn ${activeTab === 'citations' ? 'active' : ''}`}
          onClick={() => onTabChange('citations')}
        >
          Citations ({citations.length})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'rules'}
          className={`tab-btn ${activeTab === 'rules' ? 'active' : ''}`}
          onClick={() => onTabChange('rules')}
        >
          Alert Rules
        </button>
      </div>

      {activeTab === 'trace' && (
        <div className="telemetry-body">
          {stepFilter !== 'all' && (
            <div className="filter-banner">
              <span>
                Filtered to step <code className="mono">{stepFilter}</code>
              </span>
              <button type="button" className="btn-ghost btn-xs" onClick={onClearStepFilter}>
                Show all
              </button>
            </div>
          )}

          {filteredCalls.length === 0 ? (
            <p className="empty-note">Run an agent mission to inspect live CoinGecko and Solana RPC calls.</p>
          ) : (
            <ol className="trace-list">
              {filteredCalls.map((call) => (
                <li key={call.id} className={`trace-item trace-${call.status}`}>
                  <div className="trace-top">
                    <span className="trace-id mono">{call.id}</span>
                    <span className={`provider-pill prov-${call.provider}`}>
                      {call.provider === 'coingecko'
                        ? 'CoinGecko'
                        : call.provider === 'solana-rpc'
                          ? 'Solana RPC'
                          : call.provider === 'byok-llm'
                            ? 'BYOK LLM'
                            : 'Engine'}
                    </span>
                    <span className="trace-tool mono">{call.toolName}</span>
                    <span className={`http-pill status-${call.status}`}>
                      {call.method === 'LOCAL'
                        ? 'LOCAL'
                        : call.httpStatus > 0
                          ? `HTTP ${call.httpStatus}`
                          : 'ERR'}
                    </span>
                    <span className="trace-ms mono">{call.latencyMs}ms</span>
                  </div>
                  <p className="trace-summary">{call.summary}</p>
                  {call.fallbackUsed && call.fallbackReason && (
                    <p className="trace-fallback">Fallback: {call.fallbackReason}</p>
                  )}
                  <div className="trace-foot mono">
                    <span>{formatUtcTime(call.fetchedAtUtc)}</span>
                    {call.sourceUrl.startsWith('http') && (
                      <a href={call.sourceUrl} target="_blank" rel="noreferrer" className="trace-url">
                        {call.sourceUrl.replace(/^https?:\/\//, '').slice(0, 44)}
                      </a>
                    )}
                  </div>
                </li>
              ))}
            </ol>
          )}
        </div>
      )}

      {activeTab === 'citations' && (
        <div className="telemetry-body">
          {citations.length === 0 ? (
            <p className="empty-note">Verified citations appear here once a mission completes.</p>
          ) : (
            <ul className="citation-ledger">
              {citations.map((cit) => (
                <li
                  key={cit.id}
                  className={`citation-card ${highlightedCitationId === cit.id ? 'highlighted' : ''}`}
                >
                  <div className="cit-head">
                    <span className="cite-badge mono">[{cit.id}]</span>
                    <strong>{cit.label}</strong>
                    <span className={`http-pill status-${cit.fallbackUsed ? 'fallback' : 'ok'}`}>
                      HTTP {cit.httpStatus}
                    </span>
                  </div>
                  <div className="cit-meta mono">
                    <span>{formatUtcTime(cit.fetchedAtUtc)}</span>
                    {cit.fallbackUsed && <span className="fallback-tag">fallback</span>}
                  </div>
                  <a
                    href={cit.sourceUrl.split('#')[0]}
                    target="_blank"
                    rel="noreferrer"
                    className="cit-url mono"
                  >
                    {cit.sourceUrl}
                  </a>
                  {cit.verifiedFields.length > 0 && (
                    <div className="field-chips">
                      {cit.verifiedFields.map((f) => (
                        <span key={f} className="field-chip mono">
                          {f}
                        </span>
                      ))}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {activeTab === 'rules' && (
        <div className="telemetry-body">
          <div className="rules-form">
            <label className="rule-row">
              <span>Min Liquidity Floor (USD)</span>
              <input
                type="number"
                min={1000}
                step={5000}
                value={rules.minLiquidityUsd}
                onChange={(e) =>
                  onRulesChange({ ...rules, minLiquidityUsd: Math.max(1000, Number(e.target.value) || 0) })
                }
              />
            </label>
            <label className="rule-row">
              <span>Critical Reject Floor (USD)</span>
              <input
                type="number"
                min={500}
                step={1000}
                value={rules.criticalLiquidityUsd}
                onChange={(e) =>
                  onRulesChange({
                    ...rules,
                    criticalLiquidityUsd: Math.max(500, Number(e.target.value) || 0),
                  })
                }
              />
            </label>
            <label className="rule-row">
              <span>Max Top-10 Holder %</span>
              <input
                type="number"
                min={10}
                max={95}
                value={rules.maxTop10Pct}
                onChange={(e) =>
                  onRulesChange({ ...rules, maxTop10Pct: Math.max(10, Number(e.target.value) || 45) })
                }
              />
            </label>
            <label className="rule-row">
              <span>Max FDV / Liquidity Ratio</span>
              <input
                type="number"
                min={10}
                step={10}
                value={rules.maxFdvToLiq}
                onChange={(e) =>
                  onRulesChange({ ...rules, maxFdvToLiq: Math.max(10, Number(e.target.value) || 150) })
                }
              />
            </label>
            <label className="rule-check">
              <input
                type="checkbox"
                checked={rules.rejectActiveFreezeAuthority}
                onChange={(e) =>
                  onRulesChange({ ...rules, rejectActiveFreezeAuthority: e.target.checked })
                }
              />
              <span>Auto-REJECT active SPL Freeze Authority</span>
            </label>
            <label className="rule-check">
              <input
                type="checkbox"
                checked={rules.rejectActiveMintAuthority}
                onChange={(e) =>
                  onRulesChange({ ...rules, rejectActiveMintAuthority: e.target.checked })
                }
              />
              <span>Auto-REJECT active SPL Mint Authority</span>
            </label>
            <label className="rule-check">
              <input
                type="checkbox"
                checked={rules.failClosedOnUnverifiedRpc}
                onChange={(e) =>
                  onRulesChange({ ...rules, failClosedOnUnverifiedRpc: e.target.checked })
                }
              />
              <span>Fail-closed (block WATCH) when RPC fails</span>
            </label>

            <button
              type="button"
              className="btn-primary full-width"
              disabled={!hasAlerts}
              onClick={onRescoreLocal}
            >
              Re-Evaluate Current Mission (0 API Calls)
            </button>
          </div>
        </div>
      )}
    </aside>
  );
}
