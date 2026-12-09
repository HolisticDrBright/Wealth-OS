import { describe, it, expect } from 'vitest'
import {
  splitHistory, testDaysFor, neighboursOf, plateauPick, tradeReturnsFrom, annualizedSharpe,
  advanceValidation, initialState, type ValidationContext,
} from '@/lib/research/validation'
import { mulberry32 } from '@/lib/research/permutation'
import { dataHash } from '@/lib/research/trials'
import { BaseStrategy, type ParamGrid, type StrategySignal } from '@/lib/strategies/base-strategy'
import type { PriceBar } from '@/lib/backtester'

const days = (n: number) => Array.from({ length: n }, (_, i) => `D${String(i).padStart(5, '0')}`)

describe('history split', () => {
  it('does not report an extreme Sharpe for an unchanged equity curve', () => {
    expect(annualizedSharpe(Array(2200).fill(0))).toBe(0)
  })

  it('locks away the last 30% the first time', () => {
    const s = splitHistory(days(100), null)!
    expect(s.isEnd).toBe('D00069')
    expect(s.holdoutDays).toBe(30)
  })

  it('after a look at locked-away data, only data after that look may be judged', () => {
    const s = splitHistory(days(100), 'D00089')!
    expect(s.isEnd).toBe('D00089')
    expect(s.holdoutDays).toBe(10)
    const all = splitHistory(days(100), 'D00099')!
    expect(all.holdoutDays).toBe(0)
  })

  it('gives exactly six walk-forward windows after four years of training', () => {
    expect(testDaysFor(2117)).toBe(Math.floor((2117 - 1008) / 6))
    expect(testDaysFor(1100)).toBe(15) // too short a window — the history gate fails it
  })
})

describe('parameter plateau', () => {
  const grid: ParamGrid = { lookback: [5, 10, 20, 40, 80] }
  const at = (lb: number, sharpe: number) => ({ params: { lookback: lb }, sharpe })

  it('neighbours differ by one grid step in one parameter', () => {
    expect(neighboursOf({ lookback: 20 }, grid)).toEqual([{ lookback: 10 }, { lookback: 40 }])
    expect(neighboursOf({ lookback: 5 }, grid)).toEqual([{ lookback: 10 }])
    const two: ParamGrid = { a: [1, 2], b: [3, 4] }
    expect(neighboursOf({ a: 1, b: 3 }, two)).toEqual([{ a: 2, b: 3 }, { a: 1, b: 4 }])
  })

  it('a single-setting spike is not chosen over a plateau, and is reported as a spike', () => {
    const spike = [at(5, 0.1), at(10, 0.2), at(20, 3.0), at(40, 0.2), at(80, 0.1)]
    const p1 = plateauPick(spike, grid)
    expect(p1.weakestNeighbourRatio!).toBeLessThan(0.5)

    const plateau = [at(5, 0.2), at(10, 1.4), at(20, 1.5), at(40, 1.3), at(80, 0.3)]
    const p2 = plateauPick(plateau, grid)
    expect(p2.chosen.params.lookback).toBe(20)
    expect(p2.weakestNeighbourRatio!).toBeGreaterThan(0.8)
  })

  it('picks the middle of a plateau, not the single best setting beside a cliff or at the edge', () => {
    // 5 has the single best score but sits next to a cliff at 10; 80 is at
    // the grid's edge. 40 is inside the plateau.
    const cliff = [at(5, 1.5), at(10, 0.2), at(20, 1.1), at(40, 1.2), at(80, 1.1)]
    expect(plateauPick(cliff, grid).chosen.params.lookback).toBe(40)
  })

  it('no grid → the only setting, nothing to compare', () => {
    const r = plateauPick([{ params: {}, sharpe: 1.1 }], null)
    expect(r.weakestNeighbourRatio).toBeNull()
  })
})

describe('trade returns and Sharpe', () => {
  it('each sell against its cost basis', () => {
    expect(tradeReturnsFrom([
      { date: 'd', symbol: 'S', action: 'buy', quantity: 1, price: 100, notional: 100 },
      { date: 'd', symbol: 'S', action: 'sell', quantity: 1, price: 110, notional: 110, pnl: 10 },
      { date: 'd', symbol: 'S', action: 'sell', quantity: 1, price: 90, notional: 90, pnl: -10 },
    ])).toEqual([0.1, -0.1].map(x => expect.closeTo(x, 10)) as never)
  })

  it('annualized Sharpe after a 5% cash rate (the backtester convention)', () => {
    const flat = Array(50).fill(0.05 / 252)
    expect(annualizedSharpe(flat)).toBe(0)
    expect(annualizedSharpe([0.01, -0.005, 0.012, -0.002, 0.004])).toBeGreaterThan(0)
  })
})

// ─── Noise is rejected early, without spending permutations or the holdout ───

class CoinFlip extends BaseStrategy {
  readonly id = 'coin_flip_test'
  readonly displayName = 'Coin flip'
  readonly edgeClassification = 'systematic' as const
  readonly defaultBroker = 'paper'
  readonly defaultAssetClass = 'stocks'
  constructor(private readonly lookback = 10) { super(); this.minBars = 30 }
  paramGrid(): ParamGrid { return { lookback: [5, 10, 20] } }
  withParams(p: Record<string, number>) { return new CoinFlip(p.lookback ?? this.lookback) }
  async generateSignal(symbol: string, bars: PriceBar[]): Promise<StrategySignal | null> {
    const last = bars[bars.length - 1], prior = bars[bars.length - 1 - this.lookback]
    if (!prior) return null
    return { strategyId: this.id, symbol, side: last.close > prior.close ? 'buy' : 'sell', strength: 1, expectedReturn: 0, assetClass: 'stocks' }
  }
}

function randomWalk(n: number, seed: number): PriceBar[] {
  const rand = mulberry32(seed)
  const out: PriceBar[] = []
  const d = new Date('2012-01-02T00:00:00Z')
  let close = 100
  while (out.length < n) {
    const w = d.getUTCDay()
    if (w !== 0 && w !== 6) {
      const open = close * Math.exp((rand() - 0.5) * 0.004)
      const c = open * Math.exp((rand() - 0.5) * 0.03)
      out.push({ symbol: 'NOISE', date: d.toISOString().slice(0, 10), open, high: Math.max(open, c) * 1.002, low: Math.min(open, c) * 0.998, close: c, volume: 1e6 })
      close = c
    }
    d.setUTCDate(d.getUTCDate() + 1)
  }
  return out
}

describe('a strategy with no edge, on a random walk', () => {
  it('is rejected in the cheap stage — no permutations run, locked-away data never touched', async () => {
    const bars = randomWalk(2400, 99)
    const ctx: ValidationContext = {
      strategy: new CoinFlip(), grid: { lookback: [5, 10, 20] }, bars, universe: ['NOISE'], assetClass: 'stocks',
      calendar: 'weekdays', costBps: 4, nTrials: 50, srVariance: null, lastHoldoutEnd: null,
      today: bars[bars.length - 1].date, deadline: Date.now() + 60_000, dataIssues: [], quarantined: [], hashBars: dataHash,
    }
    const s = await advanceValidation(ctx, initialState('full', 1))
    expect(s.stage).toBe('done')
    expect(s.verdict).toBe('fail')
    expect(s.failedGate).toBeTruthy()
    expect(s.isDone).toBe(0)
    expect(s.wfDone).toBe(0)
    expect(s.holdoutEnd).toBeNull()
    const names = s.gates.map(g => g.name)
    expect(names.slice(0, 4)).toEqual(['Clean data', 'Enough history', 'No look-ahead', 'In-sample fit'])
    expect(names).not.toContain('Unseen data')
    expect(s.reason).toContain(s.failedGate!)
  }, 60_000)

  it('too little history is a plain-language failure, not a crash', async () => {
    const bars = randomWalk(400, 5)
    const ctx: ValidationContext = {
      strategy: new CoinFlip(), grid: null, bars, universe: ['NOISE'], assetClass: 'stocks',
      calendar: 'weekdays', costBps: 4, nTrials: 1, srVariance: null, lastHoldoutEnd: null,
      today: bars[bars.length - 1].date, deadline: Date.now() + 30_000, dataIssues: [], quarantined: [], hashBars: dataHash,
    }
    const s = await advanceValidation(ctx, initialState('full', 1))
    expect(s.verdict).toBe('fail')
    expect(s.failedGate).toBe('Enough history')
  })

  it('no clean symbol left → fails at Clean data, naming what was left out', async () => {
    const ctx: ValidationContext = {
      strategy: new CoinFlip(), grid: null, bars: [], universe: ['NOISE'], assetClass: 'stocks',
      calendar: 'weekdays', costBps: 4, nTrials: 1, srVariance: null, lastHoldoutEnd: null, today: '2024-01-01',
      deadline: Date.now() + 5_000, dataIssues: [{ symbol: 'NOISE', date: '2024-01-01', kind: 'missing', detail: 'no price data returned' }],
      quarantined: ['NOISE'], hashBars: dataHash,
    }
    const s = await advanceValidation(ctx, initialState('full', 1))
    expect(s.failedGate).toBe('Clean data')
    expect(s.gates[0].actual).toContain('no price data returned')
  })
})
