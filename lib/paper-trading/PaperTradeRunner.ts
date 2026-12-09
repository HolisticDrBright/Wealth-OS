import type { SupabaseClient } from '@supabase/supabase-js'
import { getExploreUsage, exploreCapVerdict, logExploreCapBlock } from '@/lib/explore/cap'
import { getAnnualVol, defaultVol, riskUnits, capToRiskCeiling, type VolEstimate, getDataHealth, fetchDailySeries } from '@/lib/risk/risk-units'
import { capToImpact } from '@/lib/costs/impact'
import { ALL_STRATEGIES } from '@/lib/strategies/all-pipeline-strategies'
import { CIODecisionEngine } from '@/lib/agents/cio-decision-engine'
import { PaperBroker } from './PaperBroker'
import { ShadowBroker } from './ShadowBroker'
import type { PaperRunResult, SkippedDetail, SkipCounts } from './types'
import { emptySkipCounts } from './types'
import { getUserStateOfResidence, isVenueAllowedInState } from '@/lib/risk-profile/state-gate'
import { STRATEGY_REGISTRY_CONFIG, type StrategyKey } from '@/lib/strategies/strategy-registry'
import { checkPolymarketValidity } from './polymarket-validity'
import { computeBookExposures, gateThroughBook } from '@/lib/risk/book-allocation'
import { bookFor, booksFor } from '@/lib/strategies/strategy-books'
import { detectRegime } from '@/lib/regime/cross-asset-regime'
import { alertRegimeChange, alertRunErrors } from '@/lib/alerts/auto-alerts'

const engine = new CIODecisionEngine()
const broker = new PaperBroker()
const shadow = new ShadowBroker()

// Outcomes that warrant a shadow position — real market prices exist and the
// block is a decision gate decision, not a data quality issue.
const SHADOW_TRACKABLE = new Set(['block', 'profileBlocked', 'riskBlocked', 'venueBlocked', 'positionCapBlocked', 'liquidityBlocked'])

function classifyBlockReason(reason: string): keyof SkipCounts {
  const r = reason.toLowerCase()
  if (r.includes('not enabled for profile') || r.includes('profile')) return 'profileBlocked'
  if (r.includes('risk veto') || r.includes('risk ')) return 'riskBlocked'
  if (r.includes('kronos') || r.includes('mirofish') || r.includes('red team')) return 'riskBlocked'
  if (r.includes('order book') || r.includes('liquidity')) return 'liquidityBlocked'
  if (r.includes('correlation') || r.includes('cap')) return 'positionCapBlocked'
  return 'riskBlocked'
}

function skipDetail(
  strategyKey: string,
  symbol: string,
  assetClass: string,
  outcome: string,
  reason: string,
  direction?: string,
  opportunityId?: string,
): SkippedDetail {
  return { strategyKey, symbol, assetClass, direction, outcome, reason, opportunityId, timestamp: new Date().toISOString() }
}

/**
 * Run one pass of the paper trading system for a given user:
 * 1. Exit positions that hit stop-loss / take-profit / timeout
 * 2. Mark remaining open positions to market
 * 3. Run detectOpportunities for every strategy
 * 4. For each opportunity, run the CIO pipeline (paperMode=true → no real broker)
 * 5. Fill approved opportunities via PaperBroker
 * 6. Persist a full run record to paper_trade_runs
 */
export async function runPaperTradingPass(
  userId: string,
  supabase: SupabaseClient,
  enabledKeys?: string[]
): Promise<PaperRunResult> {
  const runAt = new Date().toISOString()
  const errors: string[] = []
  const skipped: SkipCounts = emptySkipCounts()
  const skippedDetails: SkippedDetail[] = []
  let opportunitiesFound = 0
  let decisionsExecute = 0
  let decisionsBlock = 0
  let positionsOpened = 0

  // Step 1 & 2 — housekeeping on existing positions
  const positionsClosed = await broker.checkAndExitPositions(supabase, userId)
  await broker.markToMarket(supabase, userId)
  await shadow.checkAndExitShadowPositions(supabase, userId)
  await shadow.markToMarket(supabase, userId)

  // Load user state once; used for venue gating below
  const userState = await getUserStateOfResidence(supabase, userId)

  // Book-level risk allocation: live exposure per book + current regime.
  // Both are defensive — failures fall back to neutral (no extra restriction
  // beyond the existing controls, which all still apply).
  const regime = await detectRegime().then(r => r.regime as string).catch(() => 'NEUTRAL')
  const bookState = await computeBookExposures(supabase, userId).catch(() => ({
    totalNotionalUsd: 0,
    byBook: {} as Record<string, number>,
    totalRiskUnits: 0,
    riskByBook: {} as Record<string, number>,
  }))

  const allStrategyKeys = ALL_STRATEGIES.map(s => s.key as string)

  const ctx = {
    supabase,
    metadata: {
      userId,
      userEnabledStrategies: enabledKeys ?? allStrategyKeys,
    },
  }

  const strategiesToRun = enabledKeys
    ? ALL_STRATEGIES.filter(s => enabledKeys.includes(s.key))
    : ALL_STRATEGIES

  // Step 3–5 — detect → decide → fill
  for (const strategy of strategiesToRun) {
    const key = strategy.key as StrategyKey
    const cfg = STRATEGY_REGISTRY_CONFIG[key as keyof typeof STRATEGY_REGISTRY_CONFIG]

    // Immature strategies may not paper trade
    if (cfg?.maturityStatus === 'stub' || cfg?.maturityStatus === 'backtest_ready') {
      skipped.strategyImmature++
      skippedDetails.push(skipDetail(
        key, '—', cfg?.assetClass ?? 'unknown',
        'strategyImmature',
        `Strategy ${key} is ${cfg.maturityStatus} — not ready for paper trading.`,
      ))
      continue
    }

    // Gate venue-banned strategies (e.g. polymarket in MN)
    if (userState) {
      const venue = cfg?.assetClass === 'polymarket' ? cfg.defaultBroker : null
      if (venue && venue !== 'alpaca') {
        const allowed = await isVenueAllowedInState(supabase, venue, userState)
        if (!allowed) {
          skipped.venueBlocked++
          skippedDetails.push(skipDetail(
            key, '—', cfg?.assetClass ?? 'unknown',
            'venueBlocked',
            `Venue ${venue} is not permitted in ${userState}.`,
          ))
          continue
        }
      }
    }

    let opps: Awaited<ReturnType<typeof strategy.detectOpportunities>> = []
    try {
      opps = await strategy.detectOpportunities(ctx)
      opportunitiesFound += opps.length
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      errors.push(`${key} detect: ${msg}`)
      continue
    }

    for (const opp of opps) {
      // Polymarket validity gate — check before handing to CIO or broker
      if (opp.assetClass === 'polymarket') {
        const validity = await checkPolymarketValidity(opp.symbol)
        if (!validity.valid) {
          const code = validity.code
          if (code === 'expired_market') skipped.expiredMarket++
          else if (code === 'resolved_market') skipped.resolvedMarket++
          else skipped.missingPrice++
          skippedDetails.push(skipDetail(
            key, opp.symbol, 'polymarket', code, validity.reason, opp.direction, opp.id,
          ))
          continue
        }
      }

      try {
        const decision = await engine.decide(opp, userId, supabase, undefined, { paperMode: true })

        if (decision.action === 'execute' || decision.action === 'reduce_size') {
          decisionsExecute++

          if (!decision.size || decision.size.notionalUsd <= 0) {
            skipped.noSize++
            skippedDetails.push(skipDetail(
              key, opp.symbol, opp.assetClass, 'noSize',
              'CIO engine returned execute but position sizer produced zero notional.',
              opp.direction, opp.id,
            ))
            continue
          }

          // Risk units (Phase 4): this position's annualized volatility —
          // realized when there's enough history, else the conservative
          // per-asset-class default; a binary market's stake is its max loss.
          const vol: VolEstimate = await getAnnualVol(opp.symbol, opp.assetClass)
            .catch(() => ({ vol: defaultVol(opp.assetClass), source: 'default' as const, observations: 0 }))

          // Data check (paper review): no new position on stale or bad prices.
          // Only ever blocks; a symbol with no daily series is not judged.
          const health = await getDataHealth(opp.symbol, opp.assetClass).catch(() => ({ ok: true, reason: null }))
          if (!health.ok) {
            skipped.missingPrice++
            skippedDetails.push(skipDetail(key, opp.symbol, opp.assetClass, 'dataCheckBlocked', health.reason ?? 'data check failed', opp.direction, opp.id))
            continue
          }

          // Book-level gate: regime rotation + book cap on dollars AND on
          // risk units (the smaller allowed size wins). Only ever reduces
          // size — never bypasses or inflates upstream controls.
          const book = bookFor(key)
          const bookGate = gateThroughBook({
            strategyKey: key,
            proposedNotionalUsd: decision.size.notionalUsd,
            regime,
            totalNotionalUsd: bookState.totalNotionalUsd,
            bookNotionalUsd: bookState.byBook[book] ?? 0,
            proposedVol: vol.vol,
            totalRiskUnits: bookState.totalRiskUnits,
            bookRiskUnits: bookState.riskByBook[book] ?? 0,
            // Phase 5: a moved strategy must also fit its old book.
            otherBooks: Object.fromEntries(booksFor(key).filter(b => b !== book).map(b => [b, {
              notionalUsd: bookState.byBook[b] ?? 0, riskUnits: bookState.riskByBook[b] ?? 0,
            }])),
          })

          if (!bookGate.allowed) {
            skipped.positionCapBlocked++
            skippedDetails.push(skipDetail(
              key, opp.symbol, opp.assetClass, 'bookCapBlocked',
              bookGate.reason ?? `${book} book budget exhausted.`,
              opp.direction, opp.id,
            ))
            shadow.track(opp, 'positionCapBlocked', bookGate.reason, userId, supabase).catch(() => {})
            continue
          }

          const sizedNotional = decision.size.notionalUsd * bookGate.multiplier
          let gatedSize = bookGate.multiplier < 1
            ? { ...decision.size, notionalUsd: sizedNotional, rationale: `${decision.size.rationale} | ${bookGate.reason}` }
            : decision.size

          // Per-position risk ceiling (Phase 4): one position may use at most
          // MAX_POSITION_RISK_SHARE of the Explore risk budget (Explore cap ×
          // reference vol). Shrinks the order; never grows it. When the cap is
          // $0 (Tier 1 short) the Explore gate below blocks and logs instead.
          const usage = await getExploreUsage(supabase, userId)
          if (usage.capUsd > 0) {
            const ceiling = capToRiskCeiling(gatedSize.notionalUsd, usage.capUsd, vol.vol)
            if (ceiling.capped) {
              if (ceiling.notionalUsd < 1) {
                const reason = `risk_ceiling: ${opp.symbol} is too volatile for even $1 inside your Explore risk budget.`
                skipped.positionCapBlocked++
                skippedDetails.push(skipDetail(key, opp.symbol, opp.assetClass, 'riskCeilingBlocked', reason, opp.direction, opp.id))
                shadow.track(opp, 'positionCapBlocked', reason, userId, supabase).catch(() => {})
                continue
              }
              gatedSize = {
                ...gatedSize,
                notionalUsd: ceiling.notionalUsd,
                fraction: gatedSize.notionalUsd > 0 ? gatedSize.fraction * (ceiling.notionalUsd / gatedSize.notionalUsd) : 0,
                rationale: `${gatedSize.rationale} | risk ceiling: ${Math.round(vol.vol * 100)}% vol (${vol.source}) → max $${Math.round(ceiling.ceilingUsd)}`,
              }
            }
          }

          // Size-dependent cost (paper review): shrink an order whose expected
          // market impact (square-root law) would exceed IMPACT_MAX_BPS. Only
          // binds in thin markets; unknown liquidity leaves it unchanged.
          const impact = capToImpact(gatedSize.notionalUsd, await fetchDailySeries(opp.symbol, opp.assetClass).catch(() => []))
          if (impact.capped) {
            if (impact.notionalUsd < 1) {
              const reason = `impact_cap: ${opp.symbol} trades too thinly for even $1 without moving its price.`
              skipped.positionCapBlocked++
              skippedDetails.push(skipDetail(key, opp.symbol, opp.assetClass, 'impactCapBlocked', reason, opp.direction, opp.id))
              continue
            }
            gatedSize = {
              ...gatedSize,
              notionalUsd: impact.notionalUsd,
              fraction: gatedSize.notionalUsd > 0 ? gatedSize.fraction * (impact.notionalUsd / gatedSize.notionalUsd) : 0,
              rationale: `${gatedSize.rationale} | impact cap: max $${Math.round(impact.maxUsd ?? 0)} in this market`,
            }
          }

          // Explore cap (Phase 4.2): ALL strategy activity lives in the
          // Explore sleeve. An order that would push Explore usage over the
          // cap is blocked and logged like every other pre-trade block.
          const exploreGate = exploreCapVerdict(usage, gatedSize.notionalUsd)
          if (!exploreGate.allowed) {
            skipped.exploreCapBlocked++
            skippedDetails.push(skipDetail(
              key, opp.symbol, opp.assetClass, 'exploreCapBlocked',
              exploreGate.reason ?? 'Explore limit reached.',
              opp.direction, opp.id,
            ))
            logExploreCapBlock(supabase, userId, {
              strategyKey: key, symbol: opp.symbol,
              reason: exploreGate.reason ?? 'explore_cap', route: 'paper-runner',
            }).catch(() => {})
            shadow.track(opp, 'positionCapBlocked', exploreGate.reason ?? null, userId, supabase).catch(() => {})
            continue
          }

          const fill = await broker.fill(opp, gatedSize, userId, supabase)

          if (fill.status === 'opened') {
            positionsOpened++
            // Keep book exposure current within this run so later
            // opportunities see the notional and risk we just added.
            const added = gatedSize.notionalUsd
            const addedRisk = riskUnits(added, vol.vol)
            bookState.totalNotionalUsd += added
            bookState.totalRiskUnits += addedRisk
            for (const b of booksFor(key)) {
              bookState.byBook[b] = (bookState.byBook[b] ?? 0) + added
              bookState.riskByBook[b] = (bookState.riskByBook[b] ?? 0) + addedRisk
            }
          } else {
            // Map broker result status to skip counter
            const { status, reason } = fill
            if (status === 'already_open') skipped.alreadyOpen++
            else if (status === 'missing_price' || status === 'invalid_price') skipped.missingPrice++
            else if (status === 'no_size') skipped.noSize++
            else if (status === 'rejected_liquidity') skipped.liquidityBlocked++
            else if (status === 'insert_error') skipped.other++
            else skipped.other++
            skippedDetails.push(skipDetail(
              key, opp.symbol, opp.assetClass, status, reason, opp.direction, opp.id,
            ))
          }
        } else {
          // action === 'block'
          decisionsBlock++
          const reason = (decision as { reason?: string }).reason ?? 'blocked by CIO pipeline'
          const counter = classifyBlockReason(reason)
          skipped[counter]++
          skippedDetails.push(skipDetail(
            key, opp.symbol, opp.assetClass, 'block', reason, opp.direction, opp.id,
          ))
          // Shadow-track CIO blocks so we can compare them against accepted trades
          if (SHADOW_TRACKABLE.has('block')) {
            shadow.track(opp, counter, reason, userId, supabase).catch(() => {})
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        errors.push(`${key}/${opp.symbol}: ${msg}`)
        skipped.other++
        skippedDetails.push(skipDetail(
          key, opp.symbol, opp.assetClass, 'error', msg, opp.direction, opp.id,
        ))
      }
    }
  }

  const result: PaperRunResult = {
    runAt,
    strategiesRun:    strategiesToRun.length,
    opportunitiesFound,
    decisionsExecute,
    decisionsBlock,
    positionsOpened,
    positionsClosed,
    skipped,
    skippedDetails,
    errors,
  }

  // Auto-alerts: regime change since the previous run + degraded-feed errors.
  // Both best-effort — never block the response.
  try {
    const { data: prevRun } = await supabase
      .from('paper_trade_runs')
      .select('regime')
      .eq('user_id', userId)
      .order('run_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    const prevRegime = prevRun?.regime as string | null | undefined
    if (prevRegime && prevRegime !== regime) {
      alertRegimeChange(supabase, userId, prevRegime, regime)
    }
  } catch {
    // regime column may not exist yet — alert is best-effort
  }
  alertRunErrors(supabase, userId, errors)

  // Save the reasons before returning so scheduled runtimes cannot drop this write.
  try {
    const { error } = await supabase.from('paper_trade_runs').insert({
      user_id:             userId,
      run_at:              runAt,
      strategies_run:      result.strategiesRun,
      opportunities_found: result.opportunitiesFound,
      decisions_execute:   result.decisionsExecute,
      decisions_block:     result.decisionsBlock,
      positions_opened:    result.positionsOpened,
      positions_closed:    result.positionsClosed,
      skipped:             result.skipped,
      skipped_details:     result.skippedDetails,
      errors:              result.errors,
      regime,
    })
    if (error) console.warn('[paper-trading] run record error:', error.message)
  } catch (error) {
    console.warn('[paper-trading] run record error:', error)
  }

  return result
}
