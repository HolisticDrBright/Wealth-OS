/**
 * Research validation runner (paper review, Phase B) — the nightly loop.
 *
 * Each call works for at most `budgetMs`, then saves its progress; the next
 * call resumes where it stopped. Work, in order:
 *
 *   1. a validation still running (slow permutation tests resume here)
 *   2. a strategy that passed, due for its weekly re-check on the newest data
 *   3. a filed research idea (research_proposals) that names a backtestable
 *      strategy and a parameter grid — ideas never tested twice
 *   4. the next library strategy (lib/strategies/all-strategies) not yet validated
 *
 * Prices are real, dividend- and split-adjusted daily bars; a symbol with no
 * data is reported as missing, never filled with invented bars. Everything is
 * research: nothing here trades, sizes a trade, or changes a maturity status.
 */

import { randomUUID } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { STRATEGY_REGISTRY } from '@/lib/strategies/all-strategies'
import type { BaseStrategy, ParamGrid } from '@/lib/strategies/base-strategy'
import { gridCombinations } from '@/lib/backtester-advanced'
import type { PriceBar } from '@/lib/backtester'
import { getBarsAdjusted } from '@/lib/market-data'
import { checkBars, calendarFor, type BarIssue } from '@/lib/data/bar-checks'
import { oneWayCostBps } from '@/lib/costs/transaction-costs'
import { trialFingerprint, loadTrialStats, logTrial, codeVersion, pathHash, type TrialSource } from './trials'
import { advanceValidation, initialState, type ValidationState } from './validation'
import { expectedProfile } from '@/lib/strategies/drift'
import {
  VALIDATION_UNIVERSES, VALIDATION_HISTORY_YEARS, VALIDATION_RECHECK_DAYS,
} from '@/lib/config/product-defaults'

// ─── Pure helpers ────────────────────────────────────────────────────────────

/** The validation universe class for a strategy's asset class (null: not testable on price bars). */
export function universeClass(assetClass: string | null | undefined): 'stocks' | 'crypto' | 'forex' | null {
  const a = (assetClass ?? '').toLowerCase()
  if (['stock', 'stocks', 'etf', 'equity', 'equities', 'options', 'option'].includes(a)) return 'stocks'
  if (['crypto', 'crypto_futures', 'cryptocurrency'].includes(a)) return 'crypto'
  if (['forex', 'fx'].includes(a)) return 'forex'
  return null
}

/**
 * A research proposal's parameter patch merged onto the strategy's own grid.
 * Only parameters the strategy actually has, with 1–12 finite numbers each,
 * are kept — an unknown parameter would add settings that change nothing.
 * Null when nothing valid remains.
 */
export function mergeGrid(base: ParamGrid | null, patch: unknown): ParamGrid | null {
  if (!base || !patch || typeof patch !== 'object') return null
  const out: ParamGrid = { ...base }
  let changed = false
  for (const [k, raw] of Object.entries(patch as Record<string, unknown>)) {
    if (!(k in base)) continue
    const values = (Array.isArray(raw) ? raw : [raw]).filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
    const uniq = [...new Set(values)].slice(0, 12)
    if (!uniq.length) continue
    out[k] = uniq
    changed = true
  }
  return changed ? out : null
}

/** Stable seed for an idea's permutations (the same idea always shuffles the same way). */
export function seedFor(fingerprint: string): number {
  return parseInt(fingerprint.slice(0, 8), 16) >>> 0
}

export interface Plan {
  strategy: BaseStrategy
  grid: ParamGrid | null
  universe: string[]
  assetClass: string
  fingerprint: string
  combos: number
}

/** How a library strategy is validated, or a reason it can't be. */
export function planFor(strategy: BaseStrategy, source: TrialSource, grid: ParamGrid | null): Plan | { notTestable: string } {
  const cls = universeClass(strategy.defaultAssetClass)
  if (!cls) return { notTestable: `${strategy.id} trades ${strategy.defaultAssetClass}, which has no daily price-bar history to validate on` }
  const universe = [...(VALIDATION_UNIVERSES[cls] ?? [])]
  if (!universe.length) return { notTestable: `no validation symbols configured for ${cls}` }
  return {
    strategy, grid, universe, assetClass: cls,
    fingerprint: trialFingerprint({ source, strategyId: strategy.id, params: { grid }, universe }),
    combos: grid ? gridCombinations(grid).length : 1,
  }
}

// ─── DB plumbing ─────────────────────────────────────────────────────────────

interface TrialDbRow {
  id: string
  fingerprint: string
  strategy_id: string
  params: { grid?: ParamGrid | null } | null
  universe: string[]
  source: TrialSource
  proposal_id: string | null
  combos: number
  verdict: string | null
  progress: Partial<ValidationState> | null
  holdout_end: string | null
  tested_at: string | null
}

interface WorkItem {
  plan: Plan
  state: ValidationState
  source: TrialSource
  proposalId: string | null
}

const today = (now: Date) => now.toISOString().slice(0, 10)

function itemFromRow(row: TrialDbRow, mode?: 'recheck'): WorkItem | null {
  const strategy = STRATEGY_REGISTRY.get(row.strategy_id)
  if (!strategy) return null
  const cls = universeClass(strategy.defaultAssetClass) ?? 'stocks'
  const grid = row.params?.grid ?? null
  const plan: Plan = {
    strategy, grid, universe: row.universe, assetClass: cls, fingerprint: row.fingerprint,
    combos: grid ? gridCombinations(grid).length : 1,
  }
  const saved = (row.progress ?? {}) as ValidationState
  let state: ValidationState = saved.stage ? saved : initialState('full', seedFor(row.fingerprint))
  if (mode === 'recheck') {
    state = {
      ...initialState('recheck', seedFor(row.fingerprint) + 7),
      gates: (saved.gates ?? []).filter(g => !g.name.startsWith('Weekly re-check')),
      chosenParams: saved.chosenParams ?? null,
      holdoutEnd: saved.holdoutEnd ?? row.holdout_end,
      expectation: saved.expectation ?? null,
    }
  }
  return { plan, state, source: row.source, proposalId: row.proposal_id }
}

async function newTrial(supabase: SupabaseClient, plan: Plan, source: TrialSource, proposalId: string | null): Promise<WorkItem | null> {
  const state = initialState('full', seedFor(plan.fingerprint))
  const { error } = await supabase.from('strategy_trials').insert({
    fingerprint: plan.fingerprint, strategy_id: plan.strategy.id, params: { grid: plan.grid },
    universe: plan.universe, source, proposal_id: proposalId, combos: plan.combos,
    verdict: 'running', progress: state as unknown as Record<string, unknown>, code_version: codeVersion(),
  })
  if (error?.code === '23505') return null
  if (error) throw new Error('Could not record the research trial.')
  return { plan, state, source, proposalId }
}

async function markProposal(supabase: SupabaseClient, id: string, status: string | null, autotest: Record<string, unknown>) {
  const { data, error } = await supabase.from('research_proposals').select('metadata').eq('id', id).maybeSingle()
  if (error) throw new Error('Could not read the research proposal.')
  if (!data) return
  const metadata = { ...((data.metadata as Record<string, unknown>) ?? {}), autotest }
  const { error: updateError } = await supabase.from('research_proposals').update({ ...(status ? { status } : {}), metadata }).eq('id', id)
  if (updateError) throw new Error('Could not update the research proposal.')
}

const TRIAL_COLUMNS = 'id, fingerprint, strategy_id, params, universe, source, proposal_id, combos, verdict, progress, holdout_end, tested_at'

async function pickWork(supabase: SupabaseClient, now: Date): Promise<WorkItem | null> {
  // 1. Running validations (skip ones waiting for new locked-away data).
  const { data: running, error: runningError } = await supabase.from('strategy_trials').select(TRIAL_COLUMNS)
    .eq('verdict', 'running').in('source', ['validation', 'research_proposal'])
    .or(`progress->>waitUntil.is.null,progress->>waitUntil.lte.${today(now)}`)
    .order('updated_at', { ascending: true }).limit(25)
  if (runningError) throw new Error('Could not read the research queue.')
  for (const r of (running ?? []) as TrialDbRow[]) {
    const wait = (r.progress as ValidationState | null)?.waitUntil
    if (wait && wait > today(now)) continue
    const item = itemFromRow(r)
    if (item) return item
  }

  // 2. Weekly re-check of strategies that passed.
  const due = new Date(now.getTime() - VALIDATION_RECHECK_DAYS * 86_400_000).toISOString()
  const { data: passed, error: passedError } = await supabase.from('strategy_trials').select(TRIAL_COLUMNS)
    .eq('verdict', 'pass').in('source', ['validation', 'research_proposal'])
    .lt('tested_at', due).order('tested_at', { ascending: true }).limit(1)
  if (passedError) throw new Error('Could not read the weekly research queue.')
  const recheck = ((passed ?? []) as TrialDbRow[])[0]
  if (recheck) {
    const item = itemFromRow(recheck, 'recheck')
    if (item) return item
  }

  // 3. Filed research ideas that name a backtestable strategy and a grid.
  const { data: proposals, error: proposalsError } = await supabase.from('research_proposals')
    .select('id, strategy_id, param_grid_patch, metadata')
    .eq('status', 'proposed').in('kind', ['optimization', 'risk_reward'])
    .is('metadata->autotest', null)
    .order('created_at', { ascending: true }).limit(25)
  if (proposalsError) throw new Error('Could not read research proposals.')
  for (const p of (proposals ?? []) as Array<{ id: string; strategy_id: string | null; param_grid_patch: unknown; metadata: Record<string, unknown> | null }>) {
    if (p.metadata?.autotest) continue
    const strategy = p.strategy_id ? STRATEGY_REGISTRY.get(p.strategy_id) : undefined
    if (!strategy) {
      await markProposal(supabase, p.id, null, { status: 'not_testable', reason: `${p.strategy_id ?? 'no strategy'} has no price-bar version to backtest` })
      continue
    }
    const grid = mergeGrid(strategy.paramGrid(), p.param_grid_patch)
    if (!grid) {
      await markProposal(supabase, p.id, null, { status: 'not_testable', reason: 'no usable parameter change for this strategy' })
      continue
    }
    const plan = planFor(strategy, 'research_proposal', grid)
    if ('notTestable' in plan) { await markProposal(supabase, p.id, null, { status: 'not_testable', reason: plan.notTestable }); continue }
    const existing = await findTrial(supabase, plan.fingerprint)
    if (existing) {
      // Never test the same idea twice.
      await markProposal(supabase, p.id, null, { status: 'already_tested', fingerprint: plan.fingerprint, verdict: existing.verdict })
      continue
    }
    const item = await newTrial(supabase, plan, 'research_proposal', p.id)
    if (item) {
      await markProposal(supabase, p.id, 'accepted', { status: 'testing', fingerprint: plan.fingerprint })
      return item
    }
  }

  // 4. The next library strategy not yet validated.
  for (const strategy of STRATEGY_REGISTRY.values()) {
    const plan = planFor(strategy, 'validation', strategy.paramGrid())
    if ('notTestable' in plan) {
      const fp = trialFingerprint({ source: 'validation', strategyId: strategy.id, params: { grid: strategy.paramGrid() }, universe: [] })
      if (!await findTrial(supabase, fp)) {
        const saved = await logTrial(supabase, {
          fingerprint: fp, strategy_id: strategy.id, params: { grid: strategy.paramGrid() }, universe: [], source: 'validation',
          verdict: 'error', reason: plan.notTestable, tested_at: now.toISOString(),
        }, { keepExisting: true })
        if (!saved) throw new Error('Could not save the untestable research trial.')
      }
      continue
    }
    if (await findTrial(supabase, plan.fingerprint)) continue
    const item = await newTrial(supabase, plan, 'validation', null)
    if (item) return item
  }
  return null
}

async function findTrial(supabase: SupabaseClient, fingerprint: string) {
  const { data, error } = await supabase.from('strategy_trials').select('verdict').eq('fingerprint', fingerprint).maybeSingle()
  if (error) throw new Error('Could not check for existing research trials.')
  return data
}

/** Real adjusted bars for a universe, with missing symbols reported (never invented). */
async function fetchUniverse(universe: string[], now: Date, pinnedStart?: string | null): Promise<{ bars: PriceBar[]; missing: BarIssue[] }> {
  const end = new Date(now.getTime() + 86_400_000).toISOString().slice(0, 10)
  const rolling = new Date(now.getTime() - VALIDATION_HISTORY_YEARS * 365.25 * 86_400_000).toISOString().slice(0, 10)
  // A validation in progress keeps the history it started with, even as the
  // rolling window moves on.
  const start = pinnedStart && pinnedStart < rolling ? pinnedStart : rolling
  const results = await Promise.all(universe.map(async sym => ({ sym, bars: await getBarsAdjusted(sym, start, end).catch(() => []) })))
  const bars: PriceBar[] = []
  const missing: BarIssue[] = []
  for (const r of results) {
    if (r.bars.length) bars.push(...r.bars.filter(b => b.date <= today(now)))
    else missing.push({ symbol: r.sym.toUpperCase(), date: today(now), kind: 'missing', detail: 'no price data returned' })
  }
  return { bars, missing }
}

async function familyHoldoutEnd(supabase: SupabaseClient, plan: Plan, fingerprint: string): Promise<string | null> {
  const { data, error } = await supabase.from('strategy_trials').select('holdout_end')
    .eq('strategy_id', plan.strategy.id).neq('fingerprint', fingerprint).not('holdout_end', 'is', null)
    .contains('universe', plan.universe).containedBy('universe', plan.universe)
    .order('holdout_end', { ascending: false }).limit(1).maybeSingle()
  if (error) throw new Error('Could not confirm which holdout data has already been used.')
  return data?.holdout_end ?? null
}

export interface StepSummary {
  strategyId: string
  fingerprint: string
  mode: 'full' | 'recheck'
  stage: string
  verdict: string
  failedGate: string | null
  progress: string
}

export interface RunSummary {
  steps: StepSummary[]
  /** True when there was nothing left to validate. */
  idle: boolean
  /** Symbols quarantined by the data checks this run. */
  dataIssues: BarIssue[]
  note: string | null
}

/**
 * Work on validations for up to `budgetMs`. Saves progress after each item,
 * so a run cut short loses at most the item in hand.
 */
export async function runResearchValidation(
  supabase: SupabaseClient,
  opts: { budgetMs: number; now?: Date; log?: (m: string) => void },
): Promise<RunSummary> {
  const deadline = Date.now() + Math.max(0, opts.budgetMs)
  const worker = randomUUID()
  if (!await queueLease(supabase, 'claim_research_queue', worker)) {
    return { steps: [], idle: false, dataIssues: [], note: 'Another research worker is already running.' }
  }
  try {
    return await processQueue(supabase, worker, deadline, opts)
  } finally {
    const { error } = await supabase.rpc('release_research_queue', { worker })
    if (error) console.warn('[research] Queue lease will expire automatically:', error.message)
  }
}

async function queueLease(supabase: SupabaseClient, action: 'claim_research_queue' | 'renew_research_queue', worker: string): Promise<boolean> {
  const { data, error } = await supabase.rpc(action, { worker })
  if (error || typeof data !== 'boolean') throw new Error('Research queue lock unavailable. Check that the research migration is applied.')
  return data
}

async function processQueue(
  supabase: SupabaseClient,
  worker: string,
  deadline: number,
  opts: { now?: Date; log?: (m: string) => void },
): Promise<RunSummary> {
  const now = opts.now ?? new Date()
  const log = opts.log ?? (() => {})
  const steps: StepSummary[] = []
  const dataIssues: BarIssue[] = []
  let idle = false
  let note: string | null = null

  // Don't start an item without time for at least its cheap stage.
  while (deadline - Date.now() > 5_000) {
    if (!await queueLease(supabase, 'renew_research_queue', worker)) {
      note = 'Research queue lease expired; progress can resume on the next run.'
      break
    }
    const item = await pickWork(supabase, now)
    if (!item) { idle = true; break }
    const { plan } = item
    log(`→ ${plan.strategy.id} [${item.state.mode}] stage ${item.state.stage} on ${plan.universe.join(', ')}`)

    const { bars, missing } = await fetchUniverse(plan.universe, now, item.state.isStart)
    if (!bars.length) {
      note = 'No price data reachable right now — validation will retry next run.'
      break
    }
    // No staleness check here: research judges history, and a feed that is a
    // few days behind must never fail a strategy permanently. (Live trading
    // has its own staleness block — lib/risk/risk-units getDataHealth.)
    const check = checkBars(bars, { assetClass: plan.assetClass })
    const issues = [...missing, ...check.issues]
    dataIssues.push(...issues)
    const stats = await loadTrialStats(supabase)
    if (!stats || stats.trials < plan.combos) {
      throw new Error('Research trial count unavailable or incomplete; validation will retry without a verdict.')
    }
    const lastHoldoutEnd = await familyHoldoutEnd(supabase, plan, plan.fingerprint)
    if (!await queueLease(supabase, 'renew_research_queue', worker)) {
      note = 'Research queue lease expired; progress can resume on the next run.'
      break
    }

    let state: ValidationState
    try {
      state = await advanceValidation({
        strategy: plan.strategy, grid: plan.grid, bars: check.clean, universe: plan.universe,
        assetClass: plan.assetClass, calendar: calendarFor(plan.assetClass),
        costBps: oneWayCostBps(plan.assetClass), nTrials: stats.trials, srVariance: stats.srVariance,
        lastHoldoutEnd,
        today: today(now), deadline: Math.min(deadline, Date.now() + 60_000), dataIssues: issues,
        quarantined: [...missing.map(m => m.symbol), ...check.quarantined], hashBars: pathHash,
      }, item.state)
    } catch (e) {
      state = { ...item.state, stage: 'done', verdict: 'error', reason: `Validation crashed: ${e instanceof Error ? e.message : String(e)}` }
    }

    const done = state.stage === 'done'
    const sample = done && state.verdict === 'pass' ? state.expectation?.tradeReturns : null
    const prof = sample?.length ? expectedProfile(sample) : null
    const { data: saved, error: saveError } = await supabase.rpc('save_research_checkpoint', {
      worker,
      trial: {
        fingerprint: plan.fingerprint, strategy_id: plan.strategy.id,
        verdict: done ? state.verdict : 'running', failed_gate: state.failedGate, reason: state.reason,
        gates: state.gates, progress: state as unknown as Record<string, unknown>,
        sharpe_per_period: state.sharpePerPeriod, periods: state.periods, round_trips: state.roundTrips,
        holdout_end: state.holdoutEnd, data_hash: state.isDataHash, code_version: codeVersion(),
        tested_at: done ? now.toISOString() : undefined,
      },
      expectation: prof ? {
        trade_returns: sample, per_trade_sharpe: prof.perTradeSharpe, max_drawdown: prof.maxDrawdown, trades: prof.trades,
      } : null,
    })
    if (saveError) throw new Error('Could not save the research checkpoint; validation will retry.')
    if (saved !== true) {
      note = 'Research checkpoint was not saved; progress can resume on the next run.'
      break
    }
    if (done && item.proposalId) {
      await markProposal(supabase, item.proposalId, state.verdict === 'pass' ? 'backtested' : 'rejected', {
        status: 'tested', fingerprint: plan.fingerprint, verdict: state.verdict, failedGate: state.failedGate, reason: state.reason,
      })
    }

    const prog = state.stage === 'perm_is' ? `${state.isDone} in-sample shuffles (${state.isBeats} matched or beat the result)`
      : state.stage === 'perm_wf' ? `${state.wfDone} walk-forward shuffles (${state.wfBeats} matched or beat the result)`
      : state.waitUntil ? `waiting for new data until ${state.waitUntil}` : ''
    steps.push({ strategyId: plan.strategy.id, fingerprint: plan.fingerprint, mode: state.mode, stage: state.stage, verdict: done ? state.verdict : 'running', failedGate: state.failedGate, progress: prog })
    log(`  ${done ? state.verdict.toUpperCase() : 'saved'}${state.failedGate ? ` — ${state.failedGate}` : ''}${prog ? ` (${prog})` : ''}`)
    if (state === item.state && !state.waitUntil) break
  }

  return { steps, idle, dataIssues, note }
}
