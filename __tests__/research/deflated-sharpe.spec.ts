import { describe, it, expect } from 'vitest'
import {
  normalCdf, expectedMaxSharpe, deflatedSharpe, perPeriodSharpe, skewness, kurtosis, variance,
} from '@/lib/stats/deflated-sharpe'

// A deterministic return series; reference values computed independently
// with Python's statistics.NormalDist from the paper's formula (Listing 5).
const series = Array.from({ length: 250 }, (_, i) => 0.01 * Math.sin(i * 1.7) + 0.002 + 0.004 * Math.cos(i * 0.31))

describe('normal CDF', () => {
  it('matches known values', () => {
    expect(normalCdf(0)).toBeCloseTo(0.5, 7)
    expect(normalCdf(1.96)).toBeCloseTo(0.975, 4)
    expect(normalCdf(-1)).toBeCloseTo(0.158655, 5)
    expect(normalCdf(Infinity)).toBe(1)
    expect(normalCdf(-Infinity)).toBe(0)
  })
})

describe('expected best Sharpe of N worthless ideas', () => {
  it('a single idea has nothing to deflate', () => {
    expect(expectedMaxSharpe(1, 1)).toBe(0)
  })

  it('reproduces the paper: 1,000 worthless ideas give a best t of about 3.25', () => {
    expect(expectedMaxSharpe(1000, 1)).toBeCloseTo(3.2551, 3)
  })

  it('rises with the number of ideas tried', () => {
    expect(expectedMaxSharpe(10, 1)).toBeLessThan(expectedMaxSharpe(100, 1))
    expect(expectedMaxSharpe(100, 1)).toBeLessThan(expectedMaxSharpe(10000, 1))
  })
})

describe('deflated Sharpe ratio', () => {
  it('matches the reference implementation', () => {
    expect(perPeriodSharpe(series)).toBeCloseTo(0.275406, 5)
    expect(skewness(series)).toBeCloseTo(-0.012104, 5)
    expect(kurtosis(series)).toBeCloseTo(1.863534, 5)

    const one = deflatedSharpe({ returns: series, nTrials: 1 })!
    expect(one.sr0).toBe(0)
    expect(one.dsr).toBeCloseTo(0.999992, 5)

    const hundred = deflatedSharpe({ returns: series, nTrials: 100, srVariance: 0.01 })!
    expect(hundred.sr0).toBeCloseTo(0.25306, 5)
    expect(hundred.dsr).toBeCloseTo(0.636528, 4)
  })

  it('floors the across-trial Sharpe variance at 1/T, so the bar never drops below pure noise', () => {
    const floored = deflatedSharpe({ returns: series, nTrials: 100, srVariance: 0.0001 })!
    expect(floored.srVarianceUsed).toBeCloseTo(1 / 250, 10)
    expect(floored.sr0).toBeCloseTo(0.160049, 5)
    expect(floored.dsr).toBeCloseTo(0.964277, 4)
    const none = deflatedSharpe({ returns: series, nTrials: 100 })!
    expect(none.dsr).toBeCloseTo(floored.dsr, 10)
  })

  it('more ideas tried means a lower probability the edge is real', () => {
    const a = deflatedSharpe({ returns: series, nTrials: 5 })!.dsr
    const b = deflatedSharpe({ returns: series, nTrials: 500 })!.dsr
    const c = deflatedSharpe({ returns: series, nTrials: 50000 })!.dsr
    expect(a).toBeGreaterThan(b)
    expect(b).toBeGreaterThan(c)
  })

  it('lopsided losses (negative skew, fat tails) lower the score at the same mean and spread', () => {
    // Same mean and standard deviation; one has rare large losses.
    const symmetric = Array.from({ length: 200 }, (_, i) => (i % 2 === 0 ? 0.012 : -0.008))
    const m = symmetric.reduce((s, x) => s + x, 0) / symmetric.length
    const sd = Math.sqrt(variance(symmetric)!)
    // 190 small gains, 10 big losses, rescaled to the same mean/sd.
    const raw = Array.from({ length: 200 }, (_, i) => (i % 20 === 0 ? -1 : 0.06))
    const rm = raw.reduce((s, x) => s + x, 0) / raw.length
    const rsd = Math.sqrt(variance(raw)!)
    const skewed = raw.map(x => m + ((x - rm) / rsd) * sd)
    expect(skewness(skewed)).toBeLessThan(-1)
    const dSym = deflatedSharpe({ returns: symmetric, nTrials: 20 })!.dsr
    const dSkew = deflatedSharpe({ returns: skewed, nTrials: 20 })!.dsr
    expect(dSkew).toBeLessThan(dSym)
  })

  it('cannot score fewer than two returns or a flat series', () => {
    expect(deflatedSharpe({ returns: [0.01], nTrials: 1 })).toBeNull()
    expect(deflatedSharpe({ returns: [0.01, 0.01, 0.01], nTrials: 1 })).toBeNull()
  })
})
