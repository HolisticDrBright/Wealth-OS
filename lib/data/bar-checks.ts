/**
 * Price-bar checks (research gates / data validation) — PURE.
 *
 * A single bad print can manufacture a brilliant backtest. Before any
 * strategy or backtest sees a symbol's bars, they are checked; a symbol that
 * fails is QUARANTINED (left out, and named in the morning brief):
 *
 *   missing    no real data at all (never filled with invented bars)
 *   order      dates out of order or repeated
 *   price      a price at or below zero, or negative volume
 *   gap        more than DATA_MAX_MISSING_SESSIONS trading sessions missing
 *   jump       a close-to-close move beyond DATA_MAX_JUMP_SIGMA standard
 *              deviations (the move and its neighbours left out of the
 *              estimate, so a print that reverts next day can't hide).
 *              Moves matching a common split ratio are named as a likely
 *              unadjusted split.
 *   stale      the last bar is more than DATA_MAX_AGE_BARS sessions old
 *
 * Calendars: stocks, ETFs and forex trade weekdays; crypto trades every day.
 * Holidays are not modelled, so a holiday counts as one missing session —
 * which the one-session allowance absorbs.
 */

import type { PriceBar } from '@/lib/backtester'
import { DATA_MAX_JUMP_SIGMA, DATA_MAX_MISSING_SESSIONS, DATA_MAX_AGE_BARS } from '@/lib/config/product-defaults'

export type BarIssueKind = 'missing' | 'order' | 'price' | 'gap' | 'jump' | 'stale'
export type Calendar = 'weekdays' | 'daily'

export interface BarIssue {
  symbol: string
  date: string
  kind: BarIssueKind
  detail: string
}

export interface BarCheck {
  ok: boolean
  issues: BarIssue[]
  /** Symbols with at least one issue — left out. */
  quarantined: string[]
  /** Bars of the symbols that passed every check. */
  clean: PriceBar[]
}

export function calendarFor(assetClass: string | null | undefined): Calendar {
  const a = (assetClass ?? '').toLowerCase()
  return a === 'crypto' || a === 'cryptocurrency' ? 'daily' : 'weekdays'
}

function utcDay(d: string): Date { return new Date(`${d.slice(0, 10)}T00:00:00Z`) }
function isSession(d: Date, cal: Calendar): boolean {
  const w = d.getUTCDay()
  return cal === 'daily' || (w !== 0 && w !== 6)
}

/** Trading sessions strictly between two dates. */
export function missingSessions(prevDate: string, nextDate: string, cal: Calendar): number {
  let n = 0
  const end = utcDay(nextDate).getTime()
  for (let t = utcDay(prevDate).getTime() + 86_400_000; t < end; t += 86_400_000) {
    if (isSession(new Date(t), cal)) n++
  }
  return n
}

/**
 * Complete sessions after `lastDate`, up to and including the day before
 * `asOf` (today's bar is not final until the close).
 */
export function sessionsSince(lastDate: string, asOf: string, cal: Calendar): number {
  return missingSessions(lastDate, asOf, cal)
}

const SPLIT_RATIOS = [2, 3, 4, 5, 8, 10, 20, 1.5]

/** Names a move that looks like a split (2:1, 1:3 …), or null. */
export function splitLike(ratio: number): string | null {
  const r = ratio >= 1 ? ratio : 1 / ratio
  for (const s of SPLIT_RATIOS) {
    if (Math.abs(r / s - 1) < 0.03) return ratio < 1 ? `${s}:1 split` : `1:${s} reverse split`
  }
  return null
}

export interface BarCheckOptions {
  assetClass?: string | null
  /** YYYY-MM-DD; when given, a symbol whose last bar is too old is stale. */
  asOf?: string
  maxJumpSigma?: number
  maxMissingSessions?: number
  maxAgeBars?: number
}

/** Check one symbol's bars (any order). */
export function checkSymbolBars(symbol: string, bars: PriceBar[], o: BarCheckOptions = {}): BarIssue[] {
  const cal = calendarFor(o.assetClass)
  const maxSigma = o.maxJumpSigma ?? DATA_MAX_JUMP_SIGMA
  const maxMissing = o.maxMissingSessions ?? DATA_MAX_MISSING_SESSIONS
  const maxAge = o.maxAgeBars ?? DATA_MAX_AGE_BARS
  const issues: BarIssue[] = []

  for (let i = 1; i < bars.length; i++) {
    if (bars[i].date <= bars[i - 1].date) {
      issues.push({ symbol, date: bars[i].date, kind: 'order', detail: bars[i].date === bars[i - 1].date ? 'repeated date' : 'date out of order' })
      break
    }
  }
  const sorted = [...bars].sort((a, b) => a.date.localeCompare(b.date))

  for (const b of sorted) {
    if (!(b.open > 0 && b.high > 0 && b.low > 0 && b.close > 0)) {
      issues.push({ symbol, date: b.date, kind: 'price', detail: 'price at or below zero' }); break
    }
    if (b.volume != null && b.volume < 0) {
      issues.push({ symbol, date: b.date, kind: 'price', detail: 'negative volume' }); break
    }
  }

  for (let i = 1; i < sorted.length; i++) {
    const miss = missingSessions(sorted[i - 1].date, sorted[i].date, cal)
    if (miss > maxMissing) {
      issues.push({ symbol, date: sorted[i].date, kind: 'gap', detail: `${miss} trading sessions missing after ${sorted[i - 1].date}` })
      break
    }
  }

  // Jumps: |log return| beyond maxSigma × the standard deviation of the
  // OTHER returns, leaving out the move and its neighbours — a one-day bad
  // print makes two big moves (up, then back down) that would otherwise
  // inflate each other's yardstick and hide.
  const rets: number[] = []
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i - 1].close > 0 && sorted[i].close > 0) rets.push(Math.log(sorted[i].close / sorted[i - 1].close))
    else rets.push(0)
  }
  if (rets.length >= 20) {
    const n = rets.length
    const sum = rets.reduce((s, r) => s + r, 0)
    const sumSq = rets.reduce((s, r) => s + r * r, 0)
    for (let i = 0; i < n; i++) {
      let exSum = 0, exSq = 0, k = 0
      for (let j = Math.max(0, i - 1); j <= Math.min(n - 1, i + 1); j++) { exSum += rets[j]; exSq += rets[j] * rets[j]; k++ }
      const others = n - k
      const m = (sum - exSum) / others
      const v = (sumSq - exSq - others * m * m) / (others - 1)
      const sd = Math.sqrt(Math.max(v, 0))
      if (sd > 0 && Math.abs(rets[i] - m) > maxSigma * sd) {
        const ratio = sorted[i + 1].close / sorted[i].close
        const split = splitLike(ratio)
        issues.push({
          symbol, date: sorted[i + 1].date, kind: 'jump',
          detail: `${((ratio - 1) * 100).toFixed(1)}% move, ${(Math.abs(rets[i] - m) / sd).toFixed(0)}σ` +
            (split ? ` — looks like an unadjusted ${split}` : ' with no split to explain it'),
        })
        break
      }
    }
  }

  if (o.asOf && sorted.length) {
    const last = sorted[sorted.length - 1].date
    const age = sessionsSince(last, o.asOf, cal)
    if (age > maxAge) issues.push({ symbol, date: last, kind: 'stale', detail: `last bar ${last} is ${age} sessions old` })
  }

  return issues
}

/** Check every symbol; quarantine any with an issue and return the clean bars. */
export function checkBars(bars: PriceBar[], o: BarCheckOptions = {}): BarCheck {
  const bySym = new Map<string, PriceBar[]>()
  for (const b of bars) {
    if (!bySym.has(b.symbol)) bySym.set(b.symbol, [])
    bySym.get(b.symbol)!.push(b)
  }
  const issues: BarIssue[] = []
  const quarantined: string[] = []
  const clean: PriceBar[] = []
  for (const [sym, arr] of bySym) {
    const found = checkSymbolBars(sym, arr, o)
    if (found.length) { issues.push(...found); quarantined.push(sym) } else clean.push(...arr)
  }
  return { ok: issues.length === 0, issues, quarantined, clean }
}
