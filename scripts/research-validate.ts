/**
 * Overnight research validation (paper review, Phase B).
 *
 * The app's daily ops job gives validation ~20 seconds a day; the slow
 * permutation tests need minutes per strategy. Run this overnight instead —
 * on your machine or a scheduled cloud session — and it works through the
 * same queue, saving progress as it goes:
 *
 *   npm run research:validate -- --minutes=480
 *
 * Needs NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (read from
 * .env.local by the npm script). Research only: nothing here trades.
 */

import { execSync } from 'node:child_process'
import { createClient } from '@supabase/supabase-js'
import { runResearchValidation } from '@/lib/research/validation-runner'

async function main() {
  const arg = process.argv.find(a => a.startsWith('--minutes='))
  const minutes = Math.max(1, Number(arg?.split('=')[1] ?? 60) || 60)
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) {
    console.error('Set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (e.g. in .env.local).')
    process.exit(1)
  }
  // Stamp results with the commit they were computed by.
  if (!process.env.GIT_COMMIT_SHA) {
    try { process.env.GIT_COMMIT_SHA = execSync('git rev-parse HEAD').toString().trim() } catch { /* not a git checkout */ }
  }
  const supabase = createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } })
  console.log(`Research validation for up to ${minutes} minutes…`)
  const r = await runResearchValidation(supabase, { budgetMs: minutes * 60_000, log: m => console.log(m) })
  console.log(r.idle ? 'Queue empty — every idea has a verdict.' : `Stopped with work left (${r.steps.length} items advanced).`)
  if (r.note) console.log(r.note)
}

main().catch(e => { console.error(e); process.exit(1) })
