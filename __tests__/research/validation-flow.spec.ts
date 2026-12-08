/**
 * The validation stage machine end to end, with the thresholds loosened so a
 * toy strategy on a toy series walks through every stage quickly. What is
 * tested is the PROCESS: gate order, permutations resuming where they
 * stopped, early stopping, locked-away data looked at once and only after
 * everything else passed, and waiting for new data once it is spent.
 */

import { describe, it, expect, vi } from 'vitest'

const D = vi.hoisted(() => ({ isPerms: 6, isMaxP: 1.01 }))

vi.mock('@/lib/config/product-defaults', async (orig) => {
  const actual = await orig<Record<string, unknown>>()
  return {
    ...actual,
    DSR_MIN: 0,
    LUCK_FAMILY_ALPHA: 0.999,
    VALIDATION_MIN_ROUND_TRIPS: 1,
    VALIDATION_COST_MULTIPLIER: 2,
    VALIDATION_HOLDOUT_FRACTION: 0.3,
    VALIDATION_MIN_HOLDOUT_DAYS: 20,
    VALIDATION_MIN_HOLDOUT_SHARPE: -100,
    VALIDATION_MIN_IS_SHARPE: -100,
    VALIDATION_SUSPICIOUS_IS_SHARPE: 100,
    VALIDATION_WF_TRAIN_DAYS: 120,
    VALIDATION_WF_WINDOWS: 6,
    VALIDATION_WF_MIN_TEST_DAYS: 10,
    VALIDATION_WF_MIN_PROFITABLE: 0,
    VALIDATION_WF_MIN_ROBUSTNESS: -100,
    VALIDATION_PLATEAU_MIN_RATIO: -100,
    get VALIDATION_IS_PERMUTATIONS() { return D.isPerms },
    get VALIDATION_IS_MAX_P() { return D.isMaxP },
    VALIDATION_WF_PERMUTATIONS: 4,
    VALIDATION_WF_MAX_P_SHORT: 1.01,
    VALIDATION_WF_MAX_P_LONG: 1.01,
  }
})

import { advanceValidation, initialState, type ValidationContext, type ValidationState } from '@/lib/research/validation'
import { mulberry32 } from '@/lib/research/permutation'
import { dataHash, pathHash } from '@/lib/research/trials'
import { BaseStrategy, type ParamGrid, type StrategySignal } from '@/lib/strategies/base-strategy'
import type { PriceBar } from '@/lib/backtester'

class TrendTest extends BaseStrategy {
  readonly id = 'trend_test'
  readonly displayName = 'Trend test'
  readonly edgeClassification = 'momentum' as const
  readonly defaultBroker = 'paper'
  readonly defaultAssetClass = 'stocks'
  constructor(private readonly lookback = 10) { super(); this.minBars = 25 }
  paramGrid(): ParamGrid { return { lookback: [5, 10, 20] } }
  withParams(p: Record<string, number>) { return new TrendTest(p.lookback ?? this.lookback) }
  async generateSignal(symbol: string, bars: PriceBar[]): Promise<StrategySignal | null> {
    const w = bars.slice(-this.lookback)
    const sma = w.reduce((s, b) => s + b.close, 0) / w.length
    return { strategyId: this.id, symbol, side: bars[bars.length - 1].close > sma ? 'buy' : 'sell', strength: 1, expectedReturn: 0, assetClass: 'stocks' }
  }
}

function trending(n: number): PriceBar[] {
  const rand = mulberry32(3)
  const out: PriceBar[] = []
  const d = new Date('2021-01-04T00:00:00Z')
  let close = 100, prev = 0
  while (out.length < n) {
    const w = d.getUTCDay()
    if (w !== 0 && w !== 6) {
      const r = 0.0008 + 0.8 * prev + (rand() - 0.5) * 0.01
      prev = r
      const open = close * Math.exp((rand() - 0.5) * 0.002)
      const c = open * Math.exp(r)
      out.push({ symbol: 'TRND', date: d.toISOString().slice(0, 10), open, high: Math.max(open, c) * 1.001, low: Math.min(open, c) * 0.999, close: c, volume: 1e6 })
      close = c
    }
    d.setUTCDate(d.getUTCDate() + 1)
  }
  return out
}

const bars = trending(500)
const last = bars[bars.length - 1].date
const ctx = (over: Partial<ValidationContext> = {}): ValidationContext => ({
  strategy: new TrendTest(), grid: { lookback: [5, 10, 20] }, bars, universe: ['TRND'], assetClass: 'stocks',
  calendar: 'weekdays', costBps: 4, nTrials: 3, srVariance: null, lastHoldoutEnd: null, today: last,
  deadline: Date.now() + 60_000, dataIssues: [], quarantined: [], hashBars: dataHash, ...over,
})

describe('validation stage machine', () => {
  it('walks every gate in order, and looks at locked-away data last', async () => {
    D.isPerms = 6; D.isMaxP = 1.01
    const s = await advanceValidation(ctx(), initialState('full', 1))
    expect(s.verdict).toBe('pass')
    expect(s.stage).toBe('done')
    expect(s.gates.map(g => g.name)).toEqual([
      'Clean data', 'Enough history', 'No look-ahead', 'In-sample fit', 'Parameter plateau', 'Sample size',
      'Costs ×2', 'Walk-forward', 'Significance', 'Selection bias',
      'In-sample permutation', 'Walk-forward permutation', 'Unseen data',
    ])
    expect(s.isDone).toBe(6)
    expect(s.wfDone).toBe(4)
    expect(s.holdoutEnd).toBe(last)
    expect(s.expectation?.tradeReturns.length).toBeGreaterThan(0)
    expect(s.reason).toContain('your decision')
  }, 60_000)

  it('stops the permutation test early once it can no longer pass', async () => {
    D.isPerms = 1000; D.isMaxP = 0.01
    const first = await advanceValidation(ctx({ deadline: Date.now() + 60_000 }), initialState('full', 1))
    // Let the cheap stage run, then make every shuffled path "beat" the real one.
    const atPerm: ValidationState = { ...first, stage: 'perm_is', verdict: 'running', gates: first.gates.slice(0, 10), isDone: 0, isBeats: 0, realIs: -1e9, wfDone: 0, holdoutEnd: null }
    const s = await advanceValidation(ctx(), atPerm)
    expect(s.verdict).toBe('fail')
    expect(s.failedGate).toBe('In-sample permutation')
    expect(s.isDone).toBe(10)            // 10 beats > the 9 allowed at p < 1% of 1,000 — stopped there
    expect(s.gates[s.gates.length - 1].actual).toContain('stopped early')
    expect(s.holdoutEnd).toBeNull()      // locked-away data untouched
  }, 60_000)

  it('resumes a permutation test where it stopped', async () => {
    D.isPerms = 6; D.isMaxP = 1.01
    const first = await advanceValidation(ctx(), initialState('full', 1))
    const resumed: ValidationState = { ...first, stage: 'perm_is', verdict: 'running', gates: first.gates.slice(0, 10), isDone: 3, isBeats: 0, realIs: 1e9, wfDone: 0, holdoutEnd: null }
    // Out of time: nothing more happens.
    const paused = await advanceValidation(ctx({ deadline: Date.now() - 1 }), resumed)
    expect(paused.isDone).toBe(3)
    const s = await advanceValidation(ctx(), resumed)
    expect(s.isDone).toBe(6)             // continued from 3, not restarted
    expect(s.gates.find(g => g.name === 'In-sample permutation')!.actual).toContain('0 of 6')
  }, 60_000)

  it('restarts when the in-sample prices were revised since the last run', async () => {
    const st: ValidationState = { ...initialState('full', 1), stage: 'perm_is', isEnd: bars[300].date, isDataHash: 'not-this-data', isDone: 40 }
    const s = await advanceValidation(ctx({ deadline: Date.now() - 1 }), st)
    expect(s.stage).toBe('cheap')
    expect(s.isDone).toBe(0)
    expect(s.reason).toContain('revised')
  })

  it('a resumed run is not restarted by a moved fetch window or a dividend back-adjustment', async () => {
    D.isPerms = 6; D.isMaxP = 1.01
    const c0 = ctx({ hashBars: pathHash })
    const first = await advanceValidation({ ...c0, deadline: Date.now() + 60_000 }, initialState('full', 1))
    const atPerm: ValidationState = {
      ...first, stage: 'perm_is', verdict: 'running', gates: first.gates.slice(0, 10),
      isDone: 3, isBeats: 0, realIs: 1e9, wfDone: 0, holdoutEnd: null,
      isDataHash: pathHash(bars.filter(b => b.date >= first.isStart! && b.date <= first.isEnd!)),
    }
    // Tomorrow: Yahoo rescaled all past prices for a new dividend, and the
    // fetch now has extra older bars before isStart (and newer ones after isEnd).
    const older: PriceBar[] = [{ ...bars[0], date: '2020-12-31' }]
    const rescaled = [...older, ...bars].map(b => ({ ...b, open: b.open * 0.97, high: b.high * 0.97, low: b.low * 0.97, close: b.close * 0.97 }))
    const s = await advanceValidation(ctx({ hashBars: pathHash, bars: rescaled }), atPerm)
    expect(s.reason ?? '').not.toContain('revised')
    expect(s.isDone).toBe(6)                       // carried on from 3
  }, 60_000)

  it('once this strategy + symbols spent its locked-away data, a new idea waits for new data', async () => {
    const spentThrough = bars[bars.length - 6].date
    const st: ValidationState = { ...initialState('full', 1), stage: 'holdout', isEnd: spentThrough, chosenParams: { lookback: 10 } }
    const s = await advanceValidation(ctx({ lastHoldoutEnd: spentThrough }), st)
    expect(s.verdict).toBe('running')
    expect(s.stage).toBe('holdout')
    expect(s.waitUntil! > last).toBe(true)
    expect(s.holdoutEnd).toBeNull()
    expect(s.reason).toContain('already used')
    // Until then, nothing runs.
    const again = await advanceValidation(ctx(), s)
    expect(again).toBe(s)
  })

  it('a fresh idea for a family whose holdout was spent only judges data after that look', async () => {
    D.isPerms = 6; D.isMaxP = 1.01
    const spentThrough = bars[400].date
    const s = await advanceValidation(ctx({ lastHoldoutEnd: spentThrough }), initialState('full', 2))
    expect(s.isEnd).toBe(spentThrough)
    expect(s.verdict).toBe('pass')
    const unseen = s.gates.find(g => g.name === 'Unseen data')!
    expect(unseen.required).toContain(bars[401].date)
  }, 60_000)
})
