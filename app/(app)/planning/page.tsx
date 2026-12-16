import { Topbar } from '@/components/layout/topbar'
import { PlanningClient } from './planning-client'
import { getGoals } from '@/lib/actions/goals'
import { getRetirementPlan } from '@/lib/actions/retirement'

export default async function PlanningPage() {
  const [goalsData, retirementPlan] = await Promise.all([
    getGoals(),
    getRetirementPlan(),
  ])
  const goals = goalsData
  const isDemo = false

  return (
    <div>
      <Topbar title="Wealth Planning" subtitle="Goals, projections, and milestones" />
      <PlanningClient
        goals={goals}
        isDemo={isDemo}
        waterfallDefaults={{
          age: retirementPlan?.current_age ?? undefined,
          k401: retirementPlan?.annual_contribution_usd ?? undefined,
        }}
      />
    </div>
  )
}
