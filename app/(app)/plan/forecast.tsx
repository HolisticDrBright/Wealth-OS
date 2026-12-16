'use client'
import { useState } from 'react'
import { runPlanningMonteCarlo, type PlanningInput, type PlanningResult } from '@/lib/planning/monte-carlo'
const labels=['Age now','Retire at','Plan through age','Investments ($)','Annual saving ($)','Annual retirement withdrawals ($)','Annual tax drag (%)','Inflation (%)','One-time cost now ($)','Additional annual saving ($)']
export function Forecast({prices}:{prices:number[]}){
  const [result,set]=useState<PlanningResult[]>([])
  const [error,warn]=useState('')
  const ready=prices.length>=60&&prices.every(n=>Number.isFinite(n)&&n> -1)
  return <details className="space-y-4 rounded-2xl border border-line-strong p-5">
    <summary className="cursor-pointer font-semibold">Retirement stress test</summary>
    {!ready?<p>At least 60 monthly market returns are needed. Use Scenarios above for a fixed-rate comparison.</p>:<>
      <p>Compare your current plan with a purchase today and higher future saving. Enter zero for any change you want to exclude. Use today&apos;s dollars.</p>
      <form className="grid gap-3 sm:grid-cols-2" onChange={()=>{set([]);warn('')}} onSubmit={e=>{
        e.preventDefault()
        const d=new FormData(e.currentTarget)
        const [age,retire,horizon,assets,saving,spend,drag,inflation,cost,extra]=labels.map((_,i)=>Number(d.get(String(i))))
        if(age<18||retire<=age||horizon<=retire||horizon>110||cost>assets||spend<=0||inflation>30||drag>30){warn('Check ages, spending, rates and available investments.');return}
        const input:PlanningInput={currentAge:age,retireAge:retire,horizonAge:horizon,marketBucketUsd:assets,sleeveUsd:0,
          annualSavingsUsd:saving,incomeStability:d.get('income') as PlanningInput['incomeStability'],
          annualRetirementSpendUsd:spend,taxDragRate:drag/100,paths:1000,seed:17,
          marketMonthlyReturns:prices.map(n=>(1+n)/(1+inflation/100)**(1/12)-1)}
        set([runPlanningMonteCarlo(input),runPlanningMonteCarlo({...input,marketBucketUsd:assets-cost,annualSavingsUsd:saving+extra})])
      }}>
      {labels.map((name,i)=><label key={name}>{name}<input name={String(i)} required type="number" step={i<3?1:0.01} min={0} max={1e12} className="mt-1 w-full rounded-lg border border-line-strong bg-transparent p-3"/></label>)}
      <label>Income pattern<select name="income" className="block w-full rounded-lg bg-slate-900 p-3"><option value="stable_w2">Steady</option><option value="variable">Variable</option><option value="self_employed">Self-employed</option></select></label>
      <button className="rounded-xl bg-teal-200 px-4 py-3 text-slate-950">Compare 1,000 paths</button>
      </form>
      <div role="status">{error}{result.map((r,i)=><p key={i}>{i?'Adjusted':'Current'} · {r.goalProbabilityPct}% of simulated paths covered withdrawals · median funding ratio {r.fundedRatioP50}×</p>)}</div>
      <p className="text-xs text-text-1">Uses resampled 12-month blocks of S&amp;P 500 price changes, excluding dividends, and modeled income shocks. Assumes the entire balance tracks this proxy. Ignores benefits, fees and individual holdings. Simulated frequencies are sensitive to assumptions.</p>
    </>}
  </details>
}
