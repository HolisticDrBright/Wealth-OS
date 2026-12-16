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
  const [a,t]=await Promise.all([
    db.from('assets').select('name,symbol,current_value,category',{count:'exact'}).eq('user_id',user.id),
    db.from('transactions').select('date,description,amount,type',{count:'exact'}).eq('user_id',user.id).gte('date',start).lt('date',until)
  ])
  const report=summarize(!a.error&&a.data?.length===a.count?a.data??[]:[],!t.error&&t.data?.length===t.count?t.data??[]:[],month)
  return <div className="mx-auto max-w-5xl px-4 py-7 md:px-8 space-y-6">
    <nav className="flex flex-wrap gap-4 text-sm text-teal-200 print:hidden">{[['Home','dashboard'],['Household','household'],['Tax calendar','tax'],['Goals','planning'],['Strategy readiness','strategies/readiness']].map(([label,path])=><Link key={path} href={'/'+path}>{label}</Link>)}</nav>
    <Plan report={report} month={month}/>
    <div className="print:hidden"><DecisionReview /></div>
  </div>
}
