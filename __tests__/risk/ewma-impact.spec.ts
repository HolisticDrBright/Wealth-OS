/**
 * Paper review, Phase E+F:
 *  - sizing volatility is the LARGER of realized and fast EWMA (λ 0.94)
 *    volatility, so a spike shrinks size at once and calm never grows it;
 *  - trading costs grow with order size (square-root impact law): charged in
 *    backtests, and a new order is shrunk so its expected impact stays under
 *    IMPACT_MAX_BPS. Both only add cost or shrink a trade.
 */

import { describe, it, expect } from 'vitest'
import { ewmaVolFromCloses, realizedVolFromCloses, resolveVol } from '@/lib/risk/risk-units'
import { impactFraction, maxNotionalForImpact, capacityUsd, liquidityFrom, capToImpact } from '@/lib/costs/impact'
import { runBacktest, type PriceBar } from '@/lib/backtester'
import { BaseStrategy, type StrategySignal } from '@/lib/strategies/base-strategy'
import { VOL_EWMA_LAMBDA, IMPACT_Y, IMPACT_MAX_BPS, IMPACT_LOOKBACK_DAYS } from '@/lib/config/product-defaults'
import type { BacktestJob } from '@/lib/types'

const closesFrom = (rets: number[]) => rets.reduce<number[]>((acc, r) => [...acc, acc[acc.length - 1] * (1 + r)], [100])
const alternating = (n: number, x: number) => Array.from({ length: n }, (_, i) => (i % 2 ? -x : x))

describe('product defaults', () => {
  it('are documented', () => {
    expect(VOL_EWMA_LAMBDA).toBe(0.94)
    expect(IMPACT_Y).toBe(1)
    expect(IMPACT_MAX_BPS).toBe(50)
    expect(IMPACT_LOOKBACK_DAYS).toBe(20)
  })
})

describe('fast (EWMA) volatility', () => {
  it('matches realized volatility on a steady series', () => {
    const closes = closesFrom(alternating(80, 0.01))
    const ewma = ewmaVolFromCloses(closes, 'stocks')!
    expect(ewma).toBeCloseTo(0.01 * Math.sqrt(252), 2)
  })

  it('reacts to a recent spike much faster than plain realized volatility', () => {
    const closes = closesFrom([...alternating(80, 0.005), ...alternating(8, 0.04)])
    const realized = realizedVolFromCloses(closes, 'stocks').vol!
    const ewma = ewmaVolFromCloses(closes, 'stocks')!
    expect(ewma).toBeGreaterThan(realized * 1.3)
  })

  it('sizing uses the larger of the two: a spike shrinks size, a calm spell never grows it', () => {
    const spiky = closesFrom([...alternating(80, 0.005), ...alternating(8, 0.04)])
    expect(resolveVol('stocks', spiky).vol).toBeCloseTo(ewmaVolFromCloses(spiky, 'stocks')!, 10)
    const calming = closesFrom([...alternating(80, 0.03), ...alternating(10, 0.002)])
    expect(resolveVol('stocks', calming).vol).toBeCloseTo(realizedVolFromCloses(calming, 'stocks').vol!, 10)
  })
})

describe('square-root impact', () => {
  it('reproduces the paper: 1% of a day\'s volume in a 2%-a-day market costs about 20 bps', () => {
    expect(impactFraction(1_000_000, 100_000_000, 0.02) * 10_000).toBeCloseTo(20, 6)
  })

  it('quadruple the order, double the cost', () => {
    const a = impactFraction(1e6, 1e8, 0.02), b = impactFraction(4e6, 1e8, 0.02)
    expect(b / a).toBeCloseTo(2, 10)
  })

  it('the largest order under a cost limit, and capacity where impact eats the edge', () => {
    const max = maxNotionalForImpact(1e8, 0.02, 50)
    expect(impactFraction(max, 1e8, 0.02) * 10_000).toBeCloseTo(50, 6)
    expect(capacityUsd(20, 1e8, 0.02)).toBeCloseTo(1e6, 0)
    expect(capacityUsd(0, 1e8, 0.02)).toBeNull()
    expect(capacityUsd(-5, 1e8, 0.02)).toBeNull()
  })

  it('reads liquidity from bars with volume; none without volume', () => {
    const bars: PriceBar[] = Array.from({ length: 30 }, (_, i) => ({
      symbol: 'X', date: `2026-01-${String(i + 1).padStart(2, '0')}`, open: 10, high: 10.2, low: 9.8,
      close: 10 * (1 + (i % 2 ? 0.01 : -0.01)), volume: 100_000,
    }))
    const liq = liquidityFrom(bars)!
    expect(liq.advUsd).toBeGreaterThan(900_000)
    expect(liq.advUsd).toBeLessThan(1_100_000)
    expect(liq.dailyVol).toBeGreaterThan(0.015)
    expect(liquidityFrom(bars.map(b => ({ ...b, volume: 0 })))).toBeNull()
  })

  it('shrinks an order in a thin market and leaves a liquid one alone — never grows it', () => {
    const thin: PriceBar[] = Array.from({ length: 30 }, (_, i) => ({
      symbol: 'THIN', date: `2026-01-${String(i + 1).padStart(2, '0')}`, open: 5, high: 5.3, low: 4.7,
      close: 5 * (1 + (i % 2 ? 0.03 : -0.03)), volume: 2_000,   // ~$10k a day, 3%+ daily moves
    }))
    const r = capToImpact(5_000, thin)
    expect(r.capped).toBe(true)
    expect(r.notionalUsd).toBeLessThan(5_000)
    expect(impactFraction(r.notionalUsd, liquidityFrom(thin)!.advUsd, liquidityFrom(thin)!.dailyVol) * 10_000).toBeCloseTo(IMPACT_MAX_BPS, 4)
    const liquid = thin.map(b => ({ ...b, volume: 1e9 }))
    expect(capToImpact(5_000, liquid)).toMatchObject({ notionalUsd: 5_000, capped: false })
    expect(capToImpact(5_000, [])).toMatchObject({ notionalUsd: 5_000, capped: false, maxUsd: null })
  })
})

class AlwaysIn extends BaseStrategy {
  readonly id = 'always_in_test'
  readonly displayName = 'Always in'
  readonly edgeClassification = 'systematic' as const
  readonly defaultBroker = 'paper'
  readonly defaultAssetClass = 'stocks'
  minBars = 25
  async generateSignal(symbol: string, bars: PriceBar[]): Promise<StrategySignal | null> {
    // Flip in and out every few bars so there are many fills.
    return { strategyId: this.id, symbol, side: bars.length % 6 < 3 ? 'buy' : 'sell', strength: 1, expectedReturn: 0, assetClass: 'stocks' }
  }
}

describe('backtests charge impact (opt-in), from bars before the fill', () => {
  const bars: PriceBar[] = []
  const d = new Date('2025-01-01T00:00:00Z')
  for (let i = 0; i < 200; i++) {
    const px = 50 * (1 + 0.02 * Math.sin(i / 3))
    bars.push({ symbol: 'THIN', date: d.toISOString().slice(0, 10), open: px, high: px * 1.01, low: px * 0.99, close: px, volume: 20_000 })
    d.setUTCDate(d.getUTCDate() + 1)
  }
  const job = {
    id: 'j', user_id: 'u', name: 'impact', symbols: ['THIN'], asset_class: 'stocks', start_date: bars[0].date, end_date: bars[199].date,
    initial_capital_usd: 100_000, rebalance_frequency: 'daily', benchmark_symbol: 'THIN', status: 'running', metadata: {}, created_at: '',
  } as BacktestJob

  it('a $100k account trading a $1M-a-day market pays visibly more with impact on', async () => {
    const off = await runBacktest({ job, bars, strategy: new AlwaysIn() })
    const on = await runBacktest({ job, bars, strategy: new AlwaysIn(), impactCoefficient: IMPACT_Y })
    expect(on.result.total_trades).toBeGreaterThan(10)
    expect(on.result.final_portfolio_value_usd!).toBeLessThan(off.result.final_portfolio_value_usd!)
  })

  it('symbols without volume pay no impact (nothing to estimate from)', async () => {
    const noVol = bars.map(b => ({ ...b, volume: undefined }))
    const off = await runBacktest({ job, bars: noVol, strategy: new AlwaysIn() })
    const on = await runBacktest({ job, bars: noVol, strategy: new AlwaysIn(), impactCoefficient: IMPACT_Y })
    expect(on.result.final_portfolio_value_usd).toBe(off.result.final_portfolio_value_usd)
  })
})
