import Link from 'next/link'
import {Brain,Wallet,ReceiptText,ShieldCheck,Activity} from 'lucide-react'
import {getNetWorthHistory} from '@/lib/actions/networth'
import {getWealthBrief} from '@/lib/actions/wealth-brief'
import {BalanceHistory} from './BalanceHistory'

export async function Overview({loaded}:{loaded?:Awaited<ReturnType<typeof getWealthBrief>>|null}){
 const [history,brief]=await Promise.all([getNetWorthHistory().catch(()=>null),loaded===undefined?getWealthBrief().catch(()=>null):loaded])
 const rows=history?.every(r=>/^\d{4}-(0[1-9]|1[0-2])$/.test(r.date)&&[r.total_assets,r.total_liabilities,r.net_worth].every(Number.isFinite))?history:null
 const checks=brief?.checks??[]
 const rated=checks.filter(x=>x.status==='ok'||x.status==='action')
 const passed=rated.filter(x=>x.status==='ok').length
 const missing=checks.filter(x=>x.status==='needs_data').length
 const score=rated.length&&!missing&&!brief?.staleData.length?Math.round(100*passed/rated.length):null
 const message=brief?.riskAlerts[0]||brief?.staleData[0]
 const incomplete=missing>0&&!message&&!brief?.urgent.length
 const priority=brief?.urgent[0]??brief?.moneyMoves[0]??brief?.deadlines[0]
 return <div className="wo-overview">
 <header className="wo-hero">
 <div className="flex items-center gap-2 text-xs uppercase tracking-[.16em]"><Activity size={16}/> Daily briefing {brief&&' · '+brief.generatedAt.slice(0,10)+' UTC'}</div>
 <h1>{message?'Review your alerts':incomplete?'Complete your financial checkup':priority?.title??(brief?'Review your plan':'Briefing unavailable')}</h1>
 <p>{incomplete?'Review missing details for '+checks.filter(c=>c.status==='needs_data').slice(0,2).map(c=>c.title.toLowerCase()).join(' and ')+'.':message??priority?.detail??(brief?'Check your balances and upcoming obligations.':'Refresh to check for time-sensitive updates.')}</p>
 <div className="mt-5 flex flex-wrap gap-3"><Link href="/plan" className="wo-primary"><Wallet size={17}/>Plan your next dollar</Link><Link href="/advisor" className="wo-secondary">View full brief</Link></div>
 </header>
 <BalanceHistory rows={rows}/>
 <section data-widget="health" className="wo-surface">
 <div className="flex items-center gap-2"><ShieldCheck size={18}/><h2>Financial checkup</h2></div>
 <div className="my-4 flex items-center gap-4">
 <div className="wo-ring" style={{background:'conic-gradient(var(--mint) '+(score??0)+'%, var(--color-fill) 0)'}}><strong>{score===null?(missing?missing+' left':'—'):score+'%'}</strong></div>
 <div><strong>{rated.length?passed+' of '+rated.length+' checks passed':'Awaiting data'}</strong><p>{missing} missing inputs</p></div>
 </div>
 <p>{score===null?'Score withheld for missing or stale results.':'Passed checks divided by evaluated checks.'}</p>
 <details className="mt-3"><summary>Review checks</summary>
 {checks.map((c,i)=><div key={i} className="mt-3 flex justify-between gap-2 border-t border-line-strong pt-2 text-sm"><span>{c.title}</span><strong className={c.status==='ok'?'wo-ok':'wo-warn'}>{({action:'Review',ok:'Passed',needs_data:'Missing',info:'Info'})[c.status]}</strong></div>)}
 <Link className="wo-secondary mt-3" href="/advisor">Open advisor</Link></details>
 </section>
 <nav aria-label="Financial tools" className="wo-shortcuts">
 <Link href="/strategies/committee"><Brain/>AI committee</Link>
 <Link href="/opportunities"><Activity/>Opportunities</Link>
 <Link href="/tax"><ReceiptText/>Tax center</Link>
 </nav>
 </div>
}