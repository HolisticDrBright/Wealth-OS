'use client'

import { statement } from '@/lib/wealth/statement'
import { useState } from 'react'
import { evaluateSeries, saleScenario, allocate, performance, project, type summarize } from '@/lib/wealth/plan'

const money = (n:number|null) => n==null ? 'Unavailable' : n.toLocaleString('en-US',{style:'currency',currency:'USD'})
const panel='rounded-2xl border border-line-strong bg-white/[.03] p-5 space-y-4 print:border-black/20'
const grid='grid gap-4 sm:grid-cols-2'
const input='mt-1 w-full rounded-xl border border-white/20 bg-transparent p-3 text-base tabular-nums focus:border-teal-300'
const choices=['Household','Business']
const tabs=['Cash plan','Tax reserve','Scenarios','Performance']
export function Plan({report,month}:{report:ReturnType<typeof summarize>,month:string}) {
  const [scope,change]=useState(0)
  const [tab,select]=useState(0)
  const [form,set]=useState<Record<string,string>>({})
  const key=(id:string)=>scope+'_'+id
  const val=(id:string)=>form[key(id)]?.trim()?Number(form[key(id)]):NaN
  const put=(id:string,value:string)=>set(old=>({...old,[key(id)]:value}))
  const field=(id:string,label:string,min=0,max=1e12)=><label className="block text-sm" key={id}>{label}
    <input type="number" step="any" min={min} max={max} className={input} value={form[key(id)]??''} onChange={e=>put(id,e.target.value)} />
  </label>
  const ok=(...ids:string[])=>ids.every(id=>Number.isFinite(val(id))&&val(id)>=0&&val(id)<=1e12)
  const line=(name:string,n:number|null)=><div key={name} className="flex flex-wrap justify-between gap-2 border-b border-line-strong pb-2"><span>{name}</span><strong className="tabular-nums">{money(n)}</strong></div>
  const pill=(active:boolean)=>'min-h-11 rounded-xl px-4 py-2 text-sm '+(active?'bg-teal-200 text-slate-950':'border border-white/15')
  const tax=ok('federal','state','paid','held')?Math.max(0,val('federal')+val('state')-val('paid')-val('held')):null
  const plan=allocate(val('cash'),['bills','buffer','reserve'].map(val),['debt','goals','core'].map(val))
  const future=(extra:number,shock:number)=>ok('start','monthly','years')?project(val('start'),val('monthly')+extra,val('years'),val('rate'),shock):null
  const result=performance(...(['opening','closing','added','removed','index'].map(val) as [number,number,number,number,number]))
  const evidence=statement(form[key('statement')]??'')
  const series=evaluateSeries(form[key('returns')]??'')
  const sale=(id:string)=>saleScenario(val('sale'),val('basis'),val('cost'),val(id))
  const compare=(a:number|null,b:number|null,label:string)=>{
    if(a===null||b===null||!Number.isFinite(a)||!Number.isFinite(b))return null
    const max=Math.max(a,b,1)
    return <div className="space-y-2 rounded-xl border border-line-strong p-4">
      <p>{label}</p>
      {[a,b].map((v,i)=><div key={i} className="flex items-center gap-3 text-sm">
        <span>{i?'B':'A'}</span><div className="flex-1 rounded bg-fill"><div className={i?'h-2 rounded bg-teal-500':'h-2 rounded bg-sky-500'} style={{width:100*v/max+'%'}}/></div><span>{money(v)}</span>
      </div>)}
      <p>Difference (B minus A) {money(b-a)}</p>
    </div>
  }
  return <>
    <header className="space-y-2"><p className="text-xs uppercase tracking-widest text-teal-300">Monthly review · {month}</p>
      <h1 className="text-3xl font-semibold">Your money plan</h1>
      <p className="text-sm text-text-1">Recorded accounts combined. Confirm balances and missing accounts before acting. Missing or incomplete queries show as unavailable.</p>
    </header>
    <div className={grid}>
      <article className={panel}><h2>Recorded holdings</h2>{line('Assets before liabilities',report.assets)}{line('Cash recorded',report.cash)}
        {report.largest&&<p className="text-sm text-amber-200">{report.largest.name} represents {report.largest.pct.toFixed(1)}% of positive stock, bond and crypto balances. Check underlying fund overlap.</p>}</article>
      <article className={panel}><h2>Last complete month</h2>{line('Income',report.flow?.income??null)}{line('Expenses',report.flow?.expenses??null)}{line('Net cash flow',report.flow?.net??null)}</article>
    </div>
    <details className={panel}><summary className="cursor-pointer">Repeated expenses · {report.review.length} to review</summary>
      <p className="text-sm">Matching names and amounts over three completed months. Verify each charge before treating it as a duplicate or subscription. No savings counted.</p>
      {report.review.map((r,i)=><div key={i}>{line(r.name+' · '+r.count+' payments in '+r.months+' month(s)',r.amount)}</div>)}</details>
    <section className={panel}>
      <div className="flex flex-wrap gap-2">{choices.map((c,i)=><button key={c} aria-pressed={scope===i} className={pill(scope===i)} onClick={()=>change(i)}>{c}</button>)}</div>
      <p className="text-sm text-text-1">Separate what-if worksheets. Enter dollars for {choices[scope].toLowerCase()} only. Inputs clear when you leave. No transfers or trades. Enter 0 where appropriate.</p>
      <div className="flex flex-wrap gap-2">{tabs.map((c,i)=><button key={c} aria-pressed={tab===i} className={pill(tab===i)} onClick={()=>select(i)}>{c}</button>)}</div>
      {tab===0&&<>
        <h2 className="text-xl font-semibold">What can you commit this month?</h2>
        <p>Use cleared cash. Exclude funds already set aside for taxes. Keep the categories below separate.</p>
        <div className={grid}>{field('cash','Available cash')}{field('bills','Upcoming bills')}{field('buffer',scope?'Operating reserve':'Emergency reserve')}{field('reserve','Additional tax reserve')}{field('debt','Extra debt payment')}{field('goals','Savings goal')}{field('core','Planned core investment')}</div>
        {plan?<div aria-live="polite" className="rounded-xl bg-teal-300/10 p-4 space-y-3">
          {plan.gap>0?<>{line('Reserve shortfall',plan.gap)}<p>Pause new investments and review obligations.</p></>:<>
          {line('1 · Debt payment',plan.assigned[0])}{line('2 · Goal contribution',plan.assigned[1])}{line('3 · Core investment',plan.assigned[2])}{line('Unassigned cash',plan.remaining)}
          {plan.assigned.some((n,i)=>n+0.005<val(['debt','goals','core'][i]))&&<p>Cash runs out before all planned amounts are covered.</p>}</>}
        </div>:<p>Complete all seven amounts to check coverage.</p>}
        <details className="space-y-3"><summary className="cursor-pointer">Compare cash yields</summary>
          <div className={grid}>{field('balance','Eligible balance')}{field('apy','Current APY (%)',0,100)}{field('newApy','Alternative APY (%)',0,100)}{field('fees','Additional annual fees')}</div>
          {line('One-year difference before tax',ok('balance','apy','newApy','fees')&&Math.max(val('apy'),val('newApy'))<=100?val('balance')*(val('newApy')-val('apy'))/100-val('fees'):null)}
          <p>Assumes constant yields and balance. Verify liquidity, coverage and withdrawal terms.</p>
        </details>
      </>}
      {tab===1&&<>
        <h2 className="text-xl font-semibold">Fund your tax estimate</h2>
        <p>Use estimates for the same tax year before payments. Include each liability once, especially for pass-through businesses.</p>
        <div className={grid}>{field('federal','Estimated federal liability')}{field('state','State and local liability')}{field('paid','Withholding and payments')}{field('held','Cash already earmarked')}</div>
        {line('Additional reserve needed',tax)}
        {tax!==null&&<button className={pill(true)} onClick={()=>{put('reserve',tax.toFixed(2));select(0)}}>Use in cash plan</button>}
        <p className="text-sm">This worksheet reconciles your estimates. It does not calculate filing liability or quarterly safe harbors.</p>
        <details className="space-y-3"><summary className="cursor-pointer">Compare two taxable sale scenarios</summary>
          <p>Hold the price fixed to isolate the effect of two assumed combined tax rates. Use verified lot basis. No credit for losses, exemptions or offsets.</p>
          <div className={grid}>{field('sale','Gross proceeds')}{field('basis','Adjusted basis')}{field('cost','Selling fees')}{field('rateA','Rate A (%)',0,100)}{field('rateB','Rate B (%)',0,100)}</div>
          {compare(sale('rateA')?.tax??null,sale('rateB')?.tax??null,'Estimated tax by scenario')}
          {line('Gain or loss',sale('rateA')?.gain??null)}
          {['A','B'].map(id=><div key={id}>{line('Estimated tax '+id,sale('rate'+id)?.tax??null)}{line('After-tax proceeds '+id,sale('rate'+id)?.net??null)}</div>)}
          <p>Price changes and wash-sale rules may change the result. Review with your CPA.</p>
        </details>
      </>}
      {tab===2&&<>
        <h2 className="text-xl font-semibold">Compare long-term outcomes</h2>
        <div className={grid}>{field('start','Starting investments')}{field('monthly','Monthly contributions')}{field('years','Whole years',1,60)}{field('rate','Annual return assumption (%)',-99.99,100)}{field('extra','Extra per month')}{field('shock','Immediate decline (%)',0,100)}</div>
        {compare(future(0,0),ok('extra')?future(val('extra'),0):null,'Projected wealth · A base case · B extra contributions')}
        {line('Base case',future(0,0))}{line('With extra contributions',ok('extra')?future(val('extra'),0):null)}{line('After immediate decline, base contributions',future(0,val('shock')))}
        <p className="text-sm">Illustrative nominal balances using constant returns and month-end deposits. Excludes taxes, fees and inflation. No probability is implied.</p>
      </>}
      {tab===3&&<>
        <h2 className="text-xl font-semibold">Check a brokerage statement</h2>
        <details className="space-y-3">
          <summary className="cursor-pointer">Review consecutive monthly statements</summary>
          <p>Use one account, earliest month first. Use balances including cash and net of costs. Paste only these columns, including the header. Never combine simulated and funded accounts.</p>
          <code className="block break-all text-sm">month,opening,closing,deposits,withdrawals,benchmark_pct</code>
          <label className="block">Monthly CSV<textarea className={input} maxLength={60000} rows={4} value={form[key('statement')]??''} onChange={e=>put('statement',e.target.value)} /></label>
          {evidence?<div className="space-y-2" role="status">
            <p>{evidence.months} consecutive months · user-supplied figures, unverified</p>
            {line('Starting value',evidence.opening)}{line('Net deposits',evidence.flows)}{line('Gain after transfers',evidence.gains)}{line('Closing value',evidence.closing)}
            {evidence.drawdown==null?<p>External flows prevent comparison without dated valuations.</p>:<>
              {line('Difference from compounded benchmark',evidence.excess)}<p>Worst month-end drawdown {evidence.drawdown.toFixed(2)}%</p></>}
          </div>:<p>Use YYYY-MM and plain numbers. Each opening balance must match the previous close.</p>}
        </details>
        <p>Use one account and one period. Include cash in both balances and use a comparable total-return benchmark for the same dates.</p>
        <div className={grid}>{field('opening','Opening balance')}{field('closing','Closing balance')}{field('added','External deposits')}{field('removed','External withdrawals')}{field('index','Benchmark return (%)',-100)}</div>
        {line('Gain after removing transfers',result?.gain??null)}{line('Gain above benchmark',result?.excess??null)}
        {result&&result.excess==null&&<p>Benchmark comparison withheld. Cash flows require dated valuations to compare fairly.</p>}
        <p>Includes fees reflected in the balance. No attribution to AI or estimated tax savings.</p>
        <details className="space-y-3"><summary className="cursor-pointer">Compare monthly returns</summary>
          <label className="block">Enter monthly returns after costs and benchmark returns in percent, earliest first. One pair per line, at least two months.
          <textarea className={input} rows={4} placeholder="1.5, 1.2" value={form[key('returns')]??''} onChange={e=>put('returns',e.target.value)}/></label>
          {series?<p>Compounded return {series.total.toFixed(2)}% · difference {series.relative.toFixed(2)} percentage points · worst month-end drawdown {series.drawdown.toFixed(2)}% · ahead in {series.wins} of {series.months} months.</p>:<p>Enter matching monthly pairs with no gaps. Use returns adjusted for cash flows.</p>}
        </details>
      </>}
      <div className="flex flex-wrap gap-3 print:hidden"><button className={pill(true)} onClick={()=>window.print()}>Print review</button><button className={pill(false)} onClick={()=>set({})}>Clear both worksheets</button></div>
    </section>
  </>
}
