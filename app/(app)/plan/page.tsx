import {Review,Shield} from './review'
import {readBright} from '@/lib/wealth/bright-reader'
import { Books } from './books'
import { Forecast } from './forecast'
import { fetchSpxMonthlyReturns } from '@/lib/planning/market-returns'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { summarize } from '@/lib/wealth/plan'
import { Plan } from './plan'
import { DecisionReview } from '@/components/wealth/DecisionReview'

export const dynamic = 'force-dynamic'
export default async function PlanPage() {
  const db=await createClient()
  const {data:{user}}=await db.auth.getUser()
  if(!user) redirect('/login')
  const now=new Date()
  const start=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth()-3,1)).toISOString().slice(0,10)
  const month=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth()-1,1)).toISOString().slice(0,7)
  const until=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),1)).toISOString().slice(0,10)
  const [a,t,books,reviews,links,prices,closed,bright,orders]=await Promise.all([
    db.from('assets').select('name,symbol,current_value,category',{count:'exact'}).eq('user_id',user.id),
    db.from('transactions').select('date,description,amount,type',{count:'exact'}).eq('user_id',user.id).gte('date',start).lt('date',until),
    db.from('wealth_books').select('*').eq('user_id',user.id).order('period',{ascending:false}).limit(100),
    db.from('wealth_reviews').select('period,income,expenses,row_count').eq('user_id',user.id).order('period',{ascending:false}).limit(12),
    db.from('plaid_items').select('status,last_synced_at').eq('user_id',user.id),
    fetchSpxMonthlyReturns().catch(()=>[]),
    db.from('paper_positions').select('strategy_key,realized_pnl_usd,notional_usd,closed_at',{count:'exact'}).eq('user_id',user.id).eq('status','closed'),
    readBright(user.id,month),
    db.from('orders').select('id',{count:'exact',head:true}).eq('user_id',user.id).in('status',['submitted','pending','partially_filled']).lt('created_at',new Date(now.getTime()-86400000).toISOString())
  ])
  const unreliable=!!links.error||!links.data||links.data.some(l=>l.status!=='active'||!(Date.parse(l.last_synced_at)>=now.getTime()-48*3600000))
  const report=summarize(!unreliable&&!a.error&&a.data?.length===a.count?a.data??[]:[],!t.error&&t.data?.length===t.count?t.data??[]:[],month)
  return <div className="mx-auto max-w-5xl px-4 py-7 md:px-8 space-y-6">
    <nav className="flex flex-wrap gap-4 text-sm text-teal-200 print:hidden">{[['Home','dashboard'],['Household','household'],['Tax calendar','tax'],['Goals','planning'],['Strategy readiness','strategies/readiness']].map(([label,path])=><Link key={path} href={'/'+path}>{label}</Link>)}</nav>
    <Shield>
    {unreliable&&<p role="alert" className="rounded-xl border border-amber-400/40 p-4">Linked account status is unavailable, incomplete or over 48 hours old. Reconnect or review balances before allocating money.</p>}
    {!!orders.count&&<Link className="block text-amber-200" href="/orders">Review {orders.count} unresolved orders older than one day before submitting another order.</Link>}
    {orders.error&&<p role="alert">Order status unavailable. Verify with your broker.</p>}
    <Review month={month} series={prices} closed={!closed.error&&closed.data?.length===closed.count?closed.data:null} blocked={unreliable||!!orders.error||!!orders.count} report={report}/>
    <Plan report={report} month={month}/>
    <Forecast prices={prices}/>
    <Books bright={bright} rows={books.error?null:books.data} month={month}/>
    <section className="space-y-3 rounded-2xl border border-line-strong p-5">
      <h2 className="font-semibold">Monthly records · recorded transactions only</h2>
      {reviews.error?'Archive unavailable':!reviews.data?.length?'No archived months yet.':reviews.data.map(r=><p key={r.period}>{r.period.slice(0,7)} · {r.row_count} entries · {r.income==null||r.expenses==null?'Check incomplete records':(r.income-r.expenses).toLocaleString('en-US',{style:'currency',currency:'USD'})+' net'}</p>)}
    </section>
    <div className="print:hidden"><DecisionReview /></div>
    </Shield>
  </div>
}
