import { describe, it, expect } from 'vitest'
import { mulberry32, permutationIndex, permuteBars, permutationP, maxBeatsAllowed } from '@/lib/research/permutation'
import type { PriceBar } from '@/lib/backtester'

function series(symbol: string, n: number, seed: number, phi = 0): PriceBar[] {
  const rand = mulberry32(seed)
  const out: PriceBar[] = []
  let close = 100, prevRet = 0
  const d = new Date('2020-01-01T00:00:00Z')
  for (let i = 0; i < n; i++) {
    const ret = phi * prevRet + (rand() - 0.5) * 0.02
    prevRet = ret
    const open = close * Math.exp((rand() - 0.5) * 0.004)
    const c = open * Math.exp(ret)
    out.push({ symbol, date: d.toISOString().slice(0, 10), open, high: Math.max(open, c) * 1.003, low: Math.min(open, c) * 0.997, close: c, volume: 1000 + i })
    close = c
    d.setUTCDate(d.getUTCDate() + 1)
  }
  return out
}

const lag1 = (x: number[]) => {
  const m = x.reduce((s, v) => s + v, 0) / x.length
  let num = 0, den = 0
  for (let i = 0; i < x.length; i++) { den += (x[i] - m) ** 2; if (i) num += (x[i] - m) * (x[i - 1] - m) }
  return num / den
}
const closeRets = (b: PriceBar[]) => b.slice(1).map((x, i) => Math.log(x.close / b[i].close))

describe('seeded shuffles', () => {
  it('the same seed gives the same sequence; a permutation is a permutation', () => {
    const a = mulberry32(42), b = mulberry32(42)
    expect([a(), a(), a()]).toEqual([b(), b(), b()])
    const idx = permutationIndex(50, mulberry32(7))
    expect([...idx].sort((x, y) => x - y)).toEqual(Array.from({ length: 50 }, (_, i) => i))
  })
})

describe('bar permutation', () => {
  const bars = series('SPY', 300, 1, 0.6)

  it('is reproducible by seed and differs between seeds', () => {
    expect(permuteBars(bars, 5)).toEqual(permuteBars(bars, 5))
    expect(permuteBars(bars, 5).map(b => b.close)).not.toEqual(permuteBars(bars, 6).map(b => b.close))
  })

  it('keeps dates, the anchor bar and valid OHLC', () => {
    const p = permuteBars(bars, 3)
    expect(p.map(b => b.date)).toEqual(bars.map(b => b.date))
    expect(p[0]).toEqual(bars[0])
    for (const b of p) {
      expect(b.high).toBeGreaterThanOrEqual(Math.max(b.open, b.close) - 1e-9)
      expect(b.low).toBeLessThanOrEqual(Math.min(b.open, b.close) + 1e-9)
      expect(b.low).toBeGreaterThan(0)
    }
  })

  it('shuffles the pieces, so the overall move is the same but the pattern is gone', () => {
    const p = permuteBars(bars, 9)
    // Sum of log moves is permutation-invariant → same final close.
    expect(p[p.length - 1].close).toBeCloseTo(bars[bars.length - 1].close, 6)
    // Strong serial correlation in the original, near none after shuffling.
    expect(lag1(closeRets(bars))).toBeGreaterThan(0.3)
    expect(Math.abs(lag1(closeRets(p)))).toBeLessThan(0.2)
  })

  it('leaves bars before `fromDate` untouched (walk-forward permutation keeps the first training window)', () => {
    const from = bars[150].date
    const p = permuteBars(bars, 11, from)
    expect(p.slice(0, 150)).toEqual(bars.slice(0, 150))
    expect(p.slice(150).map(b => b.close)).not.toEqual(bars.slice(150).map(b => b.close))
  })

  it('shuffles equal-length symbols the same way (cross-market moves stay together)', () => {
    const a = series('AAA', 120, 2)
    const b = a.map(x => ({ ...x, symbol: 'BBB' }))
    const p = permuteBars([...a, ...b], 4)
    const pa = p.filter(x => x.symbol === 'AAA').map(x => x.close)
    const pb = p.filter(x => x.symbol === 'BBB').map(x => x.close)
    expect(pa).toEqual(pb)
  })
})

describe('permutation p-values and early stopping', () => {
  it('p = (beats + 1) / (permutations + 1)', () => {
    expect(permutationP(4, 1000)).toBeCloseTo(5 / 1001, 10)   // article: 4 of 1,000 beat it → pass at 1%
    expect(permutationP(37, 1000)).toBeCloseTo(38 / 1001, 10) // 37 of 1,000 → reject
  })

  it('knows the most beats that can still pass', () => {
    expect(maxBeatsAllowed(1000, 0.01)).toBe(9)
    expect(permutationP(9, 1000)).toBeLessThan(0.01)
    expect(permutationP(10, 1000)).toBeGreaterThanOrEqual(0.01)
    expect(maxBeatsAllowed(200, 0.05)).toBe(9)
    expect(maxBeatsAllowed(99, 0.05)).toBe(3)
    expect(permutationP(4, 99)).toBe(0.05)       // not below 0.05 → fails
  })
})
