/**
 * Permutation tests (research gates) — PURE.
 *
 * Heavy optimization looks good even on noise. A permutation test asks: if
 * the price path had the same statistics but no patterns, how often would
 * the SAME search find something at least this good? Bars are rebuilt from
 * shuffled pieces (Masters' bar permutation):
 *
 *   gap       = ln(open_t / close_{t-1})        overnight move
 *   intrabar  = ln(high/open), ln(low/open), ln(close/open), and volume
 *
 * Gaps and intrabar shapes are shuffled SEPARATELY, so each keeps its own
 * distribution while every sequence pattern is destroyed. Dates stay put.
 * The same seed gives the same shuffle to every symbol of the same length,
 * so moves that happened together across markets stay together.
 *
 *   p = (beats + 1) / (permutations + 1)    — a permuted path "beats" the
 *                                             real one when its score is ≥
 */

import type { PriceBar } from '@/lib/backtester'

/** Small, fast, seedable PRNG (mulberry32) — the same seed always gives the same shuffle. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6D2B79F5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Fisher–Yates permutation of [0, n). */
export function permutationIndex(n: number, rand: () => number): number[] {
  const idx = Array.from({ length: n }, (_, i) => i)
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1))
    ;[idx[i], idx[j]] = [idx[j], idx[i]]
  }
  return idx
}

/**
 * Shuffled copy of `bars`. Bars dated before `fromDate` are kept as they
 * are (the first bar of each symbol always is — it anchors the path); from
 * `fromDate` on, each bar is rebuilt from a shuffled gap and a separately
 * shuffled intrabar shape.
 */
export function permuteBars(bars: PriceBar[], seed: number, fromDate?: string): PriceBar[] {
  const bySym = new Map<string, PriceBar[]>()
  for (const b of bars) {
    if (!bySym.has(b.symbol)) bySym.set(b.symbol, [])
    bySym.get(b.symbol)!.push(b)
  }
  const out: PriceBar[] = []
  for (const arr0 of bySym.values()) {
    const arr = [...arr0].sort((a, b) => a.date.localeCompare(b.date))
    let start = 1
    if (fromDate) while (start < arr.length && arr[start].date < fromDate) start++
    const n = arr.length - start
    if (n < 2) { out.push(...arr.map(b => ({ ...b }))); continue }

    const gaps: number[] = []
    const shapes: Array<{ h: number; l: number; c: number; v: number | undefined }> = []
    for (let i = start; i < arr.length; i++) {
      const b = arr[i], prevClose = arr[i - 1].close
      gaps.push(Math.log(b.open / prevClose))
      shapes.push({ h: Math.log(b.high / b.open), l: Math.log(b.low / b.open), c: Math.log(b.close / b.open), v: b.volume })
    }
    // One generator per symbol, seeded identically: equal-length symbols get
    // the same shuffles (cross-market co-movement survives).
    const rand = mulberry32(seed)
    const gi = permutationIndex(n, rand)
    const si = permutationIndex(n, rand)

    const rebuilt: PriceBar[] = arr.slice(0, start).map(b => ({ ...b }))
    let prevClose = arr[start - 1].close
    for (let k = 0; k < n; k++) {
      const s = shapes[si[k]]
      const open = prevClose * Math.exp(gaps[gi[k]])
      const close = open * Math.exp(s.c)
      const bar: PriceBar = {
        date: arr[start + k].date,
        symbol: arr[start + k].symbol,
        open,
        high: Math.max(open, close, open * Math.exp(s.h)),
        low: Math.min(open, close, open * Math.exp(s.l)),
        close,
      }
      if (s.v !== undefined) bar.volume = s.v
      rebuilt.push(bar)
      prevClose = close
    }
    out.push(...rebuilt)
  }
  return out
}

/** p-value of a permutation test: (beats + 1) / (permutations + 1). */
export function permutationP(beats: number, done: number): number {
  return (beats + 1) / (done + 1)
}

/**
 * The most permuted paths that may beat the real one and still pass at
 * `maxP` after `total` permutations. One more beat and the test has failed
 * — the run can stop early instead of finishing the remaining shuffles.
 */
export function maxBeatsAllowed(total: number, maxP: number): number {
  // Largest k with (k + 1) / (total + 1) < maxP.
  return Math.ceil(maxP * (total + 1)) - 2
}
