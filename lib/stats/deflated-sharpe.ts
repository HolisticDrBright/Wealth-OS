/**
 * Deflated Sharpe ratio (Bailey & López de Prado, 2014) — PURE.
 *
 * Try enough worthless strategies and the best one looks good by luck. The
 * deflated Sharpe ratio (DSR) is the probability that a strategy's true
 * Sharpe beats the LUCKIEST of N worthless trials, after allowing for its
 * skew and fat tails (lopsided payoffs — binary contracts, option-like
 * trades — make a plain t-test overstate the edge).
 *
 *   SR₀ = √V · [(1−γ)·Φ⁻¹(1 − 1/N) + γ·Φ⁻¹(1 − 1/(N·e))]      expected max of N
 *   DSR = Φ( (SR − SR₀)·√(T−1) / √(1 − γ₃·SR + (γ₄−1)/4 · SR²) )
 *
 * SR is per period (per day, or per trade), T the number of periods, γ₃ the
 * skewness and γ₄ the (non-excess) kurtosis of the returns, V the variance of
 * the Sharpe ratios across the N trials and γ ≈ 0.5772 the Euler–Mascheroni
 * constant. A gate of DSR ≥ 0.95 is a one-sided test at the 5% level.
 */

import { normalQuantile } from '@/lib/strategies/luck'

export const EULER_GAMMA = 0.5772156649015329

/** Standard normal CDF (Abramowitz–Stegun 7.1.26 erf, |error| < 1.5e-7). */
export function normalCdf(x: number): number {
  if (!Number.isFinite(x)) return x > 0 ? 1 : 0
  const z = Math.abs(x) / Math.SQRT2
  const t = 1 / (1 + 0.3275911 * z)
  const erf = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-z * z)
  return x >= 0 ? 0.5 * (1 + erf) : 0.5 * (1 - erf)
}

function mean(v: number[]): number { return v.reduce((s, x) => s + x, 0) / v.length }

/** Per-period Sharpe ratio: mean / sample standard deviation. Null with < 2 values or no spread. */
export function perPeriodSharpe(returns: number[]): number | null {
  if (returns.length < 2) return null
  const m = mean(returns)
  const sd = Math.sqrt(returns.reduce((s, x) => s + (x - m) ** 2, 0) / (returns.length - 1))
  return sd > 0 ? m / sd : null
}

/** Skewness (population moments, as scipy.stats.skew with bias=True). 0 when there is no spread. */
export function skewness(returns: number[]): number {
  const m = mean(returns)
  const m2 = returns.reduce((s, x) => s + (x - m) ** 2, 0) / returns.length
  const m3 = returns.reduce((s, x) => s + (x - m) ** 3, 0) / returns.length
  return m2 > 0 ? m3 / m2 ** 1.5 : 0
}

/** Kurtosis, NON-excess (a normal distribution gives 3). 3 when there is no spread. */
export function kurtosis(returns: number[]): number {
  const m = mean(returns)
  const m2 = returns.reduce((s, x) => s + (x - m) ** 2, 0) / returns.length
  const m4 = returns.reduce((s, x) => s + (x - m) ** 4, 0) / returns.length
  return m2 > 0 ? m4 / m2 ** 2 : 3
}

/** Sample variance (null with fewer than 2 values). */
export function variance(values: number[]): number | null {
  if (values.length < 2) return null
  const m = mean(values)
  return values.reduce((s, x) => s + (x - m) ** 2, 0) / (values.length - 1)
}

/**
 * The per-period Sharpe ratio the luckiest of `nTrials` worthless strategies
 * would be expected to show, when trial Sharpe ratios vary with `srVariance`.
 * 0 for a single trial (nothing was selected).
 */
export function expectedMaxSharpe(nTrials: number, srVariance: number): number {
  const n = Math.floor(nTrials)
  if (n <= 1 || !(srVariance > 0)) return 0
  return Math.sqrt(srVariance) * (
    (1 - EULER_GAMMA) * normalQuantile(1 - 1 / n)
    + EULER_GAMMA * normalQuantile(1 - 1 / (n * Math.E))
  )
}

export interface DeflatedSharpe {
  /** Probability the true Sharpe beats the luckiest of N worthless trials. */
  dsr: number
  /** Per-period Sharpe ratio of these returns. */
  sr: number
  /** The luck bar: expected max per-period Sharpe of N worthless trials. */
  sr0: number
  periods: number
  nTrials: number
  skew: number
  kurtosis: number
  /** The across-trial Sharpe variance actually used (see deflatedSharpe). */
  srVarianceUsed: number
}

/**
 * Deflated Sharpe ratio of `returns` (per-period, net of costs) after
 * `nTrials` ideas were tried. Null with fewer than 2 returns or no spread.
 *
 * `srVariance` is the variance of the per-period Sharpe ratios across the
 * trials. It is floored at 1/T — the sampling noise of a Sharpe estimate
 * from T periods — so a trial log with few or near-identical entries can
 * never make the bar LOWER than pure noise would. The floor only raises it.
 */
export function deflatedSharpe(args: { returns: number[]; nTrials: number; srVariance?: number | null }): DeflatedSharpe | null {
  const T = args.returns.length
  const sr = perPeriodSharpe(args.returns)
  if (sr == null || T < 2) return null
  const nTrials = Math.max(1, Math.floor(args.nTrials))
  const srVarianceUsed = Math.max(args.srVariance ?? 0, 1 / T)
  const sr0 = expectedMaxSharpe(nTrials, srVarianceUsed)
  const g3 = skewness(args.returns)
  const g4 = kurtosis(args.returns)
  const denom = 1 - g3 * sr + ((g4 - 1) / 4) * sr * sr
  // A non-positive denominator means the moments are degenerate for this SR —
  // no meaningful probability; treat as "cannot clear the bar".
  const dsr = denom > 0 ? normalCdf(((sr - sr0) * Math.sqrt(T - 1)) / Math.sqrt(denom)) : 0
  return { dsr, sr, sr0, periods: T, nTrials, skew: g3, kurtosis: g4, srVarianceUsed }
}
