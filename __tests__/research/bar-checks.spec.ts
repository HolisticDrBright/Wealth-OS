import { describe, it, expect } from 'vitest'
import { checkBars, checkSymbolBars, missingSessions, sessionsSince, splitLike, calendarFor } from '@/lib/data/bar-checks'
import type { PriceBar } from '@/lib/backtester'

/** Weekday bars from a start date, gently wiggling. */
function weekdays(symbol: string, start: string, n: number): PriceBar[] {
  const out: PriceBar[] = []
  const d = new Date(`${start}T00:00:00Z`)
  let px = 100
  while (out.length < n) {
    const w = d.getUTCDay()
    if (w !== 0 && w !== 6) {
      px *= 1 + 0.01 * Math.sin(out.length * 1.3)
      out.push({ symbol, date: d.toISOString().slice(0, 10), open: px, high: px * 1.01, low: px * 0.99, close: px, volume: 1000 })
    }
    d.setUTCDate(d.getUTCDate() + 1)
  }
  return out
}

describe('calendars', () => {
  it('a weekend is not a missing session for stocks, but is for crypto', () => {
    // Fri 2024-01-05 → Mon 2024-01-08
    expect(missingSessions('2024-01-05', '2024-01-08', 'weekdays')).toBe(0)
    expect(missingSessions('2024-01-05', '2024-01-08', 'daily')).toBe(2)
    expect(calendarFor('crypto')).toBe('daily')
    expect(calendarFor('stocks')).toBe('weekdays')
  })

  it('a holiday is one missing session; a Monday morning sees Friday as fresh', () => {
    // Wed 2024-12-24 → Thu 12-26 (Christmas)
    expect(missingSessions('2024-12-24', '2024-12-26', 'weekdays')).toBe(1)
    expect(sessionsSince('2024-01-05', '2024-01-08', 'weekdays')).toBe(0)
    expect(sessionsSince('2024-01-03', '2024-01-08', 'weekdays')).toBe(2)
  })
})

describe('symbol checks', () => {
  const good = weekdays('SPY', '2024-01-01', 120)

  it('clean bars pass', () => {
    expect(checkSymbolBars('SPY', good, { assetClass: 'stocks' })).toEqual([])
  })

  it('flags a gap longer than a trading session', () => {
    const gapped = [...good.slice(0, 50), ...good.slice(53)]
    const issues = checkSymbolBars('SPY', gapped, { assetClass: 'stocks' })
    expect(issues[0].kind).toBe('gap')
    expect(issues[0].detail).toContain('3 trading sessions missing')
  })

  it('flags an unexplained jump, and names a likely unadjusted split', () => {
    const jumped = good.map((b, i) => (i >= 80 ? { ...b, open: b.open * 0.5, high: b.high * 0.5, low: b.low * 0.5, close: b.close * 0.5 } : b))
    const issues = checkSymbolBars('SPY', jumped, { assetClass: 'stocks' })
    expect(issues[0].kind).toBe('jump')
    expect(issues[0].detail).toContain('2:1 split')
    const spike = good.map((b, i) => (i === 80 ? { ...b, close: b.close * 1.37 } : b))
    const s = checkSymbolBars('SPY', spike, { assetClass: 'stocks' })
    expect(s.some(i => i.kind === 'jump' && i.detail.includes('no split to explain it'))).toBe(true)
  })

  it('a one-day bad print that reverts the next day cannot hide behind its own reversal', () => {
    const blip = good.map((b, i) => (i === 70 ? { ...b, close: b.close * 1.5 } : b))
    const issues = checkSymbolBars('SPY', blip, { assetClass: 'stocks' })
    expect(issues.some(i => i.kind === 'jump')).toBe(true)
  })

  it('flags non-positive prices, negative volume and out-of-order dates', () => {
    expect(checkSymbolBars('SPY', good.map((b, i) => (i === 5 ? { ...b, low: 0 } : b)))[0].kind).toBe('price')
    expect(checkSymbolBars('SPY', good.map((b, i) => (i === 5 ? { ...b, volume: -1 } : b)))[0].detail).toBe('negative volume')
    const swapped = [...good]; [swapped[10], swapped[11]] = [swapped[11], swapped[10]]
    expect(checkSymbolBars('SPY', swapped).some(i => i.kind === 'order')).toBe(true)
  })

  it('flags stale data: last bar more than two sessions old', () => {
    const last = good[good.length - 1].date
    const fresh = checkSymbolBars('SPY', good, { assetClass: 'stocks', asOf: last })
    expect(fresh).toEqual([])
    const old = checkSymbolBars('SPY', good, { assetClass: 'stocks', asOf: '2024-08-01' })
    expect(old.some(i => i.kind === 'stale')).toBe(true)
  })

  it('split ratios', () => {
    expect(splitLike(0.5)).toBe('2:1 split')
    expect(splitLike(3)).toBe('1:3 reverse split')
    expect(splitLike(1.37)).toBeNull()
  })
})

describe('quarantine', () => {
  it('only the bad symbol is left out', () => {
    const a = weekdays('SPY', '2024-01-01', 100)
    const b = weekdays('QQQ', '2024-01-01', 100).map((x, i) => (i === 40 ? { ...x, close: -1 } : x))
    const r = checkBars([...a, ...b], { assetClass: 'stocks' })
    expect(r.ok).toBe(false)
    expect(r.quarantined).toEqual(['QQQ'])
    expect(new Set(r.clean.map(x => x.symbol))).toEqual(new Set(['SPY']))
  })
})
