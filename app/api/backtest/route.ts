import { NextRequest } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { apiSuccess, apiError } from '@/lib/api'
import { runBacktest } from '@/lib/backtester'
import { oneWayCostBps } from '@/lib/costs/transaction-costs'
import { runWalkForward, runMonteCarlo, type WalkForwardConfig } from '@/lib/backtester-advanced'
import { computePortfolioReturns } from '@/lib/risk-engine'
import { getBarsForSymbolsWithSource } from '@/lib/market-data'
import { checkBars } from '@/lib/data/bar-checks'
import { IMPACT_Y } from '@/lib/config/product-defaults'
import { logAudit } from '@/lib/audit-log'
import { logTrial, trialFingerprint, codeVersion, dataHash, equityReturns } from '@/lib/research/trials'
import { perPeriodSharpe } from '@/lib/stats/deflated-sharpe'
import type { BacktestJob } from '@/lib/types'

export async function GET(req: NextRequest) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return apiError('Unauthorized', 401)

  const { searchParams } = new URL(req.url)
  const jobId = searchParams.get('job_id')

  if (jobId) {
    const { data: job } = await supabase
      .from('backtest_jobs')
      .select('*')
      .eq('id', jobId)
      .eq('user_id', user.id)
      .single()

    if (!job) return apiError('Job not found', 404)

    const { data: result } = await supabase
      .from('backtest_results')
      .select('*')
      .eq('job_id', jobId)
      .single()

    return apiSuccess({ job, result })
  }

  const { data } = await supabase
    .from('backtest_jobs')
    .select('*')
    .eq('user_id', user.id)
    .order('created_at', { ascending: false })
    .limit(20)

  return apiSuccess(data ?? [], { count: data?.length ?? 0 })
}

export async function POST(req: NextRequest) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return apiError('Unauthorized', 401)

  const body = await req.json().catch(() => ({}))
  const {
    name, description, symbols, asset_class = 'stock',
    start_date, end_date, initial_capital_usd = 100000,
    rebalance_frequency = 'monthly', benchmark_symbol = 'SPY',
    strategy_id,
    run_walk_forward = false,
    run_monte_carlo = false,
  } = body

  if (!name?.trim()) return apiError('name is required')
  if (!symbols?.length) return apiError('symbols array is required')
  if (!start_date || !end_date) return apiError('start_date and end_date are required')

  const admin = createAdminClient()

  // Create job record
  const { data: job, error: jobErr } = await admin
    .from('backtest_jobs')
    .insert({
      user_id: user.id,
      name: name.trim(),
      description: description ?? null,
      symbols,
      asset_class,
      start_date,
      end_date,
      initial_capital_usd,
      rebalance_frequency,
      benchmark_symbol,
      strategy_id: strategy_id ?? null,
      status: 'running',
      started_at: new Date().toISOString(),
      metadata: {},
    })
    .select()
    .single()

  if (jobErr || !job) return apiError(jobErr?.message ?? 'Failed to create job', 500)

  // Run backtest synchronously (in production move to background worker)
  try {
    // Fetch real OHLCV bars (Alpaca → Yahoo → synthetic fallback)
    const allSymbols = [...new Set([...symbols, benchmark_symbol])]
    const { bars, syntheticSymbols } = await getBarsForSymbolsWithSource(allSymbols, start_date, end_date)

    // Say what the result rests on: invented prices, bad prints, survivor bias.
    const realBars = bars.filter(b => !syntheticSymbols.some(s => s.toUpperCase() === b.symbol.toUpperCase()))
    const dataCheck = checkBars(realBars, { assetClass: asset_class === 'stock' ? 'stocks' : asset_class })
    const dataNotes = {
      syntheticSymbols,
      issues: dataCheck.issues.map(i => `${i.symbol} ${i.date}: ${i.detail}`),
      survivorship: ['stock', 'stocks', 'etf'].includes(String(asset_class))
        ? 'Symbols are today\'s tickers: companies that were delisted are missing, which flatters results (survivor bias).'
        : null,
      warning: syntheticSymbols.length
        ? `No real price data for ${syntheticSymbols.join(', ')} — those series are SYNTHETIC (random), so this result says nothing about them.`
        : null,
    }

    const typedJob: BacktestJob = {
      ...job,
      rebalance_frequency: job.rebalance_frequency as BacktestJob['rebalance_frequency'],
      status: 'running',
      metadata: {},
    }

    // Charge realistic venue costs — zero-cost backtests overstate turnover-heavy
    // strategies. Job asset_class uses singular 'stock'; cost model uses 'stocks'.
    const costClass = asset_class === 'stock' ? 'stocks' : asset_class
    const { result, error: btError } = await runBacktest({
      job: typedJob, bars, oneWayCostBps: oneWayCostBps(costClass),
      // Bigger orders move the price: charge the square-root impact too.
      impactCoefficient: IMPACT_Y,
    })

    if (btError) {
      await admin.from('backtest_jobs')
        .update({ status: 'failed', error_message: btError, completed_at: new Date().toISOString() })
        .eq('id', job.id)
      return apiError(btError, 500)
    }

    // Save result
    const { data: savedResult } = await admin
      .from('backtest_results')
      .insert({ ...result, id: undefined })
      .select()
      .single()

    // Update job to completed
    await admin.from('backtest_jobs')
      // Reproducibility: the commit that computed this and a hash of the exact bars.
      .update({ status: 'completed', completed_at: new Date().toISOString(), metadata: { dataNotes, codeVersion: codeVersion(), dataHash: dataHash(bars) } })
      .eq('id', job.id)

    // Optional: walk-forward analysis
    let walkForwardOutput = null
    if (run_walk_forward) {
      const wfConfig: WalkForwardConfig = { job: typedJob, bars, oneWayCostBps: oneWayCostBps(costClass), impactCoefficient: IMPACT_Y }
      walkForwardOutput = await runWalkForward(wfConfig).catch(() => null)
    }

    // Every backtest is an idea tried: log it so the luck tests charge for it
    // (a repeat of the same strategy + symbols is the same idea, not a new one).
    const trialSource = walkForwardOutput ? 'walk_forward' as const : 'backtest' as const
    const runReturns = equityReturns(result.equity_curve)
    await logTrial(admin, {
      fingerprint: trialFingerprint({ source: trialSource, strategyId: strategy_id ?? 'momentum', params: null, universe: symbols }),
      strategy_id: strategy_id ?? 'momentum',
      universe: symbols,
      source: trialSource,
      combos: walkForwardOutput?.combosTried ?? 1,
      // A Sharpe from invented prices must not feed the luck tests' variance.
      sharpe_per_period: syntheticSymbols.length ? null : perPeriodSharpe(runReturns),
      periods: runReturns.length,
      round_trips: (result.trade_log ?? []).filter(t => t.action === 'sell').length,
      tested_at: new Date().toISOString(),
      code_version: codeVersion(),
      data_hash: dataHash(bars),
    }, { keepExisting: true })

    // Optional: Monte Carlo simulation
    let monteCarloOutput = null
    if (run_monte_carlo && result.equity_curve?.length > 20) {
      const weightMap = new Map<string, number>(symbols.map((s: string) => [s, 1 / symbols.length]))
      const portReturns = computePortfolioReturns(bars, weightMap)
      if (portReturns.length > 20) {
        monteCarloOutput = runMonteCarlo({
          portfolioReturns: portReturns,
          initialValue: initial_capital_usd,
          horizonDays: 252,
          simulations: 1000,
        })
      }
    }

    await logAudit({
      user_id: user.id,
      action: 'strategy.created',
      resource: 'backtest_job',
      resource_id: job.id,
      metadata: { symbols, start_date, end_date, strategy: rebalance_frequency },
    })

    return apiSuccess({
      job: { ...job, status: 'completed' },
      result: savedResult,
      walkForward: walkForwardOutput,
      monteCarlo: monteCarloOutput,
      dataNotes,
    })
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    await admin.from('backtest_jobs')
      .update({ status: 'failed', error_message: msg, completed_at: new Date().toISOString() })
      .eq('id', job.id)
    return apiError(msg, 500)
  }
}
