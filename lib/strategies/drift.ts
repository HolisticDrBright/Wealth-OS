/**
 * "Paper must match walk-forward" — PURE.
 *
 * A strategy that stops behaving like its tests is switched off first and
 * investigated second. The expectation is the per-trade returns of the
 * strategy's walk-forward test windows (strategy_expectations). Paper
 * trading has DRIFTED when, with at least DRIFT_MIN_TRADES closed trades:
 *
 *   paper per-trade Sharpe  <  DRIFT_MIN_SHARPE_RATIO × expected
 *   paper drawdown          >  DRIFT_MAX_DRAWDOWN_MULTIPLE × expected
 *
 * Drawdowns are measured the same way on both sides: peak-to-trough of the
 * running sum of per-trade returns, in units of one trade's notional (what
 * computeDrawdown does for paper trades of similar size).
 *
 * Only ever used to switch paper trading OFF.
 */

import { DRIFT_MIN_TRADES, DRIFT_MIN_SHARPE_RATIO, DRIFT_MAX_DRAWDOWN_MULTIPLE } from '@/lib/config/product-defaults'
import { perPeriodSharpe } from '@/lib/stats/deflated-sharpe'

/** Peak-to-trough of the running sum of per-trade returns. */
export function sumDrawdown(returns: number[]): number {
  let equity = 0, peak = 0, dd = 0
  for (const r of returns) {
    equity += r
    if (equity > peak) peak = equity
    dd = Math.max(dd, peak - equity)
  }
  return dd
}

export interface ExpectedProfile {
  perTradeSharpe: number | null
  maxDrawdown: number
  trades: number
}

export function expectedProfile(tradeReturns: number[]): ExpectedProfile {
  return { perTradeSharpe: perPeriodSharpe(tradeReturns), maxDrawdown: sumDrawdown(tradeReturns), trades: tradeReturns.length }
}

export interface Expectation {
  tradeReturns: number[]
  /** 'validation' (walk-forward test windows) or 'tier1_backtest'. */
  source: string
}

export interface DriftVerdict {
  judged: boolean
  drifted: boolean
  reason: string
}

const what = (source: string) => (source === 'validation' ? 'its walk-forward test' : 'its backtest')

export function driftVerdict(i: {
  /** Paper per-trade returns, net of the round-trip fee. */
  paperNetReturns: number[]
  /** Paper drawdown on the computeDrawdown basis (null when not measurable). */
  paperDrawdown: number | null
  expected: Expectation | null | undefined
}): DriftVerdict {
  if (!i.expected) return { judged: false, drifted: false, reason: 'no walk-forward on file to compare with' }
  const exp = expectedProfile(i.expected.tradeReturns)
  if (exp.trades < DRIFT_MIN_TRADES) {
    return { judged: false, drifted: false, reason: `${what(i.expected.source)} had only ${exp.trades} trades — too few to compare with` }
  }
  if (exp.perTradeSharpe == null || exp.perTradeSharpe <= 0) {
    return { judged: false, drifted: false, reason: `${what(i.expected.source)} showed no edge to compare with` }
  }
  if (i.paperNetReturns.length < DRIFT_MIN_TRADES) {
    return { judged: false, drifted: false, reason: `${i.paperNetReturns.length} of ${DRIFT_MIN_TRADES} paper trades needed before comparing` }
  }

  const paperSharpe = perPeriodSharpe(i.paperNetReturns) ?? 0
  if (paperSharpe < DRIFT_MIN_SHARPE_RATIO * exp.perTradeSharpe) {
    return {
      judged: true, drifted: true,
      reason: `paper trading stopped matching ${what(i.expected.source)}: Sharpe ${paperSharpe.toFixed(2)} per trade after costs ` +
        `over ${i.paperNetReturns.length} trades, below ${Math.round(DRIFT_MIN_SHARPE_RATIO * 100)}% of the ${exp.perTradeSharpe.toFixed(2)} it showed`,
    }
  }
  if (i.paperDrawdown != null && exp.maxDrawdown > 0 && i.paperDrawdown > DRIFT_MAX_DRAWDOWN_MULTIPLE * exp.maxDrawdown) {
    return {
      judged: true, drifted: true,
      reason: `paper drawdown of ${(i.paperDrawdown * 100).toFixed(1)}% is more than ${DRIFT_MAX_DRAWDOWN_MULTIPLE}× the ` +
        `${(exp.maxDrawdown * 100).toFixed(1)}% ${what(i.expected.source)} predicted`,
    }
  }
  return { judged: true, drifted: false, reason: `paper trading matches ${what(i.expected.source)} (Sharpe ${paperSharpe.toFixed(2)} vs ${exp.perTradeSharpe.toFixed(2)})` }
}
