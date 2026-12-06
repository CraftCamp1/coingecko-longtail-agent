import { useState } from 'react';
import type { AgentSettings, CoinGeckoTier } from '../agent/types.ts';

interface SettingsModalProps {
  settings: AgentSettings;
  onSave: (next: AgentSettings) => void;
  onClose: () => void;
}

export function SettingsModal({ settings, onSave, onClose }: SettingsModalProps) {
  const [draft, setDraft] = useState<AgentSettings>(settings);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onSave({
      ...draft,
      coingeckoApiKey: draft.coingeckoApiKey.trim(),
      solanaRpcUrl: draft.solanaRpcUrl.trim() || 'https://solana.api.pocket.network',
      solanaRpcFallbackUrl:
        draft.solanaRpcFallbackUrl.trim() || 'https://solana-rpc.publicnode.com',
      byokBaseUrl: draft.byokBaseUrl.trim(),
      byokModel: draft.byokModel.trim(),
      byokApiKey: draft.byokApiKey.trim(),
    });
    onClose();
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="settings-title">
      <div className="modal-panel">
        <header className="modal-head">
          <div>
            <h2 id="settings-title">Agent Data & Optional BYOK Settings</h2>
            <p className="modal-sub">
              Stored locally in browser localStorage only. Zero keys required for core screening.
            </p>
          </div>
          <button type="button" className="btn-ghost btn-sm" onClick={onClose} aria-label="Close">
            Close
          </button>
        </header>

        <form className="settings-form" onSubmit={handleSubmit}>
          <fieldset className="settings-group">
            <legend>CoinGecko API Tier</legend>
            <div className="field-row">
              <label htmlFor="cg-tier">Tier</label>
              <select
                id="cg-tier"
                value={draft.coingeckoTier}
                onChange={(e) =>
                  setDraft({ ...draft, coingeckoTier: e.target.value as CoinGeckoTier })
                }
              >
                <option value="public">Public GeckoTerminal ($0, no key)</option>
                <option value="demo">CoinGecko Demo (x-cg-demo-api-key)</option>
                <option value="pro">CoinGecko Analyst / Pro (x-cg-pro-api-key)</option>
              </select>
            </div>
            {draft.coingeckoTier !== 'public' && (
              <div className="field-row">
                <label htmlFor="cg-key">CoinGecko API Key</label>
                <input
                  id="cg-key"
                  type="password"
                  value={draft.coingeckoApiKey}
                  onChange={(e) => setDraft({ ...draft, coingeckoApiKey: e.target.value })}
                  placeholder="CG-..."
                  autoComplete="off"
                />
              </div>
            )}
          </fieldset>

          <fieldset className="settings-group">
            <legend>Solana Mainnet JSON-RPC</legend>
            <div className="field-row">
              <label htmlFor="rpc-primary">Primary RPC URL</label>
              <input
                id="rpc-primary"
                type="url"
                value={draft.solanaRpcUrl}
                onChange={(e) => setDraft({ ...draft, solanaRpcUrl: e.target.value })}
                placeholder="https://solana.api.pocket.network"
              />
            </div>
            <div className="field-row">
              <label htmlFor="rpc-fallback">Fallback RPC URL</label>
              <input
                id="rpc-fallback"
                type="url"
                value={draft.solanaRpcFallbackUrl}
                onChange={(e) => setDraft({ ...draft, solanaRpcFallbackUrl: e.target.value })}
                placeholder="https://solana-rpc.publicnode.com"
              />
            </div>
            <p className="field-hint">
              Tip: Indexed RPCs (Helius/QuickNode) unlock direct on-chain getTokenLargestAccounts;
              otherwise the agent automatically falls back to cited CoinGecko token info.
            </p>
          </fieldset>

          <fieldset className="settings-group">
            <legend>Optional BYOK Analyst LLM (Never Required)</legend>
            <div className="field-row">
              <label htmlFor="llm-url">OpenAI-Compatible Base URL</label>
              <input
                id="llm-url"
                type="url"
                value={draft.byokBaseUrl}
                onChange={(e) => setDraft({ ...draft, byokBaseUrl: e.target.value })}
                placeholder="https://api.openai.com/v1"
              />
            </div>
            <div className="field-grid-2">
              <div className="field-row">
                <label htmlFor="llm-model">Model ID</label>
                <input
                  id="llm-model"
                  type="text"
                  value={draft.byokModel}
                  onChange={(e) => setDraft({ ...draft, byokModel: e.target.value })}
                  placeholder="gpt-4o-mini"
                />
              </div>
              <div className="field-row">
                <label htmlFor="llm-key">API Key</label>
                <input
                  id="llm-key"
                  type="password"
                  value={draft.byokApiKey}
                  onChange={(e) => setDraft({ ...draft, byokApiKey: e.target.value })}
                  placeholder="sk-..."
                  autoComplete="off"
                />
              </div>
            </div>
          </fieldset>

          <div className="modal-actions">
            <button type="button" className="btn-ghost" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="btn-primary">
              Save Local Settings
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
