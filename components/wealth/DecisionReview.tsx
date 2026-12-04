import Link from 'next/link'
import { createClient } from '@/lib/supabase/server'

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })

function sinceWeek() {
  return new Date(Date.now() - 7 * 86400000).toISOString()
}

type Outcome = { id: string; symbol: string; strategy: string; date: string; entry: number; exit: number; passed: boolean; reason: string }

function outcome(record: Outcome) {
  return 1000 * (record.exit / record.entry - 1)
}

export async function DecisionReview() {
  const db = await createClient()
  const { data: { user } } = await db.auth.getUser()
  if (!user) return null
  const start = sinceWeek()
  const [paper, shadow] = await Promise.all([
    db.from('paper_positions').select('id,symbol,strategy_key,entry_price,exit_price,closed_at,exit_reason')
      .eq('user_id', user.id).eq('direction', 'long').eq('asset_class', 'stocks')
      .gte('closed_at', start).order('closed_at', { ascending: false }).limit(501),
    db.from('shadow_positions').select('id,symbol,strategy_key,would_have_price,exit_price,resolved_at,skip_reason')
      .eq('user_id', user.id).eq('direction', 'long').eq('asset_class', 'stocks')
      .gte('resolved_at', start).order('resolved_at', { ascending: false }).limit(501),
  ])
  if (paper.error || shadow.error || paper.data.length > 500 || shadow.data.length > 500) {
    return <p className="p-5">The complete weekly comparison is unavailable.</p>
  }
  const records: Outcome[] = [
    ...paper.data.map(r => ({ id: r.id, symbol: r.symbol, strategy: r.strategy_key, date: r.closed_at, entry: Number(r.entry_price), exit: Number(r.exit_price ?? NaN), passed: false, reason: r.exit_reason })),
    ...shadow.data.map(r => ({ id: r.id, symbol: r.symbol, strategy: r.strategy_key, date: r.resolved_at, entry: Number(r.would_have_price), exit: Number(r.exit_price ?? NaN), passed: true, reason: r.skip_reason })),
  ].filter(r => Number.isFinite(r.entry) && r.entry > 0 && Number.isFinite(r.exit) && r.exit >= 0)
  const passed = records.filter(r => r.passed)
  const baseline = records.reduce((sum, r) => sum + outcome(r), 0)
  const difference = passed.reduce((sum, r) => sum - outcome(r), 0)
  const ranked = [...passed].sort((a, b) => outcome(a) - outcome(b))

  return (
    <section className="rounded-xl border border-line-strong p-5">
      <h2 className="text-xl font-semibold">Weekly decision review</h2>
      <p className="mt-1 text-sm text-text-1">Long stock signals with recorded exits in the past seven days. Each signal gets $1,000 at its recorded entry. A pass holds cash at zero return. No additional costs are applied. These are illustrative paper outcomes across tracked signals.</p>
      {records.length === 0 ? <p className="mt-4">No eligible decisions have settled this week.</p> : <>
        <dl className="my-4 grid gap-4 sm:grid-cols-3">
          {([['Take every signal', baseline], ['Honor recorded passes', baseline + difference], ['Effect of passing', difference]] as const).map(([label, value]) =>
            <div key={label}><dt className="text-sm text-text-1">{label}</dt><dd className="text-xl">{usd.format(value)}</dd></div>)}
        </dl>
        <p>{records.length - passed.length} taken · {passed.length} passed. The comparison measures selection only. Position sizing and untracked signals are excluded.</p>
        {ranked.length > 0 && <p className="mt-2">Largest effect from passing: {(() => {
          const first = ranked[0], last = ranked[ranked.length - 1]
          const pick = Math.abs(outcome(first)) >= Math.abs(outcome(last)) ? first : last
          return `${pick.symbol}, ${usd.format(-outcome(pick))} relative to taking the signal.`
        })()}</p>}
        <details className="mt-3"><summary className="cursor-pointer">Inspect the underlying decisions</summary>
          <ul className="mt-3 space-y-2">{records.sort((a, b) => b.date.localeCompare(a.date)).map(r =>
            <li key={r.id}>{r.date.slice(0, 10)} · {r.symbol} · {r.strategy} · {r.passed ? 'Passed' : 'Taken'} · {r.reason || 'Reason unavailable'} · {usd.format(r.entry)} → {usd.format(r.exit)} · signal {usd.format(outcome(r))}</li>
          )}</ul>
        </details>
      </>}
      <Link href="/paper-trading" className="mt-4 inline-block text-accent-cyan">Review open paper positions →</Link>
    </section>
  )
}
