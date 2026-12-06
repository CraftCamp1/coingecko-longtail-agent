#!/usr/bin/env node
import { runSentinelMission } from './agent/planner.ts';
import { getDefaultSettings, POLICY_PRESETS } from './agent/presets.ts';
import type { FeedMode, PolicyPreset } from './agent/types.ts';

function parseArgs(argv: string[]) {
  let feed: FeedMode = 'new_pools';
  let targetMint: string | undefined;
  let maxCandidates = 3;
  let preset: PolicyPreset = 'balanced';
  let jsonOut = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--feed' && argv[i + 1]) {
      const val = argv[++i];
      if (val === 'new_pools' || val === 'trending_pools' || val === 'single_mint') {
        feed = val;
      }
    } else if (arg === '--mint' && argv[i + 1]) {
      targetMint = argv[++i];
      feed = 'single_mint';
    } else if (arg === '--limit' && argv[i + 1]) {
      maxCandidates = Math.max(1, Math.min(8, Number(argv[++i]) || 3));
    } else if (arg === '--preset' && argv[i + 1]) {
      const val = argv[++i];
      if (val === 'balanced' || val === 'strict' || val === 'momentum') {
        preset = val;
      }
    } else if (arg === '--json') {
      jsonOut = true;
    }
  }
  return { feed, targetMint, maxCandidates, preset, jsonOut };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const settings = getDefaultSettings();
  const report = await runSentinelMission({
    feed: args.feed,
    targetMint: args.targetMint,
    maxCandidates: args.maxCandidates,
    policyPreset: args.preset,
    rules: POLICY_PRESETS[args.preset].rules,
    settings,
    pacingMs: settings.coingeckoTier === 'public' ? 2200 : 200,
  });

  if (args.jsonOut) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  console.log(`\nLongTail Sentinel CLI — Mission ${report.missionId}`);
  console.log(
    `Feed: ${report.feed} | Policy: ${report.policyPreset} | Screened: ${report.screenedCandidateCount}/${report.scannedPoolCount} | Duration: ${report.durationMs}ms`,
  );
  console.log(
    `Verdicts: WATCH=${report.verdictCounts.WATCH} FLAG=${report.verdictCounts.FLAG} REJECT=${report.verdictCounts.REJECT} | Citations=${report.citations.length} | Fallbacks=${report.fallbackCount}`,
  );
  console.log('\nPlan Execution:');
  for (const step of report.steps) {
    console.log(
      `  [${step.status.toUpperCase().padEnd(8)}] ${step.label.padEnd(30)} ${String(step.latencyMs).padStart(5)}ms | ${step.note}`,
    );
  }
  console.log('\nCited Alerts:');
  for (const alert of report.alerts) {
    console.log(`  - ${alert.headline}`);
    console.log(`    ${alert.rationale}`);
  }
  console.log('\nVerified Citations:');
  for (const cit of report.citations) {
    console.log(`  [${cit.id}] HTTP ${cit.httpStatus} ${cit.fetchedAtUtc} ${cit.sourceUrl}`);
  }

  if (report.fatalError) {
    console.error(`\nFAIL-CLOSED HALT: ${report.fatalError}`);
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
