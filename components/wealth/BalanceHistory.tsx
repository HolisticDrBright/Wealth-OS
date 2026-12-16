'use client'
import {useState} from 'react'
import {snapshotNetWorth} from '@/lib/actions/networth'
import {useRouter} from 'next/navigation'
import {ChartNoAxesCombined} from 'lucide-react'
type Point={date:string;net_worth:number;total_assets:number;total_liabilities:number}
const usd=(n:number)=>n.toLocaleString('en-US',{style:'currency',currency:'USD',maximumFractionDigits:2})
const month=(s:string)=>new Date(s+'-01T00:00:00Z').toLocaleString('en-US',{month:'short',year:'numeric',timeZone:'UTC'})
const metrics={net_worth:'Net worth',total_assets:'Assets',total_liabilities:'Liabilities'}
export function BalanceHistory({rows}:{rows:Point[]|null}){
 const [key,metric]=useState<keyof typeof metrics>('net_worth')
 const [range,period]=useState(12)
 const [index,pick]=useState<number|null>(null)
 const [msg,tell]=useState('')
 const [busy,wait]=useState(false)
 const router=useRouter()
 const now=new Date().toISOString().slice(0,7)
 const num=(s:string)=>Number(s.slice(0,4))*12+Number(s.slice(5,7))
 const data=(rows??[]).filter(x=>num(now)-num(x.date)<range&&num(x.date)<=num(now))
 const n=data.length
 const i=index===null?n-1:Math.min(index,n-1)
 const values=data.map(x=>x[key])
 const low=Math.min(...values),high=Math.max(...values)
 const x=(j:number)=>n<2?300:600*(num(data[j].date)-num(data[0].date))/(num(data[n-1].date)-num(data[0].date))
 const y=(j:number)=>high===low?75:135-120*(values[j]-low)/(high-low)
 const points=values.map((_,j)=>x(j)+','+y(j)).join(' ')
 const diff=values[i]-values[0]
 const update=rows?.some(p=>p.date===now)
 return <section data-widget="history" className="wo-surface wo-history">
 <div className="flex flex-wrap items-center justify-between gap-2">
 <div className="wo-tabs">{(Object.keys(metrics) as (keyof typeof metrics)[]).map(k=><button key={k} aria-pressed={key===k} onClick={()=>metric(k)}>{metrics[k]}</button>)}</div>
 <div className="wo-tabs">{[6,12,24].map(r=><button key={r} aria-pressed={range===r} onClick={()=>{period(r);pick(null)}}>{r}M</button>)}</div></div>
 {n>0?<><div aria-live="polite" className="mt-5"><strong className="wo-number">{usd(values[i])}</strong><p>{month(data[i].date)} {i>0&&<span className="ml-2">{diff>0?'+':''}{usd(diff)} since {month(data[0].date)}</span>}</p></div>
 {n>1?<><svg role="img" aria-label={metrics[key]+' across '+n+' monthly snapshots'} viewBox="0 0 600 150" preserveAspectRatio="none" className="mt-3 h-36 w-full overflow-visible" onPointerMove={e=>{
 const box=e.currentTarget.getBoundingClientRect(),pos=600*(e.clientX-box.left)/box.width
 pick(values.reduce((best,_,j)=>Math.abs(x(j)-pos)<Math.abs(x(best)-pos)?j:best,0))
 }}>
 <defs><linearGradient id="wo-wash" x2="0" y2="1"><stop stopColor="currentColor" stopOpacity=".3"/><stop offset="1" stopColor="currentColor" stopOpacity="0"/></linearGradient></defs>
 {[15,75,135].map(v=><path key={v} d={'M0 '+v+'h600'} stroke="currentColor" opacity=".2" strokeDasharray="3 5"/>)}
 <polygon points={'0,150 '+points+' 600,150'} fill="url(#wo-wash)"/>
 <polyline points={points} vectorEffect="non-scaling-stroke" stroke="currentColor" strokeWidth="2.5" fill="none" strokeLinejoin="round"/>
 <line x1={x(i)} x2={x(i)} y1={y(i)} y2={150} stroke="currentColor"/><circle cx={x(i)} cy={y(i)} r={5} fill="currentColor"/></svg>
 <input className="w-full accent-teal-500" type="range" aria-label="Snapshot month" aria-valuetext={month(data[i].date)} min={0} max={n-1} value={i} onChange={e=>pick(Number(e.target.value))}/>
 <div className="flex justify-between text-xs"><span>{month(data[0].date)}</span><span>{n} snapshots</span><span>{month(data[n-1].date)}</span></div></>:<p>Save another month to compare balances.</p>}
 </>:<div className="my-6"><ChartNoAxesCombined size={33}/><h2>{rows?'Track your monthly balances':'History unavailable'}</h2><p>{rows?'No snapshots in this period. Save your totals to start tracking changes.':'Refresh to check your account.'}</p></div>}
 {rows&&<details className="mt-4 border-t border-line-strong pt-3"><summary>{update?'Update':'Record'} {month(now)} balances</summary>
 <form className="mt-3 grid gap-3 sm:grid-cols-2" onSubmit={async e=>{
 e.preventDefault();const f=new FormData(e.currentTarget);wait(true)
 try{const result=await snapshotNetWorth(Number(f.get('assets')),Number(f.get('debt')))
 if(result.error)tell('Could not save. Check your amounts and connection.')
 else{tell('Monthly balances saved.');pick(null);router.refresh()}}catch{tell('Refresh to verify your last save.')}finally{wait(false)}
 }}>
 {['assets','debt'].map(k=><label key={k}>{k==='assets'?'Total assets ($)':'Total liabilities ($)'}<input name={k} className="mt-1 w-full rounded-xl border border-line-strong bg-transparent p-3" type="number" min="0" max="1000000000000" step="0.01" required/></label>)}
 {update&&<label><input type="checkbox" required/> Replace this month’s saved balances</label>}
 <button disabled={busy} className="wo-primary">{busy?'Saving…':'Save balances'}</button><p role="status">{msg}</p>
 </form></details>}
 </section>
}