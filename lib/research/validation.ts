/**
 * Research validation gates (paper review, Phase B).
 *
 * The system's main job is rejecting lucky strategies, not finding them.
 * Code runs every backtest and every number here; no model computes or
 * estimates a result. A strategy idea (a strategy + a parameter grid + its
 * symbols) must pass, in order:
 *
 *   cheap stage (seconds)
 *     1  Clean data          bad symbols are quarantined; none left = fail
 *     2  Enough history      room for 6 walk-forward windows after 4 years of training
 *     3  No look-ahead       fills at the next bar's open; future bars never reach a decision
 *     4  In-sample fit       Sharpe ≥ VALIDATION_MIN_IS_SHARPE, < VALIDATION_SUSPICIOUS_IS_SHARPE
 *     5  Parameter plateau   neighbouring settings keep ≥ VALIDATION_PLATEAU_MIN_RATIO of it
 *     6  Sample size         ≥ VALIDATION_MIN_ROUND_TRIPS round trips
 *     7  Costs ×2            still profitable with costs doubled
 *     8  Walk-forward        profitable in ≥ 5 of 6 windows, and OOS/IS Sharpe ≥ VALIDATION_WF_MIN_ROBUSTNESS
 *     9  Significance        t ≥ the Bonferroni bar for every idea tried
 *    10  Selection bias      deflated Sharpe ≥ DSR_MIN
 *   slow stages (resumable, may span many runs)
 *    11  In-sample permutation     re-optimise on 1,000 shuffled paths; p < 1%
 *    12  Walk-forward permutation  shuffle after the first training window; p < 5% / 1%
 *   last, and only if everything else passed
 *    13  Unseen data        Sharpe ≥ 0.5 on locked-away data, looked at ONCE
 *
 * Locked-away (holdout) data is spent once per strategy + symbols: a later
 * idea for the same strategy and symbols may only judge data that arrived
 * after the last look, and waits until there is enough of it.
 *
 * Parameters are picked from the middle of a plateau (the setting whose
 * worst neighbour is best), never from a single-setting spike.
 */

import { runBacktest, LookaheadError, type PriceBar } from '@/lib/backtester'
import { runWalkForward, gridCombinations } from '@/lib/backtester-advanced'
import type { BaseStrategy, ParamGrid } from '@/lib/strategies/base-strategy'
import type { BacktestJob, BacktestTrade } from '@/lib/types'
import { luckThreshold, tStat } from '@/lib/strategies/luck'
import { deflatedSharpe, perPeriodSharpe } from '@/lib/stats/deflated-sharpe'
import { permuteBars, permutationP, maxBeatsAllowed } from '@/lib/research/permutation'
import { equityReturns } from '@/lib/research/trials'
import { liquidityFrom, capacityUsd } from '@/lib/costs/impact'
import type { BarIssue, Calendar } from '@/lib/data/bar-checks'
import {
  DSR_MIN, LUCK_FAMILY_ALPHA,
  VALIDATION_MIN_ROUND_TRIPS, VALIDATION_COST_MULTIPLIER, VALIDATION_HOLDOUT_FRACTION,
  VALIDATION_MIN_HOLDOUT_DAYS, VALIDATION_MIN_HOLDOUT_SHARPE, VALIDATION_MIN_IS_SHARPE,
  VALIDATION_SUSPICIOUS_IS_SHARPE, VALIDATION_WF_TRAIN_DAYS, VALIDATION_WF_WINDOWS,
  VALIDATION_WF_MIN_TEST_DAYS, VALIDATION_WF_MIN_PROFITABLE, VALIDATION_WF_MIN_ROBUSTNESS, VALIDATION_PLATEAU_MIN_RATIO,
  VALIDATION_IS_PERMUTATIONS, VALIDATION_IS_MAX_P, VALIDATION_WF_PERMUTATIONS,
  VALIDATION_WF_MAX_P_SHORT, VALIDATION_WF_MAX_P_LONG, IMPACT_Y,
} from '@/lib/config/product-defaults'

// ─── Types ───────────────────────────────────────────────────────────────────

export interface GateResult {
  name: string
  /** Plain-language requirement. */
  required: string
  /** Plain-language result. */
  actual: string
  pass: boolean
  /** False when there was nothing to judge yet (missing data is reported as missing). */
  evaluable: boolean
  pValue?: number | null
}

export type Stage = 'cheap' | 'perm_is' | 'perm_wf' | 'holdout' | 'done'
export type Verdict = 'running' | 'pass' | 'fail' | 'error'

export interface Expectation {
  /** Per-trade returns of the walk-forward test windows (what paper should look like). */
  tradeReturns: number[]
  /** Average out-of-sample annualized Sharpe across the windows. */
  oosSharpe: number
}

export interface ValidationState {
  mode: 'full' | 'recheck'
  stage: Stage
  verdict: Verdict
  failedGate: string | null
  reason: string | null
  gates: GateResult[]
  isStart: string | null
  isEnd: string | null
  firstTestStart: string | null
  trainDays: number
  testDays: number
  chosenParams: Record<string, number> | null
  /** Hash of the in-sample bars the slow stages are scored on (resume guard). */
  isDataHash: string | null
  seedBase: number
  realIs: number | null
  isDone: number
  isBeats: number
  realWf: number | null
  wfDone: number
  wfBeats: number
  wfYears: number
  /** Holdout waits for new data until this date (YYYY-MM-DD). */
  waitUntil: string | null
  holdoutEnd: string | null
  sharpePerPeriod: number | null
  periods: number | null
  roundTrips: number | null
  expectation: Expectation | null
  dataIssues: BarIssue[]
  /** Order size (USD) at which market impact alone would eat the average per-trade edge. */
  capacityUsd?: number | null
}

export interface ValidationContext {
  strategy: BaseStrategy
  grid: ParamGrid | null
  /** Clean, adjusted bars through `today` (quarantined symbols already removed). */
  bars: PriceBar[]
  universe: string[]
  assetClass: string
  calendar: Calendar
  costBps: number
  /** Every idea tried so far (sum of combos in the trial log). */
  nTrials: number
  srVariance: number | null
  /** Last locked-away day this strategy + symbols already looked at (null = never). */
  lastHoldoutEnd: string | null
  today: string
  /** Stop starting new work after this (ms epoch). */
  deadline: number
  dataIssues: BarIssue[]
  quarantined: string[]
  /**
   * Hash of the in-sample price PATH (injected). Use pathHash: it ignores a
   * constant rescaling of a symbol's history, which is what a new dividend's
   * back-adjustment does, so a dividend doesn't restart a slow test.
   */
  hashBars: (bars: PriceBar[]) => string
}

export function initialState(mode: 'full' | 'recheck', seedBase: number): ValidationState {
  return {
    mode, stage: 'cheap', verdict: 'running', failedGate: null, reason: null, gates: [],
    isStart: null, isEnd: null, firstTestStart: null, trainDays: VALIDATION_WF_TRAIN_DAYS, testDays: 0,
    chosenParams: null, isDataHash: null, seedBase,
    realIs: null, isDone: 0, isBeats: 0, realWf: null, wfDone: 0, wfBeats: 0, wfYears: 0,
    waitUntil: null, holdoutEnd: null, sharpePerPeriod: null, periods: null, roundTrips: null,
    expectation: null, dataIssues: [], capacityUsd: null,
  }
}

// ─── Pure helpers ────────────────────────────────────────────────────────────

export const gate = (name: string, required: string, actual: string, pass: boolean, evaluable = true, pValue?: number | null): GateResult =>
  ({ name, required, actual, pass, evaluable, ...(pValue !== undefined ? { pValue } : {}) })

const pct = (x: number, d = 1) => `${x >= 0 ? '+' : '−'}${Math.abs(x).toFixed(d)}%`
const fmtP = (p: number) => (p < 0.001 ? p.toExponential(1) : p.toFixed(3))
const paramText = (p: Record<string, number> | null) =>
  p && Object.keys(p).length ? Object.entries(p).map(([k, v]) => `${k} ${v}`).join(', ') : 'default settings'

/** Trading days in a year for this calendar. */
export function periodsPerYearFor(cal: Calendar): number { return cal === 'daily' ? 365 : 252 }

/** Annualized Sharpe of daily returns after a cash rate — the backtester's own convention. */
export function annualizedSharpe(returns: number[], riskFreeAnnual = 0.05): number {
  if (returns.length < 2 || returns.every(r => r === returns[0])) return 0
  const rf = riskFreeAnnual / 252
  const ex = returns.map(r => r - rf)
  const m = ex.reduce((s, r) => s + r, 0) / ex.length
  const sd = Math.sqrt(ex.reduce((s, r) => s + (r - m) ** 2, 0) / (ex.length - 1))
  return sd > 0 ? (m / sd) * Math.sqrt(252) : 0
}

/**
 * Split the history: everything up to the cut is in-sample; the rest is
 * locked away. When this strategy + symbols already looked at locked-away
 * data, only data AFTER that look may be judged — the cut moves to it.
 */
export function splitHistory(dates: string[], lastHoldoutEnd: string | null, fraction = VALIDATION_HOLDOUT_FRACTION):
  { isStart: string; isEnd: string; holdoutDays: number } | null {
  if (dates.length < 2) return null
  let cutIdx: number
  if (lastHoldoutEnd) {
    cutIdx = dates.findIndex(d => d > lastHoldoutEnd)
    if (cutIdx === -1) cutIdx = dates.length
  } else {
    cutIdx = Math.floor(dates.length * (1 - fraction))
  }
  if (cutIdx < 1) return null
  return { isStart: dates[0], isEnd: dates[cutIdx - 1], holdoutDays: dates.length - cutIdx }
}

/** Walk-forward test window length that gives exactly `windows` windows after training. */
export function testDaysFor(inSampleDays: number, trainDays = VALIDATION_WF_TRAIN_DAYS, windows = VALIDATION_WF_WINDOWS): number {
  return Math.floor((inSampleDays - trainDays) / windows)
}

export interface ComboScore { params: Record<string, number>; sharpe: number }

/** Settings that differ from `params` in exactly one parameter, by one step of the grid. */
export function neighboursOf(params: Record<string, number>, grid: ParamGrid): Array<Record<string, number>> {
  const out: Array<Record<string, number>> = []
  for (const [k, values] of Object.entries(grid)) {
    const sorted = [...values].sort((a, b) => a - b)
    const i = sorted.indexOf(params[k])
    if (i === -1) continue
    for (const j of [i - 1, i + 1]) {
      if (j >= 0 && j < sorted.length) out.push({ ...params, [k]: sorted[j] })
    }
  }
  return out
}

const keyOf = (p: Record<string, number>) => JSON.stringify(Object.keys(p).sort().map(k => [k, p[k]]))

/**
 * Pick from the middle of the plateau: the setting whose WORST neighbourhood
 * score (its own Sharpe and its neighbours') is best; ties go to the setting
 * with more neighbours (inside the grid, not at an edge whose far side is
 * unknown), then to the higher neighbourhood average. Reports how much of
 * the chosen setting's Sharpe its weakest neighbour keeps (null: nothing to
 * compare).
 */
export function plateauPick(scores: ComboScore[], grid: ParamGrid | null): { chosen: ComboScore; weakestNeighbourRatio: number | null } {
  if (!scores.length) throw new Error('no scores')
  if (!grid || scores.length === 1) {
    const best = [...scores].sort((a, b) => b.sharpe - a.sharpe)[0]
    return { chosen: best, weakestNeighbourRatio: null }
  }
  const byKey = new Map(scores.map(s => [keyOf(s.params), s]))
  const rank = (s: ComboScore) => {
    const ns = neighboursOf(s.params, grid).map(p => byKey.get(keyOf(p))).filter((x): x is ComboScore => !!x)
    const all = [s.sharpe, ...ns.map(n => n.sharpe)]
    return { worst: Math.min(...all), interior: ns.length, mean: all.reduce((a, b) => a + b, 0) / all.length }
  }
  let chosen = scores[0], best = rank(scores[0])
  for (const s of scores.slice(1)) {
    const r = rank(s)
    const better = r.worst !== best.worst ? r.worst > best.worst
      : r.interior !== best.interior ? r.interior > best.interior
      : r.mean > best.mean
    if (better) { chosen = s; best = r }
  }
  const ns = neighboursOf(chosen.params, grid).map(p => byKey.get(keyOf(p))).filter((x): x is ComboScore => !!x)
  if (!ns.length || chosen.sharpe <= 0) return { chosen, weakestNeighbourRatio: null }
  return { chosen, weakestNeighbourRatio: Math.min(...ns.map(n => n.sharpe)) / chosen.sharpe }
}

/** Per-trade returns from a backtest trade log (each sell vs its cost basis). */
export function tradeReturnsFrom(trades: BacktestTrade[] | null | undefined): number[] {
  return (trades ?? [])
    .filter(t => t.action === 'sell' && typeof t.pnl === 'number' && t.notional - (t.pnl ?? 0) > 0)
    .map(t => (t.pnl as number) / (t.notional - (t.pnl as number)))
}

// ─── Backtest plumbing ───────────────────────────────────────────────────────

function jobFor(strategyId: string, bars: PriceBar[], universe: string[]): BacktestJob {
  const dates = bars.map(b => b.date).sort()
  return {
    id: 'validation', user_id: 'research', strategy_id: strategyId, name: `validate ${strategyId}`,
    symbols: universe, asset_class: 'research', start_date: dates[0] ?? '', end_date: dates[dates.length - 1] ?? '',
    initial_capital_usd: 100_000, rebalance_frequency: 'daily', benchmark_symbol: universe[0] ?? 'SPY',
    status: 'running', metadata: {}, created_at: new Date(0).toISOString(),
  }
}

interface RunOut { sharpe: number; totalReturnPct: number; roundTrips: number; returns: number[]; equity: Array<{ date: string; value: number }>; trades: BacktestTrade[] }

async function backtest(ctx: ValidationContext, bars: PriceBar[], params: Record<string, number> | null, costBps: number): Promise<RunOut> {
  const strategy = params && Object.keys(params).length ? ctx.strategy.withParams(params) : ctx.strategy
  const symbols = [...new Set(bars.map(b => b.symbol))]
  const { result, error } = await runBacktest({ job: jobFor(ctx.strategy.id, bars, symbols), bars, oneWayCostBps: costBps, impactCoefficient: IMPACT_Y, strategy })
  if (error) throw new Error(error)
  return {
    sharpe: result.sharpe_ratio ?? 0,
    totalReturnPct: result.total_return_pct ?? 0,
    roundTrips: (result.trade_log ?? []).filter(t => t.action === 'sell').length,
    returns: equityReturns(result.equity_curve),
    equity: result.equity_curve ?? [],
    trades: result.trade_log ?? [],
  }
}

/** Best (plateau-picked) in-sample score over the whole grid. */
async function optimise(ctx: ValidationContext, bars: PriceBar[]) {
  const combos = ctx.grid ? gridCombinations(ctx.grid) : [{}]
  const scores: Array<ComboScore & { run: RunOut }> = []
  for (const params of combos) {
    const run = await backtest(ctx, bars, params, ctx.costBps)
    scores.push({ params, sharpe: run.sharpe, run })
  }
  const pick = plateauPick(scores, ctx.grid)
  return { ...pick, chosenRun: (pick.chosen as ComboScore & { run: RunOut }).run, combos: combos.length }
}

/** The strategy with THIS idea's grid (a proposal may patch the library grid). */
function withGrid(ctx: ValidationContext): BaseStrategy {
  const s = Object.create(ctx.strategy) as BaseStrategy
  s.paramGrid = () => ctx.grid
  return s
}

async function walkForward(ctx: ValidationContext, bars: PriceBar[], testDays: number) {
  const symbols = [...new Set(bars.map(b => b.symbol))]
  return runWalkForward({
    job: jobFor(ctx.strategy.id, bars, symbols), bars, strategy: withGrid(ctx),
    trainDays: VALIDATION_WF_TRAIN_DAYS, testDays, oneWayCostBps: ctx.costBps, impactCoefficient: IMPACT_Y,
  })
}

const datesOf = (bars: PriceBar[]) => [...new Set(bars.map(b => b.date))].sort()

/**
 * The pinned in-sample window [isStart, isEnd]. The fetch window moves every
 * day ("the last 12 years"), so the slow stages must slice by BOTH ends or a
 * resumed run would score different data.
 */
const pinned = (bars: PriceBar[], s: ValidationState) =>
  bars.filter(b => (!s.isStart || b.date >= s.isStart) && (!s.isEnd || b.date <= s.isEnd))

// ─── Stages ──────────────────────────────────────────────────────────────────

function fail(state: ValidationState, gates: GateResult[]): ValidationState {
  const first = gates.find(g => !g.pass)
  return {
    ...state, gates, stage: 'done', verdict: 'fail',
    failedGate: first?.name ?? null,
    reason: first ? `${first.name}: ${first.actual} (needed ${first.required}).` : null,
  }
}

async function cheapStage(ctx: ValidationContext, s: ValidationState): Promise<ValidationState> {
  const gates: GateResult[] = []
  const dataIssues = ctx.dataIssues

  // 1. Clean data
  const symbolsLeft = [...new Set(ctx.bars.map(b => b.symbol))]
  gates.push(gate(
    'Clean data',
    'no missing, gapped, jumping or stale price series',
    ctx.quarantined.length
      ? `left out ${ctx.quarantined.join(', ')} (${dataIssues.map(i => `${i.symbol}: ${i.detail}`).join('; ')})${symbolsLeft.length ? `; testing ${symbolsLeft.join(', ')}` : ''}`
      : `${symbolsLeft.length} symbol${symbolsLeft.length === 1 ? '' : 's'} clean`,
    symbolsLeft.length > 0,
  ))
  if (!symbolsLeft.length) return { ...fail(s, gates), dataIssues }

  // 2. Enough history
  const dates = datesOf(ctx.bars)
  const split = splitHistory(dates, ctx.lastHoldoutEnd)
  const isDates = split ? dates.filter(d => d >= split.isStart && d <= split.isEnd) : []
  const testDays = testDaysFor(isDates.length)
  const need = VALIDATION_WF_TRAIN_DAYS + VALIDATION_WF_WINDOWS * VALIDATION_WF_MIN_TEST_DAYS
  gates.push(gate(
    'Enough history',
    `≥ ${need} in-sample trading days (4 years of training + ${VALIDATION_WF_WINDOWS} test windows)`,
    `${isDates.length} in-sample days${split ? ` (${split.isStart} → ${split.isEnd})` : ''}`,
    testDays >= VALIDATION_WF_MIN_TEST_DAYS,
  ))
  if (!split || testDays < VALIDATION_WF_MIN_TEST_DAYS) return { ...fail(s, gates), dataIssues }

  const isBars = ctx.bars.filter(b => b.date <= split.isEnd)

  // 3. No look-ahead (the engine throws if a future bar reaches a decision)
  let opt: Awaited<ReturnType<typeof optimise>>
  try {
    opt = await optimise(ctx, isBars)
  } catch (e) {
    const lookahead = e instanceof LookaheadError
    gates.push(gate('No look-ahead', 'fills at the next bar\'s open; future bars never reach a decision',
      lookahead ? e.message : `backtest failed: ${e instanceof Error ? e.message : String(e)}`, false))
    return { ...fail(s, gates), verdict: lookahead ? 'fail' : 'error', dataIssues }
  }
  gates.push(gate('No look-ahead', 'fills at the next bar\'s open; future bars never reach a decision', 'guard active, no leak', true))

  const chosen = opt.chosen
  const run = opt.chosenRun

  // 4. In-sample fit: excellent, but not suspiciously perfect
  gates.push(gate(
    'In-sample fit',
    `Sharpe ≥ ${VALIDATION_MIN_IS_SHARPE} and below ${VALIDATION_SUSPICIOUS_IS_SHARPE} (higher usually means a leak or overfitting)`,
    `Sharpe ${chosen.sharpe.toFixed(2)} with ${paramText(chosen.params)}`,
    chosen.sharpe >= VALIDATION_MIN_IS_SHARPE && chosen.sharpe < VALIDATION_SUSPICIOUS_IS_SHARPE,
  ))

  // 5. Parameter plateau
  gates.push(opt.weakestNeighbourRatio == null
    ? gate('Parameter plateau', `neighbouring settings keep ≥ ${VALIDATION_PLATEAU_MIN_RATIO * 100}% of the Sharpe`,
        ctx.grid ? 'no neighbouring setting to compare' : 'no tunable parameters', chosen.sharpe > 0 || !ctx.grid)
    : gate('Parameter plateau', `neighbouring settings keep ≥ ${VALIDATION_PLATEAU_MIN_RATIO * 100}% of the Sharpe`,
        `weakest neighbour keeps ${(opt.weakestNeighbourRatio * 100).toFixed(0)}%`,
        opt.weakestNeighbourRatio >= VALIDATION_PLATEAU_MIN_RATIO))

  // 6. Sample size
  gates.push(gate('Sample size', `≥ ${VALIDATION_MIN_ROUND_TRIPS} round-trip trades`, `${run.roundTrips} round trips`,
    run.roundTrips >= VALIDATION_MIN_ROUND_TRIPS))

  // 7. Costs ×2
  const doubled = await backtest(ctx, isBars, chosen.params, ctx.costBps * VALIDATION_COST_MULTIPLIER)
  gates.push(gate('Costs ×2', `still profitable with costs ×${VALIDATION_COST_MULTIPLIER} (${(ctx.costBps * VALIDATION_COST_MULTIPLIER).toFixed(0)} bps a side)`,
    `${pct(doubled.totalReturnPct)} in-sample`, doubled.totalReturnPct > 0))

  // 8. Walk-forward: consistency and robustness
  const wf = await walkForward(ctx, isBars, testDays)
  const profitable = wf.windows.filter(w => (w.testResult.total_return_pct ?? 0) > 0).length
  const need5 = Math.ceil((VALIDATION_WF_MIN_PROFITABLE / VALIDATION_WF_WINDOWS) * wf.windows.length)
  gates.push(gate('Walk-forward', `profitable in ≥ ${VALIDATION_WF_MIN_PROFITABLE} of ${VALIDATION_WF_WINDOWS} windows, and out-of-sample Sharpe ≥ ${VALIDATION_WF_MIN_ROBUSTNESS} × in-sample`,
    `${profitable} of ${wf.windows.length} profitable; robustness ${wf.robustnessRatio.toFixed(2)}`,
    wf.windows.length > 0 && profitable >= need5 && wf.robustnessRatio >= VALIDATION_WF_MIN_ROBUSTNESS))

  // 9. Significance — charged for every idea tried
  const n = Math.max(1, ctx.nTrials)
  const t = tStat(run.returns)
  const z = luckThreshold(n)
  gates.push(gate('Significance', `t ≥ ${z.toFixed(2)} (${(LUCK_FAMILY_ALPHA * 100).toFixed(0)}% across ${n} ideas tried)`,
    t == null ? 'no spread in returns' : `t = ${t.toFixed(2)} over ${run.returns.length} days`,
    t != null && t >= z, t != null))

  // 10. Selection bias — deflated Sharpe
  const d = deflatedSharpe({ returns: run.returns, nTrials: n, srVariance: ctx.srVariance })
  gates.push(gate('Selection bias', `deflated Sharpe ≥ ${DSR_MIN} (after ${n} ideas tried)`,
    d == null ? 'no spread in returns' : `${d.dsr.toFixed(2)} (daily Sharpe ${d.sr.toFixed(3)} vs luck bar ${d.sr0.toFixed(3)})`,
    d != null && d.dsr >= DSR_MIN, d != null))

  const ppy = periodsPerYearFor(ctx.calendar)
  const oosTrades = wf.windows.flatMap(w => tradeReturnsFrom(w.testResult.trade_log))

  // Capacity: the order size at which square-root impact alone eats the
  // average per-trade edge (median liquidity across the symbols tested).
  const isTrades = tradeReturnsFrom(run.trades)
  const edgeBps = isTrades.length ? (isTrades.reduce((a, r) => a + r, 0) / isTrades.length) * 10_000 : 0
  const liqs = symbolsLeft
    .map(sym => liquidityFrom(isBars.filter(b => b.symbol === sym)))
    .filter((x): x is { advUsd: number; dailyVol: number } => !!x)
  const median = (xs: number[]) => { const v = [...xs].sort((a, b) => a - b); return v[Math.floor(v.length / 2)] }
  const capUsd = liqs.length ? capacityUsd(edgeBps, median(liqs.map(l => l.advUsd)), median(liqs.map(l => l.dailyVol))) : null
  const next: ValidationState = {
    ...s, gates, dataIssues,
    isStart: split.isStart, isEnd: split.isEnd, testDays,
    firstTestStart: wf.windows[0]?.testStart ?? null,
    chosenParams: Object.keys(chosen.params).length ? chosen.params : null,
    isDataHash: ctx.hashBars(isBars),
    realIs: chosen.sharpe,
    realWf: wf.avgOutOfSample.sharpe,
    wfYears: (wf.windows.length * testDays) / ppy,
    sharpePerPeriod: perPeriodSharpe(run.returns),
    periods: run.returns.length,
    roundTrips: run.roundTrips,
    expectation: { tradeReturns: oosTrades.slice(-500), oosSharpe: wf.avgOutOfSample.sharpe },
    capacityUsd: capUsd,
  }
  if (gates.some(g => !g.pass)) return fail(next, gates)
  return { ...next, stage: 'perm_is' }
}

/** In-sample permutation: re-run the same search on shuffled paths. Resumable. */
async function permIsStage(ctx: ValidationContext, s: ValidationState): Promise<ValidationState> {
  const isBars = pinned(ctx.bars, s)
  const total = VALIDATION_IS_PERMUTATIONS
  const allowed = maxBeatsAllowed(total, VALIDATION_IS_MAX_P)
  let { isDone, isBeats } = s
  while (isDone < total && isBeats <= allowed && Date.now() < ctx.deadline) {
    const permuted = permuteBars(isBars, s.seedBase + isDone)
    const best = (await optimise(ctx, permuted)).chosen.sharpe
    if (best >= (s.realIs as number)) isBeats++
    isDone++
  }
  const next = { ...s, isDone, isBeats }
  const failed = isBeats > allowed
  if (!failed && isDone < total) return next   // out of time — resume next run
  const p = permutationP(isBeats, isDone)
  const g = gate('In-sample permutation', `p < ${VALIDATION_IS_MAX_P} over ${total.toLocaleString()} shuffled price paths`,
    failed
      ? `${isBeats} of the first ${isDone} shuffled paths did as well — stopped early (p ≥ ${fmtP(p)})`
      : `p = ${fmtP(p)} (${isBeats} of ${isDone} shuffled paths did as well)`,
    !failed && p < VALIDATION_IS_MAX_P, true, p)
  const gates = [...s.gates, g]
  return g.pass ? { ...next, gates, stage: 'perm_wf' } : fail({ ...next, gates }, gates)
}

/** Walk-forward permutation: shuffle only after the first training window. Resumable. */
async function permWfStage(ctx: ValidationContext, s: ValidationState, bars: PriceBar[]): Promise<ValidationState> {
  const total = VALIDATION_WF_PERMUTATIONS
  const maxP = s.wfYears >= 2 ? VALIDATION_WF_MAX_P_LONG : VALIDATION_WF_MAX_P_SHORT
  const allowed = maxBeatsAllowed(total, maxP)
  let { wfDone, wfBeats } = s
  while (wfDone < total && wfBeats <= allowed && Date.now() < ctx.deadline) {
    const permuted = permuteBars(bars, s.seedBase + 1_000_000 + wfDone, s.firstTestStart ?? undefined)
    const wf = await walkForward(ctx, permuted, s.testDays)
    if (wf.avgOutOfSample.sharpe >= (s.realWf as number)) wfBeats++
    wfDone++
  }
  const next = { ...s, wfDone, wfBeats }
  const failed = wfBeats > allowed
  if (!failed && wfDone < total) return next
  const p = permutationP(wfBeats, wfDone)
  const name = s.mode === 'recheck' ? 'Weekly re-check: walk-forward permutation' : 'Walk-forward permutation'
  const g = gate(name, `p < ${maxP} over ${total} shuffled paths (${s.wfYears.toFixed(1)} years of walk-forward)`,
    failed
      ? `${wfBeats} of the first ${wfDone} shuffled paths did as well — stopped early (p ≥ ${fmtP(p)})`
      : `p = ${fmtP(p)} (${wfBeats} of ${wfDone} shuffled paths did as well)`,
    !failed && p < maxP, true, p)
  const gates = [...s.gates, g]
  if (!g.pass) return fail({ ...next, gates }, gates)
  if (s.mode === 'recheck') return { ...next, gates, stage: 'done', verdict: 'pass', reason: 'Passed its weekly re-check on the newest data.' }
  return { ...next, gates, stage: 'holdout' }
}

function addDays(date: string, days: number): string {
  return new Date(new Date(`${date}T00:00:00Z`).getTime() + days * 86_400_000).toISOString().slice(0, 10)
}

/** Locked-away data, looked at once — only after everything else passed. */
async function holdoutStage(ctx: ValidationContext, s: ValidationState): Promise<ValidationState> {
  const isEnd = s.isEnd as string
  const fresh = datesOf(ctx.bars).filter(d => d > isEnd)
  if (fresh.length < VALIDATION_MIN_HOLDOUT_DAYS) {
    const short = VALIDATION_MIN_HOLDOUT_DAYS - fresh.length
    const calDays = ctx.calendar === 'daily' ? short : Math.ceil(short * 7 / 5)
    return {
      ...s,
      waitUntil: addDays(ctx.today, calDays),
      reason: `Passed every other gate. Locked-away data for ${ctx.strategy.id} on these symbols was already used` +
        `${ctx.lastHoldoutEnd ? ` (through ${ctx.lastHoldoutEnd})` : ''}; waiting for ${short} more trading days of new data.`,
    }
  }
  const run = await backtest(ctx, ctx.bars, s.chosenParams, ctx.costBps)
  const holdoutStart = fresh[0]
  const holdout = run.equity.filter(e => e.date >= holdoutStart)
  // Include the step INTO the first holdout day (the last in-sample close → first holdout close).
  const startIdx = run.equity.findIndex(e => e.date >= holdoutStart)
  const series = startIdx > 0 ? run.equity.slice(startIdx - 1) : holdout
  const rets = equityReturns(series)
  const sharpe = annualizedSharpe(rets)
  const totalRet = series.length > 1 ? (series[series.length - 1].value / series[0].value - 1) * 100 : 0
  const g = gate('Unseen data', `Sharpe ≥ ${VALIDATION_MIN_HOLDOUT_SHARPE} on locked-away data (${holdoutStart} → ${fresh[fresh.length - 1]}), looked at once`,
    `Sharpe ${sharpe.toFixed(2)}, ${pct(totalRet)} over ${fresh.length} days`, sharpe >= VALIDATION_MIN_HOLDOUT_SHARPE)
  const gates = [...s.gates, g]
  const spent = { ...s, gates, holdoutEnd: fresh[fresh.length - 1], waitUntil: null }
  return g.pass
    ? { ...spent, stage: 'done', verdict: 'pass', failedGate: null, reason: `Passed all ${gates.length} gates. Paper trading it is your decision.` }
    : fail(spent, gates)
}

/** Weekly re-check: walk-forward on everything up to today, then its permutation test. */
async function recheckStage(ctx: ValidationContext, s: ValidationState): Promise<ValidationState> {
  const dates = datesOf(ctx.bars)
  const testDays = testDaysFor(dates.length)
  if (testDays < VALIDATION_WF_MIN_TEST_DAYS) {
    return { ...s, stage: 'done', verdict: 'error', reason: 'Not enough clean history for the weekly re-check.' }
  }
  const wf = await walkForward(ctx, ctx.bars, testDays)
  const profitable = wf.windows.filter(w => (w.testResult.total_return_pct ?? 0) > 0).length
  const need5 = Math.ceil((VALIDATION_WF_MIN_PROFITABLE / VALIDATION_WF_WINDOWS) * wf.windows.length)
  const last = dates[dates.length - 1]
  const g = gate('Weekly re-check: walk-forward', `profitable in ≥ ${VALIDATION_WF_MIN_PROFITABLE} of ${VALIDATION_WF_WINDOWS} windows on the newest data`,
    `${profitable} of ${wf.windows.length} profitable; robustness ${wf.robustnessRatio.toFixed(2)}`,
    wf.windows.length > 0 && profitable >= need5 && wf.robustnessRatio >= VALIDATION_WF_MIN_ROBUSTNESS)
  const gates = [...s.gates.filter(x => !x.name.startsWith('Weekly re-check')), g]
  const oosTrades = wf.windows.flatMap(w => tradeReturnsFrom(w.testResult.trade_log))
  const next: ValidationState = {
    ...s, gates, testDays, firstTestStart: wf.windows[0]?.testStart ?? null,
    realWf: wf.avgOutOfSample.sharpe, wfYears: (wf.windows.length * testDays) / periodsPerYearFor(ctx.calendar),
    // Pin the re-check to today's data so a resumed run scores the same bars.
    isStart: dates[0], isEnd: last, wfDone: 0, wfBeats: 0, isDataHash: ctx.hashBars(ctx.bars),
    expectation: { tradeReturns: oosTrades.slice(-500), oosSharpe: wf.avgOutOfSample.sharpe },
  }
  return g.pass ? { ...next, stage: 'perm_wf' } : fail(next, gates)
}

/**
 * Advance a validation as far as the deadline allows. Returns the new state;
 * `stage: 'done'` means a verdict was reached. Slow stages resume where they
 * stopped on the next call (same seeds, same in-sample data).
 */
export async function advanceValidation(ctx: ValidationContext, state: ValidationState): Promise<ValidationState> {
  let s = state
  if (s.waitUntil && s.waitUntil > ctx.today) return s

  // Resume guard: the slow stages must score the same data they started on.
  if ((s.stage === 'perm_is' || s.stage === 'perm_wf') && s.isEnd) {
    if (ctx.hashBars(pinned(ctx.bars, s)) !== s.isDataHash) {
      s = {
        ...initialState(s.mode, s.seedBase),
        gates: s.mode === 'recheck' ? s.gates.filter(g => !g.name.startsWith('Weekly re-check')) : [],
        reason: 'Price history was revised since the last run — restarted.',
      }
    }
  }

  while (s.stage !== 'done' && Date.now() < ctx.deadline) {
    const before = s
    if (s.stage === 'cheap') s = s.mode === 'recheck' ? await recheckStage(ctx, s) : await cheapStage(ctx, s)
    else if (s.stage === 'perm_is') s = await permIsStage(ctx, s)
    else if (s.stage === 'perm_wf') s = await permWfStage(ctx, s, pinned(ctx.bars, s))
    else if (s.stage === 'holdout') {
      s = await holdoutStage(ctx, s)
      if (s.waitUntil) break
    }
    if (s === before) break
  }
  return s
}
