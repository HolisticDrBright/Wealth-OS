'use client'
import {useState,type ReactNode} from 'react'
import {freedom,lots,market,strategies,type Closed} from '@/lib/wealth/review'
import type {summarize} from '@/lib/wealth/plan'

const usd=(v:number)=>v.toLocaleString('en-US',{style:'currency',currency:'USD'})
const input='block w-full mt-1 p-3 rounded-xl border border-line-strong bg-transparent'
export function Shield({children}:{children:ReactNode}){
 const [hidden,toggle]=useState(false)
 return <>
 <button className="rounded-xl border border-line-strong px-4 py-3 print:hidden" aria-pressed={hidden} onClick={()=>toggle(!hidden)}>{hidden?'Show plan':'Hide plan'}</button>
 <div hidden={hidden} className="space-y-6">{children}</div>
 </>
}
export function Review({report,closed,series,blocked,month}:{report:ReturnType<typeof summarize>;closed:Closed[]|null;series:number[];blocked:boolean;month:string}){
 const [values,set]=useState<Record<string,string>>({cost:'10',shock:'20'})
 const [csv,write]=useState('')
 const [saved,record]=useState<Record<number,string>>({})
 const n=(k:string)=>values[k]?.trim()?Number(values[k]):NaN
 const field=(k:string,label:string)=><label key={k} className="block text-sm">{label}<input className={input} type="number" step="any" value={values[k]??''} onChange={e=>set({...values,[k]:e.target.value})}/></label>
 const lab=closed&&strategies(closed,n('cost'))
 const sp=market(series)
 const sales=lots(csv)
 const twin=(shock:number)=>freedom(n('balance'),n('monthly'),n('spend'),n('withdraw'),n('return'),shock)
 const priority=blocked?'Resolve account or order warnings first.':report.cash==null||!report.flow?'Verify cash balances and last month’s income and expenses.':
 report.flow.net<0?'Review the '+usd(-report.flow.net)+' cash shortfall before adding investments.':
 report.review.length?'Check repeat charges against your statements.':'Review reserves before assigning surplus cash.'
 return <section className="rounded-2xl border border-teal-300/25 bg-gradient-to-br from-teal-500/10 to-transparent p-5 space-y-4 break-words">
 <p className="text-xs tracking-widest uppercase text-teal-200">Daily review · {month} cash flow · Paper mode</p>
 <h2 className="text-xl font-medium">{priority}</h2>
 {report.largest&&<p>{report.largest.name} represents {report.largest.pct.toFixed(1)}% of recorded stocks, bonds and crypto.</p>}
 <p className="text-sm">{sp?'S&P 500 price change '+sp.change.toFixed(1)+'% · Worst drawdown '+sp.drawdown.toFixed(1)+'% across the last 12 available monthly observations. Yahoo Finance series may include a partial month or gaps. Excludes dividends.':'Market history unavailable.'}</p>
 {!!report.review.length&&<details><summary className="cursor-pointer py-3">Check repeat charges</summary>
 <p>Enter actual reductions you verified this month. This worksheet resets on reload.</p>
 {report.review.map((r,i)=><label key={i} className="block my-3">{r.name} · {r.count} × {usd(r.amount)}<input className={input} placeholder="Confirmed reduction ($)" type="number" min="0" step="0.01" value={saved[i]??''} onChange={e=>record({...saved,[i]:e.target.value})}/></label>)}
 <p>Reported savings {Object.values(saved).every(x=>Number.isFinite(+x)&&+x>=0)?usd(Object.values(saved).reduce((a,x)=>a+Number(x),0)):'Check amounts'}</p></details>}
 <details><summary className="cursor-pointer py-3">Compare paper strategies</summary>
 {field('cost','Extra round-trip cost in basis points (10 = 0.1%)')}
 <p className="text-sm py-2">Closed positions only. Extra costs apply once to recorded notional. Results omit open risk and can reflect different capital sizes. No live eligibility.</p>
 {!lab?'Check costs or incomplete records.':!lab.length?'No closed simulations yet.':lab.map(r=><p className="py-2" key={r.name}><strong>{r.name}</strong> · {usd(r.net)} after costs · {r.win}% profitable · {r.count} positions across {r.months} months{r.count<30||r.months<3?' · Limited sample':''}</p>)}
 </details>
 <details><summary className="cursor-pointer py-3">Compare tax lots</summary>
 <label>One alternative per row. Enter proceeds, adjusted basis, fees, assumed tax rate (%) in that order.
 <textarea className={input} placeholder="1000,700,5,25" value={csv} onChange={e=>write(e.target.value)}/></label>
 {sales?sales.map((r,i)=><p key={i}>Lot {i+1} · Gain/loss {usd(r.gain)} · Estimated tax {usd(r.tax)} · Net {usd(r.net)}</p>):csv&&'Check all four fields in each row.'}
 <p className="text-sm">Illustration only. No loss credits, netting or wash-sale adjustments. Confirm holding periods and basis with a tax professional.</p>
 </details>
 <details><summary className="cursor-pointer py-3">Financial independence stress test</summary>
 <div className="grid gap-3 sm:grid-cols-2">{field('balance','Investable assets ($)')}{field('monthly','Monthly additions ($)')}{field('spend','Annual spending including taxes ($)')}{field('withdraw','Assumed annual withdrawal (%)')}{field('return','Annual return after costs and inflation (%)')}{field('shock','Immediate loss (%)')}</div>
 <p className="my-3 text-sm">Today’s dollars. Constant returns and contributions. First year at the target balance only. Portfolio survival is untested.</p>
 {[0,n('shock')].map((loss,i)=>{const r=twin(loss);return <p key={i}>{i?'Stress':'Base'} · {r?usd(r.target)+' target · '+(r.years==null?'Beyond 60 years':r.years+' years'):'Check inputs'}</p>})}
 </details>
 </section>
}