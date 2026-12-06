import type { AgentSettings, CitedAlert, ToolCallRecord } from './types.ts';

/**
 * Optional BYOK OpenAI-compatible LLM narrative synthesizer.
 * Never required — only executes if the user explicitly configures endpoint, model, and API key.
 * Receives ONLY verified cited alert facts and enforces inline [C#] citations.
 */
export async function generateOptionalByokBrief(
  alert: CitedAlert,
  settings: AgentSettings,
  nextToolId: () => string,
  fetchImpl: typeof fetch = fetch,
  nowFn: () => number = Date.now,
): Promise<{ brief?: string; toolCall?: ToolCallRecord }> {
  const baseUrl = settings.byokBaseUrl.trim().replace(/\/+$/, '');
  const model = settings.byokModel.trim();
  const apiKey = settings.byokApiKey.trim();

  if (!baseUrl || !model || !apiKey) {
    return {};
  }

  const endpoint = `${baseUrl}/chat/completions`;
  const groundedContext = {
    verdict: alert.verdict,
    riskScore: alert.score.totalScore,
    pool: alert.pool.name,
    dex: alert.pool.dexName,
    facts: alert.facts,
    triggers: alert.score.triggers.map((t) => ({
      code: t.code,
      severity: t.severity,
      message: t.message,
      citationId: t.citationId,
    })),
  };

  const started = nowFn();
  try {
    const res = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        temperature: 0.1,
        max_tokens: 140,
        messages: [
          {
            role: 'system',
            content:
              'You are a strict grounded Solana risk analyst. Write 2 concise sentences summarizing ONLY the provided JSON facts. Cite [C#] inline for every number. Never invent numbers or claims not present in the JSON.',
          },
          {
            role: 'user',
            content: JSON.stringify(groundedContext),
          },
        ],
      }),
    });

    const latencyMs = Math.max(0, nowFn() - started);
    const fetchedAtUtc = new Date(nowFn()).toISOString();

    if (!res.ok) {
      return {
        toolCall: {
          id: nextToolId(),
          step: 'emit_cited_alerts',
          toolName: 'byok_llm_brief',
          provider: 'byok-llm',
          method: 'POST',
          sourceUrl: endpoint,
          httpStatus: res.status,
          latencyMs,
          fetchedAtUtc,
          status: 'fallback',
          fallbackUsed: true,
          fallbackReason: `BYOK LLM HTTP ${res.status}; retained deterministic grounded rationale`,
          errorMessage: `HTTP ${res.status}`,
          summary: `Optional BYOK LLM returned HTTP ${res.status}; kept deterministic cited alert.`,
        },
      };
    }

    const json = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const text = json.choices?.[0]?.message?.content?.trim();

    return {
      brief: text || undefined,
      toolCall: {
        id: nextToolId(),
        step: 'emit_cited_alerts',
        toolName: 'byok_llm_brief',
        provider: 'byok-llm',
        method: 'POST',
        sourceUrl: endpoint,
        httpStatus: res.status,
        latencyMs,
        fetchedAtUtc,
        status: 'ok',
        fallbackUsed: false,
        summary: `Generated optional BYOK analyst brief for ${alert.pool.baseSymbol} using ${model}.`,
      },
    };
  } catch (err) {
    return {
      toolCall: {
        id: nextToolId(),
        step: 'emit_cited_alerts',
        toolName: 'byok_llm_brief',
        provider: 'byok-llm',
        method: 'POST',
        sourceUrl: endpoint,
        httpStatus: 0,
        latencyMs: Math.max(0, nowFn() - started),
        fetchedAtUtc: new Date(nowFn()).toISOString(),
        status: 'fallback',
        fallbackUsed: true,
        fallbackReason: 'BYOK LLM network failure; retained deterministic rationale',
        errorMessage: err instanceof Error ? err.message : 'BYOK request failed',
        summary: 'Optional BYOK LLM unreachable; kept deterministic cited rationale.',
      },
    };
  }
}
