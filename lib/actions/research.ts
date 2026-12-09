'use server'

/**
 * Research gates (paper review) — web server actions. Reading is the
 * person's session (trials are readable by signed-in users); "run now" uses
 * the service role because only it may write trial results. Pro mode only.
 * Research never trades, sizes or promotes anything.
 */

import { revalidatePath } from 'next/cache'
import { createClient } from '@/lib/supabase/server'
import { getUiMode } from '@/lib/actions/ui-prefs'
import { researchReport, type ResearchReport, type ReportTrialRow } from '@/lib/research/research-report'
import { RESEARCH_CRON_BUDGET_MS } from '@/lib/config/product-defaults'

function isResearchOperator(user: { email?: string; email_confirmed_at?: string }): boolean {
  const email = user.email?.trim().toLowerCase()
  const operators = (process.env.ADMIN_EMAILS ?? '').split(',').map(value => value.trim().toLowerCase())
  return !!(email && user.email_confirmed_at && operators.includes(email))
}

export async function getResearchReport(): Promise<{ available: boolean; report: ResearchReport | null; canRun: boolean }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { available: false, report: null, canRun: false }
  const { data, error } = await supabase
    .from('strategy_trials')
    .select('fingerprint, strategy_id, universe, source, combos, verdict, failed_gate, reason, gates, progress, tested_at, updated_at')
    .order('updated_at', { ascending: false })
    .limit(2000)
  if (error) return { available: false, report: null, canRun: false }
  return { available: true, report: researchReport((data ?? []) as ReportTrialRow[]), canRun: isResearchOperator(user) }
}

export async function runResearchNowAction(): Promise<{ ok: boolean; message: string }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { ok: false, message: 'not signed in' }
  if (!isResearchOperator(user)) return { ok: false, message: 'Research runs require operator access.' }
  if ((await getUiMode()) !== 'pro') return { ok: false, message: 'research runs are a pro-mode tool' }
  try {
    const { createAdminClient } = await import('@/lib/supabase/admin')
    const { runResearchValidation } = await import('@/lib/research/validation-runner')
    const r = await runResearchValidation(createAdminClient(), { budgetMs: RESEARCH_CRON_BUDGET_MS })
    revalidatePath('/strategies/research')
    if (r.note) return { ok: false, message: r.note }
    if (r.idle && !r.steps.length) return { ok: true, message: 'Nothing waiting — every idea has a verdict.' }
    return {
      ok: true,
      message: r.steps.map(s => `${s.strategyId}: ${s.verdict}${s.failedGate ? ` (${s.failedGate})` : ''}`).join('; ') || 'Saved progress.',
    }
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : 'run failed' }
  }
}
