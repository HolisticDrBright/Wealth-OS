'use client'

import { PositionBudget } from '@/components/wealth/PositionBudget'
import { Panel } from './Panel'
import { EmptyState } from '@/components/ui/states'
import { OpportunityCard, type OppCardData } from '@/components/opportunities/OpportunityCard'
import { Button } from '@/components/ui/button'
import { Target } from 'lucide-react'
import Link from 'next/link'
import type { OpportunityView } from '@/lib/actions/command-center'

function actionToDirection(action: string | null): OppCardData['direction'] {
  if (!action) return 'neutral'
  const a = action.toLowerCase()
  if (a === 'buy') return 'long'
  if (a === 'sell') return 'short'
  return 'neutral'
}

export function OpportunitiesPanel({ opportunities }: { opportunities: OpportunityView[] }) {
  return (
    <Panel icon={Target} title="Today's Best Opportunities">
      {opportunities.length === 0 ? (
        <EmptyState
          icon={Target}
          title="No opportunities surfaced yet"
          hint="Run the screener on /opportunities to populate fresh ideas."
          action={
            <Link href="/opportunities">
              <Button variant="outline" size="sm">Open screener</Button>
            </Link>
          }
        />
      ) : (
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          {opportunities.map(o => {
            const opp: OppCardData = {
              id: o.id,
              action: o.action ? o.action.toUpperCase() : undefined,
              direction: actionToDirection(o.action),
              symbol: o.symbol ?? undefined,
              title: o.title,
              assetClass: o.assetClass ?? undefined,
              whyNow: o.whyNow ?? undefined,
              expectedEdgePct: undefined,
              // Dashboard ideas are suggestions only — paper-trade, never live.
              tradeability: 'paper_only',
            }
            return <div key={o.id} className="space-y-2">
              <OpportunityCard opp={opp} />
              {o.score != null && Number.isFinite(o.score) && <p className="text-xs text-text-1">Screener score {o.score} · no return estimate</p>}
              {opp.direction === 'long' && <PositionBudget />}
            </div>
          })}
        </div>
      )}
    </Panel>
  )
}
