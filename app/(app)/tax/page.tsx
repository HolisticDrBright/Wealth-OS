import { Topbar } from '@/components/layout/topbar'
import TaxClient from './tax-client'
import { TaxLossSummaryCard } from './tax-loss-summary-card'
import { getAssets } from '@/lib/actions/assets'
import { getTransactions } from '@/lib/actions/transactions'
import { getGoals } from '@/lib/actions/goals'
import { getTaxLossSummary } from '@/lib/actions/tax-ledger'
import { getTaxCalendar } from '@/lib/actions/tax-calendar'

export default async function TaxPage() {
  const [assets, transactions, goals, taxLossSummary, calendar] = await Promise.all([
    getAssets(),
    getTransactions(),
    getGoals(),
    getTaxLossSummary(), getTaxCalendar(),
  ])

  const hasData = assets.length > 0 || transactions.length > 0

  return (
    <div>
      <Topbar
        title="AI Tax Advisor"
        subtitle="Personalized tax strategies powered by Claude"
      />
      <TaxLossSummaryCard summary={taxLossSummary} />
      <section className="mx-auto max-w-4xl space-y-3 p-5">
        <h2 className="font-semibold">Upcoming tax reviews</h2>
        {calendar.error ? <p>Calendar unavailable. Verify dates with your tax professional.</p> :
          calendar.entries.filter(e => e.daysAway != null && e.daysAway >= 0).sort((a,b) => a.date.localeCompare(b.date)).slice(0,5).map(e =>
            <details key={e.id}><summary className="cursor-pointer">{e.date} · {e.title}</summary><p>{e.detail}</p></details>)}
        <p className="text-xs text-text-1">{calendar.disclaimer}</p>
      </section>
      {hasData ? <TaxClient assets={assets} transactions={transactions} goals={goals} /> :
        <p className="p-6">No records available. Add assets or check your connection before requesting a tax review.</p>}
    </div>
  )
}
