import { committeePolicy } from './committee-policy'
import type { TradeContext, AgentOutput, CIODecision, ConfidenceLevel } from './types'
import { miroFishClient, simulateWithClaude } from './mirofish-client'
import { renderDecisionNote } from '../vault/templates'
import { writeFile } from '../vault/client'
import { DIRECTOR_CIO_PROMPT } from '@/lib/integrations/autohedge-distilled/director-cio-prompt'
import {
  OrchestratorAgent,
  ClientProfileAgent,
  PortfolioDiagnosticAgent,
  FundamentalEquityAgent,
  TechnicalMarketAgent,
  QuantScreeningAgent,
  MacroRegimeAgent,
  CryptoIntelligenceAgent,
  ForexStrategyAgent,
  RiskManagementAgent,
  TaxOptimizationAgent,
  RetirementExecutionAgent,
} from './agents/all-agents'
import Anthropic from '@anthropic-ai/sdk'

const USE_AUTOHEDGE_DISTILLED = process.env.USE_AUTOHEDGE_DISTILLED_PROMPTS === 'true'
const anthropic = new Anthropic()

// ─── Tier definitions for parallel execution ──────────────────────────────
const tier2Agents = [
  new ClientProfileAgent(),
  new PortfolioDiagnosticAgent(),
  new FundamentalEquityAgent(),
  new TechnicalMarketAgent(),
  new QuantScreeningAgent(),
  new MacroRegimeAgent(),
  new CryptoIntelligenceAgent(),
  new ForexStrategyAgent(),
]

const tier3Agents = [
  new RiskManagementAgent(),
  new TaxOptimizationAgent(),
  new RetirementExecutionAgent(),
]

export class CIODecisionEngine {
  /**
   * Roadmap #7: every run gets an id (its model calls are metered under it),
   * skips the agents this person turned off, and is recorded so its vetoes can
   * be graded later. Recording is fire-and-forget — never changes the decision.
   */
  async analyze(context: TradeContext): Promise<CIODecision> {
    const { loadDisabledAgents, recordCommitteeRun } = await import('./committee-runs')
    const ctx: TradeContext = {
      ...context,
      runId: context.runId ?? crypto.randomUUID(),
      disabledAgents: context.disabledAgents ?? await loadDisabledAgents(context.user.id).catch(() => []),
    }
    const decision = await this.analyzeRun(ctx)
    void recordCommitteeRun(ctx, decision).catch(() => {})
    return decision
  }

  private async analyzeRun(context: TradeContext): Promise<CIODecision> {
    console.log(`[CIO] Analyzing trade: ${context.trade.action} ${context.trade.symbol}`)

    // ── Tier 1: Orchestrator ──────────────────────────────────────────────
    const orchestrator = new OrchestratorAgent()
    const orchestratorOutput = await orchestrator.run(context)

    // ── Tier 2: Domain experts (parallel) ────────────────────────────────
    const tier2Outputs = await Promise.all(
      tier2Agents.map(agent => agent.run(context))
    )

    // ── Tier 3: Risk, Tax, Retirement (parallel) ──────────────────────────
    const tier3Outputs = await Promise.all(
      tier3Agents.map(agent => agent.run(context))
    )

    // ── Tier 4: MiroFish simulation (Agent 13) ────────────────────────────
    let miroFishScore: number | undefined
    let miroFishOutput: AgentOutput | undefined

    try {
      const useRealMiroFish = !!process.env.MIROFISH_BASE_URL
      const report = useRealMiroFish
        ? await miroFishClient.pollUntilComplete(
            (await miroFishClient.startSimulation({
              seedContent: buildSeedContent(context),
              predictionQuery: `Should we copy this trade: ${context.trade.action} ${context.trade.symbol} at $${context.trade.notional_value.toLocaleString()}?`,
            })).jobId
          )
        : await simulateWithClaude(context)

      miroFishScore = miroFishClient.computeSimulationScore(report)

      miroFishOutput = {
        agent: 'MiroFishSimulationAgent',
        recommendation: miroFishScore >= 65 ? 'approve' : miroFishScore >= 45 ? 'reduce' : 'reject',
        confidence: report.confidenceLevel,
        score: miroFishScore,
        reasoning: report.scenarioSummary,
        keyPoints: report.keyFindings,
        metadata: {
          bullProbability: report.bullProbability,
          bearProbability: report.bearProbability,
          consensusDirection: report.consensusDirection,
          tailRiskScore: report.tailRiskScore,
        },
      }
    } catch (err) {
      console.warn('[CIO] MiroFish failed, using neutral score:', err)
      miroFishOutput = {
        agent: 'MiroFishSimulationAgent',
        recommendation: 'defer',
        confidence: 'low',
        score: 50,
        reasoning: 'Simulation unavailable',
        keyPoints: [],
      }
    }

    // ── Compile all agent outputs ─────────────────────────────────────────
    const allOutputs: AgentOutput[] = [
      orchestratorOutput,
      ...tier2Outputs,
      ...tier3Outputs,
      miroFishOutput,
    ]

    // ── Risk Management veto check ────────────────────────────────────────
    const riskOutput = tier3Outputs.find(o => o.agent === 'RiskManagementAgent')
    if (riskOutput?.recommendation === 'reject') {
      return this.buildDecision('reject', context, allOutputs, miroFishScore,
        `VETOED by RiskManagementAgent: ${riskOutput.reasoning}`)
    }

    // ── Compute final score ───────────────────────────────────────────────
    // Calibrated weights from agent_weights (weekly cron); hardcoded fallback.
    // Defers are abstentions and are excluded from the mean.
    const { loadAgentWeights, computeCommitteeScore } = await import('./agent-calibration')
    const { createAdminClient } = await import('@/lib/supabase/admin')
    let weightsClient
    try { weightsClient = createAdminClient() } catch { weightsClient = undefined }
    const weights = await loadAgentWeights(weightsClient)
    const finalScore = computeCommitteeScore(allOutputs, weights)

    // ── Map score to decision ─────────────────────────────────────────────
    const decision = committeePolicy(allOutputs, finalScore)
    const reason = decision === 'defer' ? 'Review deferred. Check the risk vote, participation and weighted score.' : undefined
    return this.buildDecision(decision, context, allOutputs, miroFishScore, reason, finalScore)
  }

  private async buildDecision(
    decision: CIODecision['decision'],
    context: TradeContext,
    allOutputs: AgentOutput[],
    miroFishScore: number | undefined,
    vetoReason?: string,
    weightedScore?: number
  ): Promise<CIODecision> {
    const { trade, user } = context
    const agentScores: Record<string, number> = {}
    for (const o of allOutputs) agentScores[o.agent] = o.score

    // ── CIO synthesis via Claude Opus ─────────────────────────────────────
    const promptVariant = USE_AUTOHEDGE_DISTILLED ? 'autohedge_distilled_v1' : 'native'
    const systemPrompt = USE_AUTOHEDGE_DISTILLED ? DIRECTOR_CIO_PROMPT : undefined

    const summaryPrompt = `${USE_AUTOHEDGE_DISTILLED ? '' : 'You are the Chief Investment Officer synthesizing an investment committee analysis.\n\n'}TRADE: ${trade.action.toUpperCase()} ${trade.symbol} (${trade.asset_class}) — $${trade.notional_value.toLocaleString()}
TRADER: ${trade.trader_name} (${trade.trader_return_pct}% 30d, ${trade.trader_win_rate}% win rate)
COMMITTEE DECISION: ${decision.toUpperCase()}
${vetoReason ? `VETO REASON: ${vetoReason}` : ''}

AGENT SCORES: ${Object.entries(agentScores).map(([k, v]) => `${k}: ${v}`).join(', ')}

Write a CIO synthesis as JSON:
{
  "investmentCommitteeView": "<2-3 sentence committee consensus>",
  "portfolioImpact": "<how this affects the portfolio>",
  "positionSizing": {
    "recommended_pct": <1-10>,
    "max_pct": <1-15>,
    "rationale": "<why this size>"
  },
  "accountPlacement": "<taxable vs IRA vs 401k recommendation>",
  "timing": "<execute now, wait for pullback, scale in, etc>",
  "riskFactors": ["<risk 1>", "<risk 2>", "<risk 3>"],
  "confidence": "high"|"medium"|"low",
  "plainEnglishSummary": "<1 paragraph plain English summary for the investor>"
}`

    let synthesis: Partial<CIODecision> = {}
    const synthStart = Date.now()
    try {
      const { meteredCreate } = await import('@/lib/ai/usage')
      const { AI_MODEL_DEEP, AI_EFFORT_ANALYSIS, AI_VOTE_MAX_TOKENS } = await import('@/lib/config/product-defaults')
      const msg = await meteredCreate(anthropic, {
        model: AI_MODEL_DEEP,
        max_tokens: AI_VOTE_MAX_TOKENS,
        thinking: { type: 'adaptive' },
        output_config: { effort: AI_EFFORT_ANALYSIS },
        ...(systemPrompt ? { system: systemPrompt } : {}),
        messages: [{ role: 'user', content: summaryPrompt }],
      }, { caller: 'cio_synthesis', agentName: 'CIOSynthesis', userId: user.id, runId: context.runId ?? null, symbol: trade.symbol })
      const text = msg.content.find(b => b.type === 'text')?.text ?? '{}'
      const jsonMatch = text.match(/\{[\s\S]*\}/)
      synthesis = JSON.parse(jsonMatch?.[0] ?? '{}')
    } catch (err) {
      console.error('[CIO] synthesis failed:', err)
    }

    // Log prompt variant performance for A/B comparison (fire-and-forget)
    try {
      const { createClient } = await import('@/lib/supabase/server')
      const supabase = await createClient()
      supabase.from('agent_performance_logs').insert({
        agent_name: 'CIODecisionEngine',
        prompt_variant: promptVariant,
        scenario: { trade, agentScores },
        decision,
        reasoning: vetoReason ?? `Committee score logged`,
        latency_ms: Date.now() - synthStart,
      }).then(() => {}, () => {})
    } catch { /* non-critical */ }

    const avgScore = weightedScore != null && Number.isFinite(weightedScore) ? weightedScore : 0

    // Adjust recommended_pct based on decision
    const recommendedPct = decision === 'execute'
      ? Math.min(synthesis.positionSizing?.recommended_pct ?? 5, user.max_allocation_pct ?? 10)
      : decision === 'reduce'
      ? Math.min((synthesis.positionSizing?.recommended_pct ?? 5) * 0.5, 3)
      : 0

    const result: CIODecision = {
      decision,
      reasoning: vetoReason ?? `Committee score: ${avgScore.toFixed(1)}/100`,
      investmentCommitteeView: synthesis.investmentCommitteeView ?? '',
      portfolioImpact: synthesis.portfolioImpact ?? '',
      positionSizing: {
        recommended_pct: recommendedPct,
        max_pct: synthesis.positionSizing?.max_pct ?? 10,
        rationale: synthesis.positionSizing?.rationale ?? '',
      },
      accountPlacement: synthesis.accountPlacement ?? 'taxable',
      timing: decision === 'defer' || decision === 'reject' ? 'No order' : synthesis.timing ?? 'Review timing',
      riskFactors: synthesis.riskFactors ?? [],
      confidence: (synthesis.confidence as ConfidenceLevel) ?? 'medium',
      plainEnglishSummary: vetoReason ?? synthesis.plainEnglishSummary ?? '',
      agentScores,
      agentOutputs: allOutputs,
      miroFishScore,
      finalScore: avgScore,
    }

    // Persist decision note to vault (best-effort — never fails the decision)
    try {
      const { path, content } = renderDecisionNote(result, context)
      await writeFile(
        path,
        content,
        `feat: CIO decision ${decision.toUpperCase()} ${context.trade.symbol} (score ${avgScore.toFixed(0)})`,
        'CIODecisionEngine',
      )
      console.log(`[CIO] Vault note written: ${path}`)
    } catch (err) {
      console.warn('[CIO] Vault write skipped:', err instanceof Error ? err.message : err)
    }

    return result
  }

  /**
   * Pipeline orchestrator — runs all 9 stages for a single Opportunity and
   * returns a typed Decision. Designed to be called from the strategy executor
   * or the copy-trade worker.
   *
   * Blocking rules (in priority order):
   *   1. risk.veto → block
   *   2. mirofish scenario=bear AND opp.direction=long → reduce_size
   *   3. kronos.skew=bearish AND opp.direction=long AND kronos.pass=false → block
   *   4. redTeam.passed=false → reduce_size
   *   5. otherwise → execute
   */
  async decide(
    opp: import('@/lib/strategies/pipeline-types').Opportunity,
    userId: string,
    supabase: import('@supabase/supabase-js').SupabaseClient,
    cache?: import('@/lib/brokers/BrokerFactory').BrokerCache,
    options?: { paperMode?: boolean }
  ): Promise<import('@/lib/strategies/pipeline-types').Decision> {
    const { strategyRegistry } = await import('@/lib/strategies/all-pipeline-strategies')
    const strat = strategyRegistry.get(opp.strategyKey)

    // ── Profile gate ──────────────────────────────────────────────────────────
    const { loadUserProfile, loadProfileParams, getEffectiveStrategies, getEffectiveParams } =
      await import('@/lib/strategies/profile-params')
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const db = supabase as any
    const userProfile = await loadUserProfile(db, userId)
    const profileBase = await loadProfileParams(db, userProfile.profileKey)
    const effectiveParams = getEffectiveParams(profileBase, userProfile)
    const effectiveStrategies = getEffectiveStrategies(userProfile)

    if (!effectiveStrategies.has(opp.strategyKey as import('@/lib/strategies/strategy-registry').StrategyKey)) {
      const decision = { action: 'block' as const, reason: `strategy ${opp.strategyKey} not enabled for profile ${userProfile.profileKey}` }
      return decision
    }

    // ── Gate 0 — cost floor. Enforced HERE so runRedTeam() overrides cannot
    // bypass it: an edge below 2× the venue round trip is blocked outright
    // (never reduce_size — a smaller negative-net trade is still negative).
    const { edgeClearsCosts } = await import('@/lib/costs/transaction-costs')
    const { loadCostOverrides, effectiveOneWayCostBps } = await import('@/lib/costs/cost-overrides')
    const overrides = await loadCostOverrides(supabase)
    const measured = overrides[opp.assetClass] != null
      ? effectiveOneWayCostBps(opp.assetClass, overrides)
      : undefined
    const cost = edgeClearsCosts(Math.abs(opp.expectedReturn), opp.assetClass, measured)
    if (!cost.clears) {
      const decision = {
        action: 'block' as const,
        reason: `edge_below_cost_floor: gross=${cost.grossBps}bps < 2× round-trip ${cost.costBps}bps (net=${cost.netBps}bps, venue=${opp.assetClass})`,
      }
      await strat.logAudit(opp, decision, {
        mirofish: null,
        kronos: null,
        redTeam: { passed: false, score: 0, reason: decision.reason },
        risk: { veto: true, kellyFraction: 0, reason: decision.reason },
      }, supabase, userId)
      return decision
    }

    const edge     = await strat.classifyEdge(opp)
    const mirofish = await strat.runMiroFishConfluence(opp, userId, supabase)
    const kronos   = await strat.runKronosConfluence(opp, userId, supabase)
    const redTeam  = await strat.runRedTeam(opp)
    const risk     = await strat.runRiskCheck(opp, userId, supabase)

    const verdicts: import('@/lib/strategies/pipeline-types').AllVerdicts = { mirofish, kronos, redTeam, risk }

    // Gate 1 — risk veto
    if (risk.veto) {
      const decision = { action: 'block' as const, reason: risk.reason ?? 'risk veto' }
      await strat.logAudit(opp, decision, verdicts, supabase, userId)
      return decision
    }

    // Gate 1.5 — order book imbalance pre-entry confirmation (fail-open: neutral passes)
    if ((strat.config.orderBookImbalance ?? 'skip') === 'pre-entry-confirm') {
      const imbalance = await strat.runOrderBookImbalanceCheck(opp, userId, supabase)
      if (imbalance && imbalance.signal !== 'neutral') {
        const opposes =
          (opp.direction === 'long'  && imbalance.signal === 'bear') ||
          (opp.direction === 'short' && imbalance.signal === 'bull')
        if (opposes) {
          const size = await strat.sizePosition(opp, verdicts, userId, supabase)
          const decision = {
            action: 'reduce_size' as const,
            reason: `order book imbalance opposes ${opp.direction} (${imbalance.signal}, ratio=${imbalance.ratio.toFixed(2)})`,
            size,
          }
          await strat.logAudit(opp, decision, verdicts, supabase, userId)
          return decision
        }
      }
    }

    // Gate 2 — MiroFish bear opposes long
    if (mirofish?.scenario === 'bear' && opp.direction === 'long') {
      const size = await strat.sizePosition(opp, verdicts, userId, supabase)
      const decision = { action: 'reduce_size' as const, reason: 'mirofish bear scenario', size }
      await strat.logAudit(opp, decision, verdicts, supabase, userId)
      return decision
    }

    // Gate 3 — Kronos blocks
    if (kronos && !kronos.pass && opp.direction === 'long') {
      const decision = { action: 'block' as const, reason: `kronos contradicts: ${kronos.reason}` }
      await strat.logAudit(opp, decision, verdicts, supabase, userId)
      return decision
    }

    // Gate 4 — red team
    if (!redTeam.passed) {
      // A cost-floor failure from an overridden runRedTeam is a hard block —
      // reducing the size of a negative-net-edge trade doesn't make it positive.
      if (redTeam.reason?.includes('edge_below_cost_floor')) {
        const decision = { action: 'block' as const, reason: redTeam.reason }
        await strat.logAudit(opp, decision, verdicts, supabase, userId)
        return decision
      }
      const size = await strat.sizePosition(opp, verdicts, userId, supabase)
      const decision = { action: 'reduce_size' as const, reason: redTeam.reason ?? 'red team score low', size }
      await strat.logAudit(opp, decision, verdicts, supabase, userId)
      return decision
    }

    // Confluence boost/penalty: registered signals from other strategies
    const { confluenceRegistry } = await import('@/lib/strategies/confluence-registry')
    const cons = confluenceRegistry.consensus(opp.symbol)
    let confluenceMultiplier = 1.0
    const cThresh = effectiveParams.confluenceThreshold
    if (cons.direction === opp.direction) {
      if (effectiveParams.confluenceStrengthOverride !== null) {
        confluenceMultiplier = cons.agreementCount >= cThresh
          ? effectiveParams.confluenceStrengthOverride : 1.0
      } else {
        if (cons.agreementCount >= cThresh + 1) confluenceMultiplier = 1.5
        else if (cons.agreementCount >= cThresh) confluenceMultiplier = 1.25
      }
    }
    if (cons.disagreementCount >= 1) confluenceMultiplier *= 0.5

    // T4.1 — Adaptive sizing via rolling Brier score
    const { getRollingBrier } = await import('@/lib/learning/rolling-brier')
    const brierResult = await getRollingBrier(supabase, opp.strategyKey, 30)
    const brierMultiplier = brierResult?.sizingMultiplier ?? 1.0

    // T4.5 — Anti-correlation hedge: dynamically size tail_risk_hedging
    let tailHedgeOverride: number | null = null
    if (opp.strategyKey === 'tail_risk_hedging') {
      const { data: openPositions } = await supabase
        .from('user_copied_positions')
        .select('size_fraction, strategy_key')
        .eq('user_id', userId)
        .eq('status', 'open')
      const positions = (openPositions ?? []) as Array<{ size_fraction: number; strategy_key: string }>
      const totalDirectionalDelta = positions
        .filter(p => p.strategy_key !== 'tail_risk_hedging')
        .reduce((s, p) => s + (p.size_fraction ?? 0), 0)
      tailHedgeOverride = Math.min(0.15, 0.02 + totalDirectionalDelta * 0.06)
    }

    // Execute with confluence + brier adjusted size
    const rawSize = await strat.sizePosition(opp, verdicts, userId, supabase)

    let adjustedFraction = rawSize.fraction * confluenceMultiplier * brierMultiplier
    let adjustedNotional  = rawSize.notionalUsd * confluenceMultiplier * brierMultiplier

    if (tailHedgeOverride !== null) {
      const portfolio = rawSize.notionalUsd / Math.max(rawSize.fraction, 0.001)
      adjustedFraction = tailHedgeOverride
      adjustedNotional = tailHedgeOverride * portfolio
    }

    // Apply regime haircut from detectWithConfluence metadata; when the
    // detector didn't compute one, consume the ALLOCATOR's regime state
    // directly (W-audit residue 3 — regime-conditional weights now shape
    // live capital allocation, not just the display API). Fail-open to 1.0
    // when regime_state is empty/unreadable.
    let regimeHaircut = (opp.metadata?.regimeHaircut as number | undefined) ?? 1.0
    let allocatorRegime: string | null = null
    if (opp.metadata?.regimeHaircut == null) {
      try {
        const { regimeCapitalMultiplier } = await import('@/lib/regime/allocator')
        const { data: rs } = await supabase
          .from('regime_state')
          .select('regime')
          .order('as_of', { ascending: false })
          .limit(1)
        allocatorRegime = ((rs ?? [])[0]?.regime as string | undefined) ?? null
        regimeHaircut = regimeCapitalMultiplier(allocatorRegime)
      } catch { regimeHaircut = 1.0 }
    }
    adjustedFraction *= regimeHaircut
    adjustedNotional *= regimeHaircut

    // T4.4 — Correlation-aware sizing caps against the open STRATEGY book
    // (paper strategy + copied positions, each with its own asset class; Core
    // and Safety fund positions excluded — lib/risk/correlation-aware-sizing.ts).
    const { applyCorrelationCaps, loadCorrelationBook } = await import('@/lib/risk/correlation-aware-sizing')
    const portfolioUsd = rawSize.fraction > 0 ? rawSize.notionalUsd / rawSize.fraction : 10_000
    const currentBook = await loadCorrelationBook(supabase, userId).catch(() => [])
    const corr = applyCorrelationCaps(
      opp.strategyKey,
      strat.assetClass,
      adjustedNotional,
      portfolioUsd,
      currentBook
    )

    // Apply profile position cap
    const profileCapPct = effectiveParams.positionCapPct
    const profileCapped = corr.notionalUsd / portfolioUsd > profileCapPct
    const profileCappedNotional = profileCapped ? profileCapPct * portfolioUsd : corr.notionalUsd

    const rationale = [
      rawSize.rationale,
      confluenceMultiplier !== 1.0 ? `confluence x${confluenceMultiplier.toFixed(2)}` : null,
      brierMultiplier !== 1.0 ? `brier x${brierMultiplier.toFixed(2)} (score=${brierResult?.brierScore.toFixed(3)})` : null,
      tailHedgeOverride !== null ? `hedge override ${(tailHedgeOverride * 100).toFixed(1)}%` : null,
      regimeHaircut < 1.0
        ? `regime haircut ${(regimeHaircut * 100).toFixed(0)}%${allocatorRegime ? ` (${allocatorRegime})` : ''}`
        : null,
      corr.capApplied ? `${corr.capApplied} cap applied` : null,
      profileCapped ? `profile cap ${(profileCapPct * 100).toFixed(0)}%` : null,
    ].filter(Boolean).join(' | ')

    const size: import('@/lib/strategies/pipeline-types').PositionSize = {
      ...rawSize,
      fraction:    portfolioUsd > 0 ? profileCappedNotional / portfolioUsd : 0,
      notionalUsd: profileCappedNotional,
      rationale,
      stopLossMultiplier: effectiveParams.stopLossMultiplier,
    }

    const decision: import('@/lib/strategies/pipeline-types').Decision = { action: 'execute', size }
    await strat.logAudit(opp, decision, verdicts, supabase, userId)
    // In paper mode the caller (PaperTradeRunner) handles the fill — skip real broker.
    // Otherwise AWAIT execution: fire-and-forget swallowed broker failures and
    // let decide() report 'execute' for trades that never happened.
    if (!options?.paperMode) {
      try {
        decision.execution = await strat.execute(opp, size, userId, supabase, cache)
        if (decision.execution.status === 'failed') {
          console.error(`[CIO] execute failed for ${opp.symbol}: ${decision.execution.error ?? 'unknown broker error'}`)
        }
      } catch (err) {
        console.error(`[CIO] execute threw for ${opp.symbol}:`, err)
        decision.execution = { status: 'failed', broker: 'unknown', error: err instanceof Error ? err.message : String(err) }
      }
    }
    return decision

    void edge  // referenced for audit trail completeness
  }
}

function buildSeedContent(context: TradeContext): string {
  const { trade, user } = context
  return `
Trade Signal: ${trade.trader_name} is making a ${trade.action} order on ${trade.symbol} (${trade.asset_class}) worth $${trade.notional_value.toLocaleString()}.
Trader Track Record: ${trade.trader_return_pct}% 30-day return, ${trade.trader_win_rate}% win rate.
Investor Net Worth: $${user.total_net_worth.toLocaleString()}.
Risk Profile: ${user.risk_profile ?? 'moderate'}.
Portfolio Holdings: ${user.portfolio.map(a => `${a.name}: $${a.current_value.toLocaleString()}`).join(', ')}.
  `.trim()
}
