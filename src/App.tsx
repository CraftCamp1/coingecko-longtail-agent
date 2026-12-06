import { useCallback, useEffect, useRef, useState } from 'react';
import { formatUtcTime } from './agent/format.ts';
import { PLAN_STEP_DEFINITIONS, runSentinelMission } from './agent/planner.ts';
import { loadAgentSettings, POLICY_PRESETS, saveAgentSettings } from './agent/presets.ts';
import { buildCitedAlert, scoreRugAndLiquidity } from './agent/scoring.ts';
import type {
  AgentMissionReport,
  AgentSettings,
  FeedMode,
  PlanStepId,
  PolicyPreset,
  PolicyRules,
  Verdict,
} from './agent/types.ts';
import { AlertCard } from './components/AlertCard.tsx';
import { SettingsModal } from './components/SettingsModal.tsx';
import { TelemetryPanel, type AuditTab } from './components/TelemetryPanel.tsx';

const QUICK_MINTS: Array<{ label: string; mint: string }> = [
  { label: 'BONK', mint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263' },
  { label: 'WIF', mint: 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm' },
  { label: 'JUP', mint: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN' },
];

export function App() {
  const [settings, setSettings] = useState<AgentSettings>(() => loadAgentSettings());
  const [feed, setFeed] = useState<FeedMode>('trending_pools');
  const [targetMint, setTargetMint] = useState('');
  const [maxCandidates, setMaxCandidates] = useState<number>(3);
  const [policyPreset, setPolicyPreset] = useState<PolicyPreset>('balanced');
  const [rules, setRules] = useState<PolicyRules>(() => POLICY_PRESETS.balanced.rules);

  const [report, setReport] = useState<AgentMissionReport | null>(null);
  const [running, setRunning] = useState(false);
  const [verdictFilter, setVerdictFilter] = useState<Verdict | 'ALL'>('ALL');
  const [stepFilter, setStepFilter] = useState<PlanStepId | 'all'>('all');
  const [auditTab, setAuditTab] = useState<AuditTab>('trace');
  const [highlightedCitationId, setHighlightedCitationId] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const runSeqRef = useRef(0);
  const bootedRef = useRef(false);

  const executeMission = useCallback(
    async (overrides?: {
      feed?: FeedMode;
      targetMint?: string;
      maxCandidates?: number;
      policyPreset?: PolicyPreset;
      rules?: PolicyRules;
      settings?: AgentSettings;
      bypassCache?: boolean;
    }) => {
      const seq = ++runSeqRef.current;
      const activeFeed = overrides?.feed ?? feed;
      const activeMint = overrides?.targetMint ?? targetMint;
      const activeMax = overrides?.maxCandidates ?? maxCandidates;
      const activePreset = overrides?.policyPreset ?? policyPreset;
      const activeRules = overrides?.rules ?? rules;
      const activeSettings = overrides?.settings ?? settings;

      setRunning(true);
      setStepFilter('all');
      setHighlightedCitationId(null);

      try {
        const finalReport = await runSentinelMission(
          {
            feed: activeFeed,
            targetMint: activeFeed === 'single_mint' ? activeMint : undefined,
            maxCandidates: activeFeed === 'single_mint' ? 1 : activeMax,
            policyPreset: activePreset,
            rules: activeRules,
            settings: activeSettings,
            bypassCache: overrides?.bypassCache ?? false,
            pacingMs: activeSettings.coingeckoTier === 'public' ? 9500 : 150,
          },
          {
            onUpdate: (snapshot) => {
              if (runSeqRef.current === seq) {
                setReport(snapshot);
              }
            },
          },
        );
        if (runSeqRef.current === seq) {
          setReport(finalReport);
        }
      } finally {
        if (runSeqRef.current === seq) {
          setRunning(false);
        }
      }
    },
    [feed, targetMint, maxCandidates, policyPreset, rules, settings],
  );

  useEffect(() => {
    if (bootedRef.current) return;
    bootedRef.current = true;
    void executeMission();
  }, [executeMission]);

  const handlePresetChange = (nextPreset: PolicyPreset) => {
    setPolicyPreset(nextPreset);
    setRules(POLICY_PRESETS[nextPreset].rules);
  };

  const handleSaveSettings = (next: AgentSettings) => {
    setSettings(next);
    saveAgentSettings(next);
  };

  const handleRescoreLocal = () => {
    if (!report || report.alerts.length === 0) return;
    const verdictOrder: Record<Verdict, number> = { WATCH: 0, FLAG: 1, REJECT: 2 };
    const updatedAlerts = report.alerts
      .map((a) => {
        const nextScore = scoreRugAndLiquidity(a.pool, a.momentum, a.authority, rules);
        const rebuilt = buildCitedAlert(a.pool, a.momentum, a.authority, nextScore);
        if (a.byokBrief) rebuilt.byokBrief = a.byokBrief;
        return rebuilt;
      })
      .sort((a, b) =>
        verdictOrder[a.verdict] !== verdictOrder[b.verdict]
          ? verdictOrder[a.verdict] - verdictOrder[b.verdict]
          : a.score.totalScore - b.score.totalScore,
      );

    const verdictCounts: Record<Verdict, number> = { WATCH: 0, FLAG: 0, REJECT: 0 };
    for (const a of updatedAlerts) verdictCounts[a.verdict] += 1;

    setReport({
      ...report,
      rules,
      alerts: updatedAlerts,
      verdictCounts,
    });
  };

  const handleSelectCitation = (citationId: string) => {
    setAuditTab('citations');
    setHighlightedCitationId(citationId);
  };

  const handleExportEvidence = () => {
    if (!report) return;
    const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `longtail-sentinel-${report.missionId}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleMintSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!targetMint.trim()) return;
    setFeed('single_mint');
    void executeMission({ feed: 'single_mint', targetMint: targetMint.trim() });
  };

  const visibleAlerts =
    report?.alerts.filter((a) => verdictFilter === 'ALL' || a.verdict === verdictFilter) ?? [];

  const steps = report?.steps ?? PLAN_STEP_DEFINITIONS.map((d) => ({
    ...d,
    status: 'pending' as const,
    latencyMs: 0,
    toolCallCount: 0,
    citationCount: 0,
    fallbackCount: 0,
    errorCount: 0,
    note: 'Queued',
  }));

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand-block">
          <div className="brand-mark" aria-hidden="true">
            <svg width="24" height="24" viewBox="0 0 32 32" fill="none">
              <path
                d="M16 4L26 9V16.5C26 22.3 21.7 26.6 16 28.5C10.3 26.6 6 22.3 6 16.5V9L16 4Z"
                stroke="#10b981"
                strokeWidth="2"
                fill="rgba(16,185,129,0.14)"
              />
              <path
                d="M11 16.5L14.5 20L21 13"
                stroke="#38bdf8"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </div>
          <div>
            <div className="brand-title-row">
              <h1>LongTail Sentinel</h1>
              <span className="cg-badge">Powered by CoinGecko API</span>
            </div>
            <p className="brand-subtitle">
              Grounded autonomous Solana long-tail screening agent · Zero-hallucination citations
            </p>
          </div>
        </div>

        <div className="topbar-actions">
          <button
            type="button"
            className="btn-ghost"
            onClick={handleExportEvidence}
            disabled={!report || running}
          >
            Export Evidence JSON
          </button>
          <button type="button" className="btn-ghost" onClick={() => setSettingsOpen(true)}>
            Settings ({settings.coingeckoTier === 'public' ? '$0 Public' : settings.coingeckoTier.toUpperCase()})
          </button>
        </div>
      </header>

      <section className="mission-bar" aria-label="Mission controls">
        <div className="mission-controls-row">
          <div className="control-group">
            <span className="control-label">Discovery Feed</span>
            <div className="segmented">
              <button
                type="button"
                className={feed === 'new_pools' ? 'active' : ''}
                disabled={running}
                onClick={() => {
                  setFeed('new_pools');
                  void executeMission({ feed: 'new_pools' });
                }}
              >
                New Pools
              </button>
              <button
                type="button"
                className={feed === 'trending_pools' ? 'active' : ''}
                disabled={running}
                onClick={() => {
                  setFeed('trending_pools');
                  void executeMission({ feed: 'trending_pools' });
                }}
              >
                Trending Pools
              </button>
            </div>
          </div>

          <div className="control-group">
            <label htmlFor="depth-select" className="control-label">
              Candidates
            </label>
            <select
              id="depth-select"
              value={maxCandidates}
              onChange={(e) => setMaxCandidates(Number(e.target.value))}
            >
              <option value={3}>Top 3 Pools</option>
              <option value={5}>Top 5 Pools</option>
            </select>
          </div>

          <div className="control-group">
            <label htmlFor="preset-select" className="control-label">
              Policy Guard
            </label>
            <select
              id="preset-select"
              value={policyPreset}
              onChange={(e) => handlePresetChange(e.target.value as PolicyPreset)}
            >
              <option value="balanced">Balanced</option>
              <option value="strict">Strict Rug-Guard</option>
              <option value="momentum">Momentum Watch</option>
            </select>
          </div>

          <button
            type="button"
            className="btn-primary run-btn"
            disabled={running}
            onClick={() => void executeMission({ bypassCache: true })}
          >
            {running ? 'Running 5-Step Plan...' : 'Run Agent Mission'}
          </button>
        </div>

        <form className="mint-form" onSubmit={handleMintSubmit}>
          <input
            type="text"
            value={targetMint}
            onChange={(e) => setTargetMint(e.target.value)}
            placeholder="Target a specific Solana SPL mint address..."
            aria-label="Solana SPL mint address"
          />
          <button type="submit" className="btn-secondary" disabled={running || !targetMint.trim()}>
            Screen Mint
          </button>
          <div className="quick-mints" aria-label="Sample Solana mints">
            {QUICK_MINTS.map((item) => (
              <button
                key={item.label}
                type="button"
                className="chip-btn"
                disabled={running}
                onClick={() => {
                  setTargetMint(item.mint);
                  setFeed('single_mint');
                  void executeMission({ feed: 'single_mint', targetMint: item.mint });
                }}
              >
                {item.label}
              </button>
            ))}
          </div>
        </form>
      </section>

      <section className="pipeline-strip" aria-label="Verifiable multi-step agent plan">
        {steps.map((step, index) => (
          <button
            key={step.id}
            type="button"
            className={`step-card step-${step.status} ${stepFilter === step.id ? 'selected' : ''}`}
            onClick={() => {
              setAuditTab('trace');
              setStepFilter((prev) => (prev === step.id ? 'all' : step.id));
            }}
          >
            <div className="step-head">
              <span className="step-num mono">0{index + 1}</span>
              <span className={`step-status-pill st-${step.status}`}>{step.status.toUpperCase()}</span>
            </div>
            <div className="step-name mono">{step.label}</div>
            <p className="step-note">{step.note}</p>
            <div className="step-stats mono">
              <span>{step.latencyMs}ms</span>
              <span>{step.toolCallCount} calls</span>
              {step.citationCount > 0 && <span>{step.citationCount} cites</span>}
            </div>
          </button>
        ))}
      </section>

      <main className="workbench">
        <section className="alerts-column" aria-label="Cited screening verdicts">
          <div className="kpi-strip">
            <div className="kpi-box">
              <span className="kpi-label">Screened</span>
              <strong>
                {report ? `${report.screenedCandidateCount}/${report.scannedPoolCount}` : '—'}
              </strong>
            </div>
            <div className="kpi-box kpi-watch">
              <span className="kpi-label">WATCH</span>
              <strong>{report?.verdictCounts.WATCH ?? 0}</strong>
            </div>
            <div className="kpi-box kpi-flag">
              <span className="kpi-label">FLAG</span>
              <strong>{report?.verdictCounts.FLAG ?? 0}</strong>
            </div>
            <div className="kpi-box kpi-reject">
              <span className="kpi-label">REJECT</span>
              <strong>{report?.verdictCounts.REJECT ?? 0}</strong>
            </div>
            <div className="kpi-box">
              <span className="kpi-label">Citations</span>
              <strong>{report?.citations.length ?? 0}</strong>
            </div>
          </div>

          <div className="alerts-toolbar">
            <div className="verdict-filters">
              {(['ALL', 'WATCH', 'FLAG', 'REJECT'] as const).map((v) => (
                <button
                  key={v}
                  type="button"
                  className={`filter-pill ${verdictFilter === v ? 'active' : ''}`}
                  onClick={() => setVerdictFilter(v)}
                >
                  {v}
                </button>
              ))}
            </div>
            {report && (
              <span className="mission-stamp mono">
                {report.missionId} · {formatUtcTime(report.finishedAtUtc)} · {report.durationMs}ms
              </span>
            )}
          </div>

          {report?.fatalError && (
            <div className="error-banner" role="alert">
              <strong>Fail-Closed Mission Halt:</strong> {report.fatalError}
            </div>
          )}

          {running && visibleAlerts.length === 0 && (
            <div className="loading-card">
              <div className="spinner" aria-hidden="true" />
              <div>
                <strong>Executing autonomous screening plan...</strong>
                <p>Fetching live CoinGecko Solana pools, 5m OHLCV candles, and Solana RPC authorities.</p>
              </div>
            </div>
          )}

          {!running && visibleAlerts.length === 0 && !report?.fatalError && (
            <div className="empty-card">
              No alerts match the <strong>{verdictFilter}</strong> filter. Switch filter to ALL or run a new mission.
            </div>
          )}

          <div className="alerts-stack">
            {visibleAlerts.map((alert) => (
              <AlertCard
                key={alert.id}
                alert={alert}
                onSelectCitation={handleSelectCitation}
              />
            ))}
          </div>
        </section>

        <TelemetryPanel
          activeTab={auditTab}
          onTabChange={setAuditTab}
          stepFilter={stepFilter}
          onClearStepFilter={() => setStepFilter('all')}
          toolCalls={report?.toolCalls ?? []}
          citations={report?.citations ?? []}
          highlightedCitationId={highlightedCitationId}
          rules={rules}
          onRulesChange={setRules}
          onRescoreLocal={handleRescoreLocal}
          hasAlerts={Boolean(report && report.alerts.length > 0)}
        />
      </main>

      <footer className="app-footer">
        <span>
          LongTail Sentinel · Powered by{' '}
          <a href="https://www.coingecko.com/en/api" target="_blank" rel="noreferrer">
            CoinGecko API
          </a>{' '}
          + Live Solana Mainnet JSON-RPC
        </span>
        <span>Deterministic grounded screening alerts only — not financial advice.</span>
      </footer>

      {settingsOpen && (
        <SettingsModal
          settings={settings}
          onSave={handleSaveSettings}
          onClose={() => setSettingsOpen(false)}
        />
      )}
    </div>
  );
}

export default App;
