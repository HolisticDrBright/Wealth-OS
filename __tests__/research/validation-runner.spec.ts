import { describe, it, expect, vi } from 'vitest'

vi.mock('@/lib/market-data', () => ({ getBarsAdjusted: vi.fn(async () => []) }))

import { universeClass, mergeGrid, seedFor, planFor, runResearchValidation } from '@/lib/research/validation-runner'
import { STRATEGY_REGISTRY } from '@/lib/strategies/all-strategies'
import { researchReport, type ReportTrialRow } from '@/lib/research/research-report'
import { getBarsAdjusted } from '@/lib/market-data'

describe('runner helpers', () => {
  it('maps asset classes to validation universes', () => {
    expect(universeClass('stock')).toBe('stocks')
    expect(universeClass('etf')).toBe('stocks')
    expect(universeClass('options')).toBe('stocks')
    expect(universeClass('crypto_futures')).toBe('crypto')
    expect(universeClass('forex')).toBe('forex')
    expect(universeClass('prediction_market')).toBeNull()
  })

  it('keeps only real parameters with finite numbers from a proposal patch', () => {
    const base = { lookback: [10, 20, 40] }
    expect(mergeGrid(base, { lookback: [15, 25, 25, 'x', NaN] })).toEqual({ lookback: [15, 25] })
    expect(mergeGrid(base, { lookback: 30 })).toEqual({ lookback: [30] })
    expect(mergeGrid(base, { unknownParam: [1, 2] })).toBeNull()
    expect(mergeGrid(null, { lookback: [1] })).toBeNull()
    expect(mergeGrid(base, null)).toBeNull()
  })

  it('the same idea always gets the same permutation seed', () => {
    expect(seedFor('abcdef12ffff')).toBe(seedFor('abcdef120000'))
    expect(seedFor('00000001')).toBe(1)
  })

  it('plans library strategies on the configured symbols; prediction markets are not price-bar testable', () => {
    const momentum = STRATEGY_REGISTRY.get('momentum')!
    const plan = planFor(momentum, 'validation', momentum.paramGrid())
    expect('universe' in plan && plan.universe).toEqual(['SPY', 'QQQ', 'TLT', 'GLD'])
    expect('combos' in plan && plan.combos).toBe(3)
    const poly = [...STRATEGY_REGISTRY.values()].find(s => s.defaultAssetClass === 'prediction_market')!
    expect('notTestable' in planFor(poly, 'validation', null)).toBe(true)
  })
})

/** A tiny chainable Supabase stand-in: every read is empty, writes are recorded. */
function fakeSupabase({ claimed = true, statsError = false, saved = true }: {
  claimed?: boolean; statsError?: boolean; saved?: boolean
} = {}) {
  const writes: Array<{ table: string; op: string; row: unknown }> = []
  const chain = (table: string) => {
    const q: Record<string, unknown> = {}
    const self = new Proxy(q, {
      get(_t, prop: string) {
        if (prop === 'then') return (res: (v: unknown) => void) => res({ data: [], error: null })
        if (prop === 'maybeSingle' || prop === 'single') return async () => ({ data: null, error: null })
        if (prop === 'upsert' || prop === 'insert' || prop === 'update') {
          return (row: unknown) => { writes.push({ table, op: prop, row }); return self }
        }
        return () => self
      },
    })
    return self
  }
  const rpc = vi.fn((name: string, _args?: unknown) => {
    if (name === 'research_trial_stats') return { single: async () => ({
      data: statsError ? null : { trials: 200, rows: 50, sr_variance: null },
      error: statsError ? { message: 'offline' } : null,
    }) }
    return { data: name === 'claim_research_queue' ? claimed : name === 'save_research_checkpoint' ? saved : true, error: null }
  })
  const from = vi.fn((t: string) => chain(t))
  return { client: { from, rpc } as never, writes, from, rpc }
}

describe('runner', () => {
  it('leaves the queue untouched when another worker holds the lease', async () => {
    const { client, from, rpc } = fakeSupabase({ claimed: false })
    const r = await runResearchValidation(client, { budgetMs: 30_000 })
    expect(r).toMatchObject({ steps: [], idle: false, note: 'Another research worker is already running.' })
    expect(from).not.toHaveBeenCalled()
    expect(rpc.mock.calls.map(([name]) => name)).toEqual(['claim_research_queue'])
  })

  it.each([true, false])('does not report an unsaved verdict (stats error: %s)', async statsError => {
    vi.mocked(getBarsAdjusted).mockResolvedValue([{ symbol: 'SPY', date: '2024-01-02', open: 10, high: 11, low: 9, close: 10 }])
    const { client, rpc } = fakeSupabase({ statsError, saved: false })
    const run = runResearchValidation(client, { budgetMs: 30_000 })
    try {
      if (statsError) {
        await expect(run).rejects.toThrow('Research trial count unavailable')
        expect(rpc.mock.calls.map(([name]) => name)).not.toContain('save_research_checkpoint')
      } else {
        await expect(run).resolves.toMatchObject({ steps: [], idle: false, note: expect.stringContaining('not saved') })
        expect(rpc.mock.calls.map(([name]) => name)).toContain('save_research_checkpoint')
      }
      expect(rpc.mock.calls.at(-1)?.[0]).toBe('release_research_queue')
    } finally {
      vi.mocked(getBarsAdjusted).mockResolvedValue([])
    }
  })

  it('a data outage never fails a strategy — it waits for the next run', async () => {
    const { client, writes } = fakeSupabase()
    const r = await runResearchValidation(client, { budgetMs: 30_000 })
    expect(r.note).toContain('retry')
    expect(r.steps).toEqual([])
    // The idea was queued (verdict running) but never given a fail verdict.
    const verdicts = writes.filter(w => w.table === 'strategy_trials').map(w => (w.row as { verdict?: string }).verdict)
    expect(verdicts).toContain('running')
    expect(verdicts).not.toContain('fail')
  })
})

describe('research report', () => {
  const g = (name: string, pass: boolean) => ({ name, required: '', actual: '', pass, evaluable: true })
  const cheap = ['Clean data', 'Enough history', 'No look-ahead', 'In-sample fit', 'Parameter plateau', 'Sample size', 'Costs ×2', 'Walk-forward', 'Significance', 'Selection bias']
  const row = (over: Partial<ReportTrialRow>): ReportTrialRow => ({
    fingerprint: Math.random().toString(36), strategy_id: 's', universe: ['SPY'], source: 'validation', combos: 3,
    verdict: 'fail', failed_gate: null, reason: null, gates: [], progress: null, tested_at: '2026-12-01T00:00:00Z', updated_at: null, ...over,
  })

  it('builds the attrition funnel, the top reason ideas die, and one decision', () => {
    const rows = [
      row({ failed_gate: 'In-sample fit', gates: [g('Clean data', true), g('In-sample fit', false)] }),
      row({ failed_gate: 'In-sample fit', gates: [g('Clean data', true), g('In-sample fit', false)] }),
      row({ failed_gate: 'Walk-forward', gates: [...cheap.slice(0, 7).map(n => g(n, true)), g('Walk-forward', false)] }),
      row({ strategy_id: 'winner', verdict: 'pass', gates: [...cheap.map(n => g(n, true)), g('In-sample permutation', true), g('Walk-forward permutation', true), g('Unseen data', true)] }),
      row({ source: 'backtest', combos: 1, verdict: null }),
      row({ verdict: 'running', gates: [], progress: { stage: 'perm_is', isDone: 120, isBeats: 1 } }),
      row({ verdict: 'running', progress: { stage: 'holdout', waitUntil: '2027-03-01' } }),
    ]
    const r = researchReport(rows)
    expect(r.settingsTried).toBe(3 * 4 + 1 + 3 * 2)
    expect(r.funnel.map(f => f.count)).toEqual([4, 2, 1, 1, 1, 1])
    expect(r.topReject).toEqual({ gate: 'In-sample fit', count: 2 })
    expect(r.survivors.map(s => s.strategyId)).toEqual(['winner'])
    expect(r.decision).toContain('winner')
    expect(r.decision).toContain('decide whether to paper trade')
    const running = r.ideas.find(i => i.progress?.includes('120 shuffled'))
    expect(running?.verdict).toBe('running')
    expect(r.ideas.some(i => i.verdict === 'waiting')).toBe(true)
  })

  it('no passes → no decision asked of you', () => {
    expect(researchReport([row({})]).decision).toBeNull()
  })
})
