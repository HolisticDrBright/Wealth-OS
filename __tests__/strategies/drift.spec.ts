/**
 * "Paper must match walk-forward": a paper strategy whose per-trade Sharpe
 * falls under half of its walk-forward test's, or whose drawdown is over
 * twice the test's, is switched off by the weekly retirement review.
 */

import { describe, it, expect } from 'vitest'
import { driftVerdict, sumDrawdown, expectedProfile } from '@/lib/strategies/drift'
import { retirementVerdict, type RetirementInput } from '@/lib/strategies/retirement'
import { roundTripCostBps } from '@/lib/costs/transaction-costs'
import { DRIFT_MIN_TRADES, DRIFT_MIN_SHARPE_RATIO, DRIFT_MAX_DRAWDOWN_MULTIPLE } from '@/lib/config/product-defaults'
import type { ClosedTradeRow } from '@/lib/strategies/track-record'

const alt = (n: number, mean: number, swing: number) => Array.from({ length: n }, (_, i) => mean + (i % 2 === 0 ? swing : -swing))
const tested = { tradeReturns: alt(60, 0.01, 0.02), source: 'validation' }   // per-trade Sharpe ≈ 0.49

describe('defaults', () => {
  it('are the documented product defaults', () => {
    expect(DRIFT_MIN_TRADES).toBe(30)
    expect(DRIFT_MIN_SHARPE_RATIO).toBe(0.5)
    expect(DRIFT_MAX_DRAWDOWN_MULTIPLE).toBe(2)
  })
})

describe('drawdown on the running sum of per-trade returns', () => {
  it('measures peak to trough', () => {
    expect(sumDrawdown([0.1, -0.05, -0.05, 0.2, -0.15])).toBeCloseTo(0.15, 10)
    expect(sumDrawdown([0.01, 0.02])).toBe(0)
    expect(expectedProfile(tested.tradeReturns).trades).toBe(60)
  })
})

describe('drift verdict', () => {
  it('matching paper trading is left alone', () => {
    // The test's own drawdown is 1% (it alternates +3% / −1%).
    expect(expectedProfile(tested.tradeReturns).maxDrawdown).toBeCloseTo(0.01, 10)
    const v = driftVerdict({ paperNetReturns: alt(40, 0.009, 0.02), paperDrawdown: 0.015, expected: tested })
    expect(v).toMatchObject({ judged: true, drifted: false })
  })

  it('paper Sharpe under half of the test → drifted', () => {
    const v = driftVerdict({ paperNetReturns: alt(40, 0.002, 0.02), paperDrawdown: 0.015, expected: tested })
    expect(v.drifted).toBe(true)
    expect(v.reason).toContain('walk-forward test')
    expect(v.reason).toContain('below 50%')
  })

  it('a drawdown over twice the test → drifted', () => {
    const exp = expectedProfile(tested.tradeReturns).maxDrawdown
    const v = driftVerdict({ paperNetReturns: alt(40, 0.01, 0.02), paperDrawdown: exp * 2 + 0.001, expected: tested })
    expect(v.drifted).toBe(true)
    expect(v.reason).toContain('2×')
  })

  it('is not judged without enough evidence on either side, or when the test showed no edge', () => {
    expect(driftVerdict({ paperNetReturns: alt(10, -0.05, 0.02), paperDrawdown: 0.5, expected: tested }).judged).toBe(false)
    expect(driftVerdict({ paperNetReturns: alt(40, -0.05, 0.02), paperDrawdown: 0.5, expected: { tradeReturns: alt(10, 0.01, 0.02), source: 'validation' } }).judged).toBe(false)
    expect(driftVerdict({ paperNetReturns: alt(40, -0.05, 0.02), paperDrawdown: 0.5, expected: { tradeReturns: alt(60, -0.01, 0.02), source: 'validation' } }).judged).toBe(false)
    expect(driftVerdict({ paperNetReturns: alt(40, -0.05, 0.02), paperDrawdown: 0.5, expected: null }).judged).toBe(false)
  })
})

const NOW = new Date('2026-11-23T05:00:00Z')
function trades(returns: number[]): ClosedTradeRow[] {
  return returns.map((r, i) => ({
    strategy_key: 'carry_trade', realized_pnl_pct: r, realized_pnl_usd: r * 1_000, notional_usd: 1_000,
    opened_at: new Date(Date.UTC(2026, 6, 1) + i * 86_400_000).toISOString(),
    closed_at: new Date(Date.UTC(2026, 6, 1) + i * 86_400_000 + 43_200_000).toISOString(),
  }))
}
const input = (paper: number[], over: Partial<RetirementInput> = {}): RetirementInput => ({
  strategyKey: 'carry_trade', assetClass: 'forex', trades: trades(paper), benchmark: null,
  priorSnapshots: [], windowStart: '2026-06-01T00:00:00Z', now: NOW, expectation: tested, ...over,
})

describe('retirement: drifted_from_backtest', () => {
  const fee = roundTripCostBps('forex') / 10_000

  it('switches paper trading off when it stops matching its walk-forward test', () => {
    const v = retirementVerdict(input(alt(40, 0.002 + fee, 0.02)))
    expect(v.retire).toBe(true)
    expect(v.rule).toBe('drifted_from_backtest')
    expect(v.reason).toContain('carry_trade: switched off')
  })

  it('compares after the round-trip fee, like the other gates', () => {
    // Gross per-trade Sharpe just clears half the test's; net of the fee it doesn't.
    const gross = alt(40, 0.0052, 0.02)
    expect(driftVerdict({ paperNetReturns: gross, paperDrawdown: 0.015, expected: tested }).drifted).toBe(false)
    expect(retirementVerdict(input(gross)).rule).toBe('drifted_from_backtest')
    expect(retirementVerdict(input(gross.map(r => r + 0.02))).retire).toBe(false)
  })

  it('without an expectation on file the rule never fires', () => {
    expect(retirementVerdict(input(alt(40, 0.002, 0.02), { expectation: null })).rule).not.toBe('drifted_from_backtest')
  })
})

// ─── The weekly job reads expectations and alerts ────────────────────────────

type Row = Record<string, unknown>
function fakeAdmin(tables: Record<string, Row[]>) {
  const ops: Array<{ table: string; op: string; row?: Row }> = []
  const client = {
    from: (table: string) => {
      const filters: Array<[string, unknown]> = []
      let mode: 'select' | 'update' = 'select'
      let patch: Row = {}
      const c: Record<string, unknown> = {}
      c.select = () => c
      c.not = () => c
      c.order = () => c
      c.limit = () => c
      c.eq = (k: string, v: unknown) => { filters.push([k, v]); return c }
      c.update = (p: Row) => { mode = 'update'; patch = p; return c }
      c.insert = (row: Row) => {
        ops.push({ table, op: 'insert', row })
        return { then: (ok: (v: unknown) => unknown) => Promise.resolve({ error: null }).then(ok) }
      }
      c.upsert = async (row: Row) => { ops.push({ table, op: 'upsert', row }); return { error: null } }
      c.then = (ok: (v: unknown) => unknown) => {
        if (mode === 'update') { ops.push({ table, op: 'update', row: patch }); return Promise.resolve({ error: null }).then(ok) }
        const rows = (tables[table] ?? []).filter(r => filters.every(([k, v]) => r[k] === v))
        return Promise.resolve({ data: rows, error: null }).then(ok)
      }
      return c
    },
  }
  return { admin: client as never, ops }
}

describe('weekly retirement review with an expectation on file', () => {
  it('switches off a strategy whose paper trading drifted — logged with the rule, and alerted', async () => {
    const { runRetirementReview } = await import('@/lib/strategies/retirement-job')
    const paper = trades(alt(40, 0.001, 0.02)).map(t => ({ ...t, user_id: 'u1', asset_class: 'forex', status: 'closed' }))
    const { admin, ops } = fakeAdmin({
      user_enabled_strategies: [{ user_id: 'u1', strategy_key: 'carry_trade', created_at: '2026-06-01T00:00:00Z', paper_enabled: true }],
      paper_positions: paper,
      strategy_gate_snapshots: [],
      strategy_retirement_log: [],
      strategy_expectations: [
        { strategy_key: 'carry_trade', source: 'validation', trade_returns: tested.tradeReturns },
        { strategy_key: 'carry_trade', source: 'tier1_backtest', trade_returns: [] },
      ],
    })
    const run = await runRetirementReview(admin, { now: NOW, benchmarks: { spy: new Map(), btc: new Map(), fx: new Map() } })
    expect(run.retired).toEqual([{ userId: 'u1', strategyKey: 'carry_trade', rule: 'drifted_from_backtest' }])
    expect(ops.find(o => o.table === 'user_enabled_strategies')!.row).toEqual({ paper_enabled: false })
    expect(ops.find(o => o.table === 'alerts')!.row).toMatchObject({ user_id: 'u1', type: 'system' })
  })
})
