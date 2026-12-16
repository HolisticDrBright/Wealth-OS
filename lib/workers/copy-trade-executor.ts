/**
 * Copy-trade executor — the /api/execute-copy-trades POST body as a
 * direct-call function (Phase 1.2). The route and the cron both call this;
 * no HTTP hop, no cookie. Logic is unchanged: autopilot rules → CIO analysis
 * → pre-execution guard (kill switch + sleeve halts + cost gate) → gated
 * broker adapter.
 */

import type { createAdminClient } from '@/lib/supabase/admin'
import { CIODecisionEngine } from '@/lib/agents/cio-decision-engine'
import { evaluateRules, applySizing } from '@/lib/rules-engine'
import type { TradeContext } from '@/lib/agents/types'
import type { AutopilotRule } from '@/lib/types'
import { runAutoSimulate } from '@/lib/workers/auto-simulate'
import { isStrategyKey } from '@/lib/strategies/strategy-registry'
import type { StrategyKey } from '@/lib/strategies/strategy-registry'
import {
  selectBroker,
  normaliseAssetClass,
  type Broker,
  type Jurisdiction,
} from '@/lib/brokers/asset-broker-routing'
import { getBroker, type BrokerCache } from '@/lib/brokers/BrokerFactory'
import { preExecutionGuard, DEFAULT_MANUAL_EDGE } from '@/lib/broker-adapters/execution-guard'
import { exploreCapAllows, logExploreCapBlock, getExploreUsage } from '@/lib/explore/cap'
import { getAnnualVol, defaultVol, capToRiskCeiling, getDataHealth, fetchDailySeries } from '@/lib/risk/risk-units'
import { capToImpact } from '@/lib/costs/impact'

type AdminClient = ReturnType<typeof createAdminClient>

/** Map asset class → default strategy key used for simulation dispatch. */
function inferStrategyKey(assetClass: string): StrategyKey {
  switch (assetClass) {
    case 'polymarket': return 'polymarket_wallet_copy'
    case 'crypto':     return 'onchain_signal'
    case 'forex':      return 'carry_trade'
    case 'stock':
    default:           return 'pead'
  }
}

const cioEngine = new CIODecisionEngine()

export interface CopyTradeRunResult {
  success: boolean
  message?: string
  executed: number
  skipped_orders?: string[]
  errors?: string[]
}

export async function runCopyTradeExecution(supabase: AdminClient): Promise<CopyTradeRunResult> {
  // Per-run broker adapter cache — shared across all trades in one pass.
  const brokerCache: BrokerCache = new Map()
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()

  // Get all active auto-copy settings
  const { data: autoCopyUsers } = await supabase
    .from('user_followed_traders')
    .select('*, traders(id, asset_class)')
    .eq('auto_copy_enabled', true)

  if (!autoCopyUsers?.length) {
    return { success: true, message: 'No users with auto-copy enabled', executed: 0 }
  }

  let executed = 0
  const errors: string[] = []
  const skippedOrders: string[] = []

  for (const follow of autoCopyUsers) {
    const traderId = follow.trader_id
    const userId = follow.user_id
    const maxPct = follow.max_allocation_pct_per_trade ?? 5
    const maxDaily = follow.max_daily_copy_usd
    const allowedClasses: string[] = follow.copy_asset_classes ?? ['stock', 'crypto', 'forex', 'polymarket']

    // Load user's autopilot rules
    const { data: rulesRows, error: rulesError } = await supabase
      .from('autopilot_rules')
      .select('*')
      .eq('user_id', userId)
      .eq('is_active', true)
      .order('priority', { ascending: true })
    if (rulesError || !rulesRows) { errors.push('Copy rules unavailable'); continue }
    const rules: AutopilotRule[] = rulesRows ?? []

    // Get recent trades not yet copied by this user
    const { data: recentTrades } = await supabase
      .from('trader_trades')
      .select('*')
      .eq('trader_id', traderId)
      .gte('trade_date', since)
      .order('trade_date', { ascending: false })

    if (!recentTrades?.length) continue

    // Get already-copied trade IDs for this user
    const { data: alreadyCopied, error: copiedError } = await supabase
      .from('user_copied_positions')
      .select('trader_trade_id')
      .eq('user_id', userId)
      .eq('trader_id', traderId)
      .in('trader_trade_id', recentTrades.map(t => t.id))

    const copiedIds = new Set((alreadyCopied ?? []).map(p => p.trader_trade_id))

    // Check daily spend
    const startOfDay = new Date(); startOfDay.setUTCHours(0, 0, 0, 0)
    const { data: todayPositions, error: spendError, count: spendCount } = await supabase
      .from('user_copied_positions')
      .select('notional_value', { count: 'exact' })
      .eq('user_id', userId)
      .gte('opened_at', startOfDay.toISOString())

    if (copiedError || spendError || (maxDaily != null && (!Number.isFinite(maxDaily) || maxDaily < 0)) || !alreadyCopied || !todayPositions || (spendCount !== undefined && spendCount !== todayPositions.length) || todayPositions.some(p =>
      p.notional_value == null || !Number.isFinite(Number(p.notional_value)) || Number(p.notional_value) < 0)) {
      errors.push('Copy history unavailable or invalid')
      continue
    }
    let todaySpend = todayPositions.reduce((sum, p) => sum + Number(p.notional_value), 0)

    for (const trade of recentTrades) {
      if (copiedIds.has(trade.id)) continue
      if (!allowedClasses.includes(trade.asset_class)) continue

      if (!Number.isFinite(trade.notional_value) || Number(trade.notional_value) <= 0 || !Number.isFinite(maxPct) || maxPct <= 0 || maxPct > 25) {
        errors.push('Invalid copy size or allocation limit')
        continue
      }
      // Compute copy size
      const copyNotional = Math.min(
        Number(trade.notional_value) * (maxPct / 100),
        maxDaily != null ? Math.max(0, maxDaily - todaySpend) : Infinity,
        50000
      )

      if (!Number.isFinite(copyNotional) || copyNotional < 1) continue

      // ── Evaluate autopilot rules (first-match wins) ──────────────────────
      const { data: traderRow } = await supabase
        .from('traders').select('*').eq('id', traderId).single()

      if (rules.length > 0) {
        const ruleCtx = {
          symbol: trade.symbol,
          asset_class: trade.asset_class,
          action: trade.action,
          notional_value: copyNotional,
          trader_id: traderId,
          trader_return_pct: traderRow?.total_return_pct ?? 0,
          cio_score: 0,
        }

        const ruleResult = evaluateRules(rules, ruleCtx)
        if (ruleResult) {
          if (ruleResult.action_type === 'skip') {
            errors.push(`${trade.symbol}: skipped by rule`)
            continue
          }
          if (ruleResult.action_type === 'alert_only') {
            // Insert alert and continue without copying
            await supabase.from('alerts').insert({
              user_id: userId,
              type: 'trade_executed',
              title: `Rule alert: ${trade.symbol} ${trade.action}`,
              body: `Autopilot rule triggered for ${trade.symbol} — alert only mode`,
              severity: 'info',
              is_read: false,
              metadata: { trade_id: trade.id, rule_name: ruleResult.matched_rule_name },
            })
            continue
          }
        }
      }

      // ── Run 13-agent CIO analysis ────────────────────────────────────────
      let approvedNotional = copyNotional
      const cioDecisionId: string | undefined = undefined

      if (process.env.ANTHROPIC_API_KEY && process.env.ANTHROPIC_API_KEY !== 'your-anthropic-api-key-here') {
        try {
          const { data: userAssets, error: assetError } = await supabase
            .from('assets').select('*').eq('user_id', userId)

          if (assetError || !userAssets?.length || userAssets.some(a => !Number.isFinite(a.current_value))) {
            errors.push(trade.symbol + ': portfolio unavailable for committee review')
            continue
          }
          const tradeContext: TradeContext = {
            trade: {
              id: trade.id,
              symbol: trade.symbol,
              action: trade.action as TradeContext['trade']['action'],
              asset_class: trade.asset_class as TradeContext['trade']['asset_class'],
              notional_value: copyNotional,
              trader_name: traderRow?.name ?? 'Unknown',
              trader_handle: traderRow?.handle ?? '',
              trader_return_pct: traderRow?.total_return_pct ?? 0,
              trader_win_rate: traderRow?.win_rate_pct ?? 0,
            },
            user: {
              id: userId,
              total_net_worth: (userAssets ?? []).reduce((s: number, a: { current_value: number }) => s + a.current_value, 0),
              portfolio: userAssets ?? [],
              risk_profile: follow.risk_level as TradeContext['user']['risk_profile'],
              max_allocation_pct: maxPct,
            },
          }

          const cioDecision = await cioEngine.analyze(tradeContext)
          console.log(`[CIO] ${trade.symbol}: ${cioDecision.decision} (score: ${cioDecision.finalScore.toFixed(1)})`)

          if (cioDecision.decision === 'reject') {
            errors.push(`${trade.symbol}: rejected by CIO — ${cioDecision.reasoning}`)
            // Mark trade as scored
            await supabase.from('trader_trades').update({ cio_scored: true }).eq('id', trade.id)
            continue
          }
          if (cioDecision.decision === 'defer') continue

          if (cioDecision.decision === 'reduce') {
            approvedNotional = applySizing(
              {
                action_type: 'reduce',
                sizing_pct: cioDecision.positionSizing.recommended_pct,
                matched_rule_id: 'cio',
                matched_rule_name: 'CIO Decision Engine',
              },
              copyNotional,
              maxPct
            )
          }

          // Mark trade as scored
          await supabase.from('trader_trades').update({ cio_scored: true }).eq('id', trade.id)
        } catch (cioErr) {
          console.warn('[CIO] analysis failed, copy suspended:', cioErr)
          errors.push(trade.symbol + ': committee review unavailable')
          continue
        }
      }

      // Data check (paper review): no new copy on stale or bad prices.
      {
        const health = await getDataHealth(trade.symbol, trade.asset_class).catch(() => ({ ok: false, reason: 'market data check unavailable' }))
        if (!health.ok) {
          errors.push(`${trade.symbol}: blocked — ${health.reason}`)
          continue
        }
      }

      // Per-position risk ceiling (Phase 4): a copy may use at most
      // MAX_POSITION_RISK_SHARE of the Explore risk budget. Shrinks only; when
      // Explore's cap is $0 (Tier 1 short) the Explore gate below blocks and
      // logs instead.
      {
        const usage = await getExploreUsage(supabase, userId).catch(() => null)
        if (usage && usage.capUsd > 0) {
          const vol = await getAnnualVol(trade.symbol, trade.asset_class)
            .catch(() => ({ vol: defaultVol(trade.asset_class) }))
          const ceiling = capToRiskCeiling(approvedNotional, usage.capUsd, vol.vol)
          if (ceiling.capped) {
            if (ceiling.notionalUsd < 1) {
              errors.push(`${trade.symbol}: blocked — risk_ceiling: too volatile for your Explore risk budget`)
              continue
            }
            approvedNotional = Math.floor(ceiling.notionalUsd * 100) / 100
          }
        }
      }

      // Size-dependent cost (paper review): shrink a copy whose expected
      // market impact would exceed IMPACT_MAX_BPS (thin markets only).
      {
        const bars = await fetchDailySeries(trade.symbol, trade.asset_class).catch(() => [])
        if (process.env.LIVE_TRADING_ENABLED === 'true' && !bars.some(bar => bar.date && Number.isFinite(bar.close) && bar.close > 0)) {
          errors.push(trade.symbol + ': price history unavailable')
          continue
        }
        const impact = capToImpact(approvedNotional, bars)
        if (impact.capped) {
          if (impact.notionalUsd < 1) {
            errors.push(`${trade.symbol}: blocked — impact_cap: trades too thinly for even $1 without moving its price`)
            continue
          }
          approvedNotional = Math.floor(impact.notionalUsd * 100) / 100
        }
      }

      if (!Number.isFinite(approvedNotional) || approvedNotional < 1 ||
          (maxDaily != null && todaySpend + approvedNotional > maxDaily)) {
        errors.push(trade.symbol + ': invalid size or daily cap exceeded')
        continue
      }

      // ── Route to broker via jurisdiction-aware selectBroker ─────────────────
      // Read user's jurisdiction from settings
      const { data: userSettingsRow } = await supabase
        .from('user_settings')
        .select('jurisdiction')
        .eq('user_id', userId)
        .single()
      if (!['us','eu','uk','sg','au','other'].includes(userSettingsRow?.jurisdiction ?? '')) {
        errors.push(trade.symbol + ': jurisdiction unavailable')
        continue
      }
      const jurisdiction = userSettingsRow!.jurisdiction as Jurisdiction

      // Read per-strategy broker override if any
      const { data: stratOverride, error: overrideError } = await supabase
        .from('user_strategy_broker_overrides')
        .select('broker')
        .eq('user_id', userId)
        .eq('strategy_key', inferStrategyKey(trade.asset_class))
        .maybeSingle()
      if (overrideError) {
        errors.push(trade.symbol + ': broker preference unavailable')
        continue
      }

      const selectedBroker = selectBroker({
        assetClass: normaliseAssetClass(trade.asset_class),
        userOverride: (stratOverride?.broker as Broker | undefined) ?? undefined,
        userJurisdiction: jurisdiction,
      })

      if (selectedBroker.broker === null) {
        errors.push(`${trade.symbol}: no_legal_broker — ${selectedBroker.detail}`)
        continue
      }

      // Pre-execution guard: kill switch + sleeve halts + cost gate. Copy
      // trades were the last ungated path — never again. (The adapter itself
      // also enforces the master switch / liveReady gate internally.)
      const guard = await preExecutionGuard({
        supabase,
        userId,
        expectedReturn: DEFAULT_MANUAL_EDGE,
        assetClass: normaliseAssetClass(trade.asset_class),
      })
      if (!guard.ok) {
        errors.push(`${trade.symbol}: blocked — ${guard.reason}`)
        continue
      }

      // Explore cap (Phase 4.2): copy trades are Explore-sleeve activity.
      // A copy that would push Explore usage over the cap is blocked and
      // logged like every other pre-trade block.
      const exploreGate = await exploreCapAllows(supabase, userId, approvedNotional)
      if (!exploreGate.allowed) {
        errors.push(`${trade.symbol}: blocked — ${exploreGate.reason}`)
        await logExploreCapBlock(supabase, userId, {
          strategyKey: 'copy_trade', symbol: trade.symbol,
          reason: exploreGate.reason ?? 'explore_cap', route: 'copy-trade-executor',
        })
        continue
      }

      if (process.env.LIVE_TRADING_ENABLED === 'true' && (!process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_API_KEY === 'your-anthropic-api-key-here')) {
        errors.push(trade.symbol + ': committee review not configured')
        continue
      }

      // Create position record
      const { data: pos, error: posErr } = await supabase
        .from('user_copied_positions')
        .insert({
          user_id: userId,
          trader_id: traderId,
          trader_trade_id: trade.id,
          symbol: trade.symbol,
          asset_class: trade.asset_class,
          action: trade.action,
          notional_value: approvedNotional,
          status: 'pending',
          cio_decision_id: cioDecisionId ?? null,
        })
        .select()
        .single()

      if (posErr || !pos) { errors.push(posErr?.message ?? 'insert failed'); continue }

      // Create order record
      const { data: orderRow, error: orderError } = await supabase
        .from('orders')
        .insert({
          user_id: userId,
          symbol: trade.symbol,
          asset_class: trade.asset_class,
          side: trade.action === 'buy' || trade.action === 'cover' ? 'buy' : 'sell',
          order_type: 'market',
          notional_usd: approvedNotional,
          time_in_force: 'day',
          status: 'pending',
          source: 'copy_trade',
          source_ref_id: pos.id,
          submitted_at: new Date().toISOString(),
        })
        .select()
        .single()

      if (orderError || !orderRow?.id) {
        const { error: cleanupError } = await supabase.from('user_copied_positions')
          .update({ status: 'failed', error_message: 'Order persistence failed' }).eq('id', pos.id)
        if (cleanupError) throw new Error('Copy position requires reconciliation')
        errors.push(trade.symbol + ': order not recorded, execution stopped')
        continue
      }

      const adapter = await getBroker(selectedBroker.broker, userId, supabase, brokerCache)
      todaySpend += approvedNotional
      copiedIds.add(trade.id)
      const result = await adapter.execute({
        symbol: trade.symbol,
        asset_class: trade.asset_class,
        side: trade.action === 'buy' || trade.action === 'cover' ? 'buy' : 'sell',
        order_type: 'market',
        notional_usd: approvedNotional,
        jurisdiction,
      })

      // A skipped result means NO broker order exists — the position stays
      // 'pending' with the reason, never faked as 'open'.
      const finalStatus = result.status === 'open' || result.status === 'submitted' ? 'open'
        : result.status === 'skipped' ? 'pending'
        : 'failed'

      // Update position (include broker_used + override reason)
      const positionWrite = await supabase
        .from('user_copied_positions')
        .update({
          status: finalStatus,
          broker: selectedBroker.broker,
          broker_used: selectedBroker.broker,
          broker_override_reason: selectedBroker.reason,
          broker_order_id: result.broker_order_id ?? null,
          error_message: result.error ?? result.reason ?? null,
          order_id: orderRow?.id ?? null,
        })
        .eq('id', pos.id)

      // Update order
      if (orderRow) {
        const orderWrite = await supabase
          .from('orders')
          .update({
            status: result.status === 'failed' ? 'rejected' : result.status === 'skipped' ? 'cancelled' : result.status,
            broker: selectedBroker.broker,
            broker_order_id: result.broker_order_id ?? null,
            error_message: result.error ?? result.reason ?? null,
          })
          .eq('id', orderRow.id)
        if (positionWrite.error || orderWrite.error) throw new Error('Broker result requires reconciliation. Do not retry automatically.')
      }

      if (finalStatus === 'open') executed++
      else if (result.status === 'skipped') skippedOrders.push(`${trade.symbol}: no order placed — ${result.reason ?? 'skipped'}`)

      // ── Dispatch auto-simulate (fire-and-forget, never blocks order flow) ──
      const rawStrategyKey = (trade as Record<string, unknown>).strategy_key as string | undefined
      const strategyKey: StrategyKey = (rawStrategyKey && isStrategyKey(rawStrategyKey))
        ? rawStrategyKey
        : inferStrategyKey(trade.asset_class)

      runAutoSimulate(supabase, {
        tradeId: pos.id,
        userId,
        strategyKey,
        tradeContext: { symbol: trade.symbol, asset_class: trade.asset_class as TradeContext['trade']['asset_class'] },
        seedContent: `Copy trade: ${trade.action.toUpperCase()} ${trade.symbol} (${trade.asset_class}) notional $${approvedNotional}`,
        predictionQuery: `What is the probability this ${trade.symbol} ${trade.action} trade succeeds?`,
      }).catch(err => {
        console.warn('[auto-simulate] dispatch error:', err instanceof Error ? err.message : err)
      })
    }
  }

  return {
    success: true,
    executed,
    skipped_orders: skippedOrders.length ? skippedOrders : undefined,
    errors: errors.length ? errors : undefined,
  }
}
