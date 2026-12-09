import { describe, it, expect } from 'vitest'
import {
  trialFingerprint, trialStatsFrom, luckFamilySize, dataHash, equityReturns, canonicalJson, pathHash,
} from '@/lib/research/trials'
import { evaluatePaperToLive } from '@/lib/strategies/promotion-gates'

describe('trial fingerprint — one idea, one row', () => {
  const base = { source: 'validation' as const, strategyId: 'momentum', params: { lookback: [10, 20], hold: 5 }, universe: ['spy', 'QQQ'] }

  it('ignores key order, symbol order and case', () => {
    const a = trialFingerprint(base)
    const b = trialFingerprint({ ...base, params: { hold: 5, lookback: [10, 20] }, universe: ['qqq', 'SPY', 'SPY'] })
    expect(a).toBe(b)
  })

  it('changes with the strategy, its parameters, its symbols or how it was tried', () => {
    const a = trialFingerprint(base)
    expect(trialFingerprint({ ...base, strategyId: 'breakout' })).not.toBe(a)
    expect(trialFingerprint({ ...base, params: { lookback: [10, 40], hold: 5 } })).not.toBe(a)
    expect(trialFingerprint({ ...base, universe: ['SPY'] })).not.toBe(a)
    expect(trialFingerprint({ ...base, source: 'backtest' })).not.toBe(a)
  })

  it('a research proposal and a validation of the same grid are the same idea', () => {
    expect(trialFingerprint({ ...base, source: 'research_proposal' })).toBe(trialFingerprint(base))
  })

  it('treats the same manual strategy on different date windows as distinct experiments', () => {
    const one = { ...base, source: 'backtest' as const, params: { startDate: '2024-01-01', endDate: '2024-12-31' } }
    expect(trialFingerprint(one)).not.toBe(trialFingerprint({ ...one, params: { ...one.params, startDate: '2024-03-01' } }))
  })

  it('canonical JSON drops undefined keys and sorts nested keys', () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: undefined } })).toBe('{"a":{"d":2},"b":1}')
  })
})

describe('trial counting', () => {
  it('counts every parameter setting swept, and the across-idea Sharpe variance', () => {
    const s = trialStatsFrom([
      { combos: 24, sharpe_per_period: 0.05 },
      { combos: 1, sharpe_per_period: '0.01' },
      { combos: null, sharpe_per_period: null },
    ])
    expect(s.trials).toBe(26)
    expect(s.rows).toBe(3)
    expect(s.srVariance).toBeCloseTo(0.0008, 10)
  })

  it('no rows means no trials and no variance', () => {
    expect(trialStatsFrom([])).toEqual({ trials: 0, srVariance: null, rows: 0 })
  })

  it('the luck family is the strategies with a record plus every logged idea (never below 1)', () => {
    expect(luckFamilySize(0, 0)).toBe(1)
    expect(luckFamilySize(12, 0)).toBe(12)
    expect(luckFamilySize(12, 300)).toBe(312)
  })
})

describe('reproducibility stamps', () => {
  const bars = [
    { symbol: 'SPY', date: '2024-01-02', open: 1, high: 2, low: 0.5, close: 1.5, volume: 10 },
    { symbol: 'QQQ', date: '2024-01-02', open: 3, high: 4, low: 2.5, close: 3.5 },
  ]
  it('the data hash ignores row order but changes when any price changes', () => {
    expect(dataHash(bars)).toBe(dataHash([...bars].reverse()))
    expect(dataHash([{ ...bars[0], close: 1.51 }, bars[1]])).not.toBe(dataHash(bars))
  })

  it('the path hash ignores a per-symbol rescaling (dividend back-adjustment) but not a real price change', () => {
    const scaled = bars.map(b => b.symbol === 'SPY'
      ? { ...b, open: b.open * 0.98, high: b.high * 0.98, low: b.low * 0.98, close: b.close * 0.98 } : b)
    expect(pathHash(scaled)).toBe(pathHash(bars))
    expect(pathHash([{ ...bars[0], high: 2.5 }, bars[1]])).not.toBe(pathHash(bars))
  })

  it('daily returns come from the equity curve', () => {
    expect(equityReturns([{ value: 100 }, { value: 110 }, { value: 99 }])).toEqual([0.1, -0.1].map(x => expect.closeTo(x, 10)) as never)
    expect(equityReturns([])).toEqual([])
    expect(equityReturns(null)).toEqual([])
  })
})

describe('paper → live: selection bias (deflated Sharpe) gate', () => {
  const noShadow = { shadowAvgReturnPct: null, closedShadowTrades: 0 }
  // 40 trades with a strong, steady edge (net of the stocks fee drag).
  const strong = Array.from({ length: 40 }, (_, i) => 0.02 + (i % 2 === 0 ? 0.004 : -0.004))
  // Per-trade Sharpe ≈ 0.3 after fees: convincing alone, not after 500 ideas.
  const modest = Array.from({ length: 40 }, (_, i) => 0.007 + (i % 2 === 0 ? 0.02 : -0.02))
  const stats = (r: number[], m: number) => ({
    closedTrades: r.length, avgReturnPct: r.reduce((s, v) => s + v, 0) / r.length,
    maxDrawdownPct: 0.05, assetClass: 'stocks', tradeReturnsPct: r, strategiesTested: m,
  })
  const gate = (r: number[], m: number) =>
    evaluatePaperToLive('x', stats(r, m), 0.1, noShadow).criteria.find(c => c.name === 'Selection bias')!

  it('a strong, steady edge clears the bar even after many ideas', () => {
    const c = gate(strong, 300)
    expect(c.evaluable).toBe(true)
    expect(c.pass).toBe(true)
    expect(c.required).toContain('300 ideas tried')
  })

  it('a modest edge that passes alone fails once every idea tried is counted', () => {
    const alone = gate(modest, 1)
    const many = gate(modest, 500)
    expect(alone.pass).toBe(true)
    expect(many.pass).toBe(false)
  })

  it('is not judged before the minimum closed trades', () => {
    const c = gate(strong.slice(0, 10), 5)
    expect(c.evaluable).toBe(false)
    expect(c.actual).toContain('30 closed trades')
  })

  it('cannot indicate readiness without a complete trial count', () => {
    const result = evaluatePaperToLive('x', { ...stats(strong, 300), strategiesTested: null }, 0.1, noShadow)
    expect(result.ready).toBe(false)
    for (const name of ['Edge beyond luck', 'Selection bias']) {
      expect(result.criteria.find(c => c.name === name)).toMatchObject({ pass: false, evaluable: false })
    }
  })

  it('is only added when per-trade returns are given (retirement snapshots are unchanged)', () => {
    const r = evaluatePaperToLive('x', { closedTrades: 40, avgReturnPct: 0.01, maxDrawdownPct: 0.05, assetClass: 'stocks' }, 0.1, noShadow)
    expect(r.criteria.find(c => c.name === 'Selection bias')).toBeUndefined()
  })
})
