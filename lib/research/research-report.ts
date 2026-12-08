/**
 * Research gates report (paper review) — PURE. Turns trial-log rows into the
 * attrition funnel (how many ideas survive each gate), the most common
 * reason ideas die, and the per-idea gate table for the research page and
 * the morning brief.
 */

import type { GateResult, ValidationState } from './validation'

export interface ReportTrialRow {
  fingerprint: string
  strategy_id: string
  universe: string[] | null
  source: string
  combos: number | null
  verdict: string | null
  failed_gate: string | null
  reason: string | null
  gates: GateResult[] | null
  progress: Partial<ValidationState> | null
  tested_at: string | null
  updated_at: string | null
}

export interface FunnelStep { label: string; count: number }

export interface ResearchIdea {
  fingerprint: string
  strategyId: string
  universe: string[]
  verdict: 'running' | 'waiting' | 'pass' | 'fail' | 'error'
  failedGate: string | null
  reason: string | null
  gates: GateResult[]
  progress: string | null
  when: string | null
  /** Order size at which market impact alone would eat the edge (USD). */
  capacityUsd: number | null
}

export interface ResearchReport {
  /** Every parameter setting of every idea tried (what the luck tests charge for). */
  settingsTried: number
  ideasLogged: number
  funnel: FunnelStep[]
  topReject: { gate: string; count: number } | null
  ideas: ResearchIdea[]
  survivors: ResearchIdea[]
  /** One decision for the person, or null. */
  decision: string | null
  /** Ideas given a verdict in the last 7 days, and how many of them passed. */
  thisWeek: { tested: number; passed: number }
  /** Symbols left out of recent validations, with why (named in the morning brief). */
  recentDataIssues: string[]
}

const VALIDATION_SOURCES = new Set(['validation', 'research_proposal'])
const CHEAP_LAST = 'Selection bias'

function progressText(p: Partial<ValidationState> | null): string | null {
  if (!p) return null
  if (p.waitUntil) return `passed every other gate; waiting for new locked-away data until ${p.waitUntil}`
  if (p.stage === 'perm_is') return `in-sample permutation: ${p.isDone ?? 0} shuffled paths so far, ${p.isBeats ?? 0} did as well`
  if (p.stage === 'perm_wf') return `walk-forward permutation: ${p.wfDone ?? 0} shuffled paths so far, ${p.wfBeats ?? 0} did as well`
  if (p.stage === 'cheap') return 'queued for the first gates'
  return null
}

export function researchReport(rows: ReportTrialRow[], now: Date = new Date()): ResearchReport {
  const weekAgo = new Date(now.getTime() - 7 * 86_400_000).toISOString()
  const settingsTried = rows.reduce((s, r) => s + Math.max(1, Number(r.combos ?? 1) || 1), 0)
  const validations = rows.filter(r => VALIDATION_SOURCES.has(r.source) && (r.universe?.length ?? 0) > 0)

  const passedGate = (r: ReportTrialRow, name: string) => (r.gates ?? []).some(g => g.name === name && g.pass)
  const judged = validations.filter(r => r.verdict === 'pass' || r.verdict === 'fail' || (r.gates?.length ?? 0) > 0)
  const funnel: FunnelStep[] = [
    { label: 'Ideas validated', count: judged.length },
    { label: 'Fit well in-sample', count: judged.filter(r => passedGate(r, 'In-sample fit')).length },
    { label: 'Survived costs ×2 and walk-forward', count: judged.filter(r => passedGate(r, 'Costs ×2') && passedGate(r, 'Walk-forward')).length },
    { label: 'Beat luck (t-test and deflated Sharpe)', count: judged.filter(r => passedGate(r, CHEAP_LAST) && passedGate(r, 'Significance')).length },
    { label: 'Beat shuffled prices', count: judged.filter(r => passedGate(r, 'In-sample permutation') && passedGate(r, 'Walk-forward permutation')).length },
    { label: 'Held up on unseen data', count: judged.filter(r => r.verdict === 'pass').length },
  ]

  const rejects = new Map<string, number>()
  for (const r of validations) {
    if (r.verdict === 'fail' && r.failed_gate) rejects.set(r.failed_gate, (rejects.get(r.failed_gate) ?? 0) + 1)
  }
  const top = [...rejects.entries()].sort((a, b) => b[1] - a[1])[0]

  const ideas: ResearchIdea[] = validations
    .map(r => ({
      fingerprint: r.fingerprint,
      strategyId: r.strategy_id,
      universe: r.universe ?? [],
      verdict: (r.verdict === 'running' && r.progress?.waitUntil ? 'waiting' : (r.verdict ?? 'running')) as ResearchIdea['verdict'],
      failedGate: r.failed_gate,
      reason: r.reason,
      gates: r.gates ?? [],
      progress: r.verdict === 'running' ? progressText(r.progress) : null,
      when: r.tested_at ?? r.updated_at,
      capacityUsd: typeof r.progress?.capacityUsd === 'number' ? r.progress.capacityUsd : null,
    }))
    .sort((a, b) => (b.when ?? '').localeCompare(a.when ?? ''))

  const survivors = ideas.filter(i => i.verdict === 'pass')
  const decision = survivors.length
    ? `${survivors[0].strategyId} passed every research gate on ${survivors[0].universe.join(', ')} — decide whether to paper trade it (nothing changes until you do).`
    : null

  const recent = validations.filter(r => (r.tested_at ?? r.updated_at ?? '') >= weekAgo)
  const thisWeek = {
    tested: recent.filter(r => r.verdict === 'pass' || r.verdict === 'fail').length,
    passed: recent.filter(r => r.verdict === 'pass').length,
  }
  const issues = new Map<string, string>()
  for (const r of recent) {
    for (const i of r.progress?.dataIssues ?? []) if (!issues.has(i.symbol)) issues.set(i.symbol, `${i.symbol} (${i.detail})`)
  }

  return {
    settingsTried, ideasLogged: rows.length, funnel,
    topReject: top ? { gate: top[0], count: top[1] } : null,
    ideas, survivors, decision, thisWeek,
    recentDataIssues: [...issues.values()],
  }
}
