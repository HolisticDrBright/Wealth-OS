export const dynamic = 'force-dynamic'

import { DecisionReview } from '@/components/wealth/DecisionReview'
import { PositionBudget } from '@/components/wealth/PositionBudget'
import { redirect } from 'next/navigation'
import { Topbar } from '@/components/layout/topbar'
import { Badge } from '@/components/ui/badge'
import { DashboardClient } from './dashboard-client'
import { BriefPanel } from '@/components/wealth/BriefPanel'
import { getCommandCenterData } from '@/lib/actions/command-center'
import { getWealthBrief } from '@/lib/actions/wealth-brief'
import { isOnboarded } from '@/lib/actions/onboarding'
import { getUiMode } from '@/lib/actions/ui-prefs'
import { SimpleDashboard } from './simple-dashboard'

const REGIME_BADGE: Record<
  string,
  { label: string; variant: 'default' | 'success' | 'warning' | 'danger' | 'info' }
> = {
  RISK_ON: { label: 'Risk On', variant: 'success' },
  NEUTRAL: { label: 'Neutral', variant: 'default' },
  RISK_OFF: { label: 'Risk Off', variant: 'warning' },
  CRISIS: { label: 'Crisis', variant: 'danger' },
}

export default async function DashboardPage() {
  // Goal-first onboarding gate: first-time users set a goal + risk profile
  // before they ever see the dashboard.
  if (!(await isOnboarded())) redirect('/onboarding/risk-profile')

  // Simple mode (Phase 3.2): exactly four things. The 15-panel Command
  // Center below is untouched and renders in pro mode.
  if ((await getUiMode()) === 'simple') {
    return (
      <div>
        <Topbar title="Home" subtitle="Your money, in plain English" />
        <SimpleDashboard />
        <PositionBudget />
        <div className="mx-5 my-4"><DecisionReview /></div>
      </div>
    )
  }

  const [data, brief] = await Promise.all([
    getCommandCenterData(),
    getWealthBrief().catch(() => null),
  ])
  const badge = REGIME_BADGE[data.regime.regime] ?? REGIME_BADGE.NEUTRAL

  return (
    <div>
      <Topbar
        title="Command Center"
        subtitle="What to do with capital today — and why"
        badge={<Badge variant={badge.variant}>{badge.label}</Badge>}
      />
      {brief && <div className="px-6 pt-4"><BriefPanel brief={brief} /></div>}
      <PositionBudget />
        <div className="mx-5 my-4"><DecisionReview /></div>
      <DashboardClient data={data} />
    </div>
  )
}
