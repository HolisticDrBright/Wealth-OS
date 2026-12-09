/**
 * Trial log (research gates, Phase A). Every strategy idea tried is one row
 * in strategy_trials, so the luck tests charge a result for EVERY idea tried
 * — every backtest, every parameter setting swept — not just the survivors.
 *
 * Pure helpers (fingerprint, counting, reproducibility stamps) plus small
 * best-effort DB helpers: a missing table or service key only loses the log
 * line, never the backtest.
 */

import { createHash } from 'crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { PriceBar } from '@/lib/backtester'
import { variance } from '@/lib/stats/deflated-sharpe'

export type TrialSource = 'backtest' | 'walk_forward' | 'validation' | 'research_proposal'

/** JSON with object keys sorted at every level, so equal ideas hash equally. */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`
  if (v && typeof v === 'object') {
    return `{${Object.keys(v as Record<string, unknown>).sort()
      .filter(k => (v as Record<string, unknown>)[k] !== undefined)
      .map(k => `${JSON.stringify(k)}:${canonicalJson((v as Record<string, unknown>)[k])}`).join(',')}}`
  }
  return JSON.stringify(v ?? null)
}

/** One idea = one fingerprint: how it was tried, the strategy, its parameters (or grid) and its symbols. */
export function trialFingerprint(k: {
  source: TrialSource
  strategyId: string
  params: Record<string, unknown> | null
  universe: string[]
}): string {
  const universe = [...new Set(k.universe.map(s => s.trim().toUpperCase()))].sort()
  // A research proposal and a library validation of the same grid are the
  // same idea — key both as 'validation' so the second is never re-tested.
  const kind = k.source === 'research_proposal' ? 'validation' : k.source
  return createHash('sha256')
    .update(canonicalJson({ kind, strategy: k.strategyId, params: k.params ?? {}, universe }))
    .digest('hex')
    .slice(0, 40)
}

export interface TrialStats {
  /** Every parameter setting of every idea tried (sum of combos). */
  trials: number
  /** Variance of the per-period Sharpe across ideas (null with fewer than 2). */
  srVariance: number | null
  rows: number
}

/** PURE: trial count and across-trial Sharpe variance from trial rows. */
export function trialStatsFrom(rows: Array<{ combos: number | null; sharpe_per_period: number | string | null }>): TrialStats {
  let trials = 0
  const srs: number[] = []
  for (const r of rows) {
    trials += Math.max(1, Math.floor(Number(r.combos ?? 1)) || 1)
    const sr = r.sharpe_per_period == null ? NaN : Number(r.sharpe_per_period)
    if (Number.isFinite(sr)) srs.push(sr)
  }
  return { trials, srVariance: variance(srs), rows: rows.length }
}

/**
 * How many hypotheses the luck correction charges for: the strategies with a
 * paper record plus every idea in the trial log. Only ever raises the bar.
 */
export function luckFamilySize(strategiesWithRecord: number, trialsLogged: number): number {
  return Math.max(1, Math.floor(strategiesWithRecord) + Math.max(0, Math.floor(trialsLogged)))
}

/** Trial count and Sharpe variance from the log; null when the table can't be read. */
export async function loadTrialStats(supabase: SupabaseClient): Promise<TrialStats | null> {
  try {
    const { data, error } = await supabase.rpc('research_trial_stats').single<{
      trials: number | string; sr_variance: number | string | null; rows: number | string
    }>()
    if (error || !data) return null
    const trials = Number(data.trials)
    const rows = Number(data.rows)
    const srVariance = data.sr_variance == null ? null : Number(data.sr_variance)
    if (!Number.isSafeInteger(trials) || !Number.isSafeInteger(rows) || rows < 0 || trials < rows ||
        (srVariance != null && (!Number.isFinite(srVariance) || srVariance < 0))) return null
    return { trials, rows, srVariance }
  } catch {
    return null
  }
}

export interface TrialRow {
  fingerprint: string
  strategy_id: string
  params?: Record<string, unknown>
  universe: string[]
  source: TrialSource
  proposal_id?: string | null
  combos?: number
  sharpe_per_period?: number | null
  periods?: number | null
  round_trips?: number | null
  verdict?: 'running' | 'pass' | 'fail' | 'error' | null
  failed_gate?: string | null
  reason?: string | null
  gates?: unknown[]
  progress?: Record<string, unknown>
  holdout_end?: string | null
  code_version?: string | null
  data_hash?: string | null
  tested_at?: string | null
}

/**
 * Record a trial (upsert by fingerprint). `keepExisting` leaves an existing
 * row untouched — a repeated backtest is the same idea, not a new one.
 * Best-effort: never throws.
 */
export async function logTrial(supabase: SupabaseClient, row: TrialRow, opts: { keepExisting?: boolean } = {}): Promise<boolean> {
  try {
    const { error } = await supabase
      .from('strategy_trials')
      .upsert({ ...row, updated_at: new Date().toISOString() }, { onConflict: 'fingerprint', ignoreDuplicates: !!opts.keepExisting })
    if (error) { console.warn('[trials] log failed:', error.message); return false }
    return true
  } catch {
    return false
  }
}

// ─── Reproducibility stamps ──────────────────────────────────────────────────

/** The git commit the running code was built from, when the platform says (Vercel, or the CLI). */
export function codeVersion(): string | null {
  const v = process.env.VERCEL_GIT_COMMIT_SHA || process.env.GIT_COMMIT_SHA || ''
  return v ? v.slice(0, 40) : null
}

/** SHA-256 of the exact bars a result was computed from (order-independent). */
export function dataHash(bars: PriceBar[]): string {
  const lines = bars
    .map(b => `${b.symbol}|${b.date}|${b.open}|${b.high}|${b.low}|${b.close}|${b.volume ?? ''}`)
    .sort()
  return createHash('sha256').update(lines.join('\n')).digest('hex').slice(0, 40)
}

/**
 * Hash of a price PATH: each symbol's bars divided by its first close, to 6
 * significant digits. Equal for two histories that differ only by a constant
 * factor per symbol — what dividend back-adjustment does to past prices —
 * so a new dividend doesn't count as "the data changed".
 */
export function pathHash(bars: PriceBar[]): string {
  const bySym = new Map<string, PriceBar[]>()
  for (const b of bars) {
    if (!bySym.has(b.symbol)) bySym.set(b.symbol, [])
    bySym.get(b.symbol)!.push(b)
  }
  const lines: string[] = []
  const sig = (x: number) => Number(x.toPrecision(6))
  for (const [sym, arr] of [...bySym.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const sorted = [...arr].sort((a, b) => a.date.localeCompare(b.date))
    const base = sorted[0]?.close || 1
    for (const b of sorted) lines.push(`${sym}|${b.date}|${sig(b.open / base)}|${sig(b.high / base)}|${sig(b.low / base)}|${sig(b.close / base)}`)
  }
  return createHash('sha256').update(lines.join('\n')).digest('hex').slice(0, 40)
}

/** PURE: daily returns from an equity curve (skips non-positive values). */
export function equityReturns(curve: Array<{ value: number }> | null | undefined): number[] {
  const out: number[] = []
  const c = curve ?? []
  for (let i = 1; i < c.length; i++) {
    const a = c[i - 1].value, b = c[i].value
    if (a > 0 && Number.isFinite(b)) out.push(b / a - 1)
  }
  return out
}
