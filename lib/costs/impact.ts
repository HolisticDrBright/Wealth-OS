/**
 * Size-dependent trading cost (paper review) — PURE.
 *
 * Large orders move the price against themselves. Across markets the impact
 * of an order of Q dollars follows a square-root law (Tóth et al., 2011):
 *
 *   impact ≈ Y · σ_d · √(Q / V)
 *
 * σ_d = daily volatility, V = average daily dollar volume, Y of order one
 * (IMPACT_Y). An order for 1% of a day's volume in a stock that moves 2% a
 * day costs about 0.2% — 20 bps — before fees. Charged on top of the flat
 * fee + half-spread in backtests, and used to shrink a new position so its
 * expected impact stays under IMPACT_MAX_BPS. It can only add cost or shrink
 * a trade.
 */

import type { PriceBar } from '@/lib/backtester'
import { IMPACT_Y, IMPACT_MAX_BPS, IMPACT_LOOKBACK_DAYS } from '@/lib/config/product-defaults'

/** Expected impact of an order, as a fraction of its price (0.002 = 20 bps). */
export function impactFraction(orderUsd: number, advUsd: number, dailyVol: number, y = IMPACT_Y): number {
  if (!(orderUsd > 0) || !(advUsd > 0) || !(dailyVol > 0)) return 0
  return y * dailyVol * Math.sqrt(orderUsd / advUsd)
}

/** The largest order whose expected impact stays at or below `maxBps`. */
export function maxNotionalForImpact(advUsd: number, dailyVol: number, maxBps = IMPACT_MAX_BPS, y = IMPACT_Y): number {
  if (!(advUsd > 0) || !(dailyVol > 0) || !(y > 0)) return Infinity
  const r = maxBps / 10_000 / (y * dailyVol)
  return advUsd * r * r
}

/**
 * Capacity: the order size at which impact alone eats a strategy's average
 * per-trade edge (`edgeBps`, after fees). Null when there's no edge to eat.
 */
export function capacityUsd(edgeBps: number, advUsd: number, dailyVol: number, y = IMPACT_Y): number | null {
  if (!(edgeBps > 0)) return null
  const cap = maxNotionalForImpact(advUsd, dailyVol, edgeBps, y)
  return Number.isFinite(cap) ? cap : null
}

/**
 * Average daily dollar volume and daily volatility from the last
 * IMPACT_LOOKBACK_DAYS bars (only bars with volume count). Null when the
 * series has no volume (e.g. forex quotes) — then impact isn't estimated.
 */
export function liquidityFrom(bars: PriceBar[], lookback = IMPACT_LOOKBACK_DAYS): { advUsd: number; dailyVol: number } | null {
  const recent = bars.filter(b => (b.volume ?? 0) > 0 && b.close > 0).slice(-(lookback + 1))
  if (recent.length < 6) return null
  const advUsd = recent.slice(1).reduce((s, b) => s + b.close * (b.volume as number), 0) / (recent.length - 1)
  const rets: number[] = []
  for (let i = 1; i < recent.length; i++) rets.push(Math.log(recent[i].close / recent[i - 1].close))
  const m = rets.reduce((s, r) => s + r, 0) / rets.length
  const dailyVol = Math.sqrt(rets.reduce((s, r) => s + (r - m) ** 2, 0) / Math.max(1, rets.length - 1))
  return advUsd > 0 && dailyVol > 0 ? { advUsd, dailyVol } : null
}

/**
 * Shrink a proposed notional so its expected impact stays at or below
 * IMPACT_MAX_BPS. Never returns more than `proposedUsd`; unknown liquidity
 * leaves it unchanged.
 */
export function capToImpact(proposedUsd: number, bars: PriceBar[]): { notionalUsd: number; capped: boolean; maxUsd: number | null } {
  const liq = liquidityFrom(bars)
  if (!liq) return { notionalUsd: proposedUsd, capped: false, maxUsd: null }
  const maxUsd = maxNotionalForImpact(liq.advUsd, liq.dailyVol)
  return proposedUsd > maxUsd
    ? { notionalUsd: Math.max(0, maxUsd), capped: true, maxUsd }
    : { notionalUsd: proposedUsd, capped: false, maxUsd }
}
