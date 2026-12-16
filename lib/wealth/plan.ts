import type { Asset, Transaction } from '@/lib/types'

type Entry = Pick<Transaction, 'date'|'amount'|'type'|'description'>
type Holding = Pick<Asset,'category'|'current_value'|'name'|'symbol'>
export const cents = (n:number) => Math.round(n * 100)
export function summarize(assets:Holding[], rows:Entry[], month:string) {
  const known = assets.length > 0 && assets.every(a => Number.isFinite(a.current_value))
  const cash = assets.filter(a=>a.category==='cash')
  const total = (a:Holding[]) => a.reduce((v,h)=>v+cents(h.current_value),0)/100
  const equities = new Map<string,number>()
  for(const a of assets.filter(a=>['stock','bond','crypto'].includes(a.category) && a.current_value>0)) {
    const key=(a.symbol || a.name).trim().toUpperCase()
    equities.set(key,(equities.get(key)??0)+a.current_value)
  }
  const invested = [...equities.values()].reduce((a,b)=>a+b,0)
  const top = [...equities.entries()].sort((a,b)=>b[1]-a[1])[0]
  const period = rows.filter(r=>r.date.slice(0,7)===month)
  const valid = period.length>0 && period.every(r=>Number.isFinite(r.amount)&&r.amount>=0&&['income','expense'].includes(r.type))
  const sum=(type:string)=>period.filter(r=>r.type===type).reduce((s,r)=>s+cents(r.amount),0)/100
  const groups=new Map<string,{name:string,amount:number,months:Set<string>,count:number}>()
  for(const t of rows){
    if(t.type!=='expense'||!Number.isFinite(t.amount)||t.amount<=0||!t.description?.trim()) continue
    const name=t.description.trim().replace(/\s+/g,' ')
    const key=name.toLowerCase()+'|'+cents(t.amount)
    const group=groups.get(key)??{name,amount:t.amount,months:new Set<string>(),count:0}
    group.months.add(t.date.slice(0,7))
    group.count++
    groups.set(key,group)
  }
  return {
    assets:known?total(assets):null, cash:known&&cash.length?total(cash):null,
    largest:known&&top?{name:top[0],pct:100*top[1]/invested}:null,
    flow:valid?{income:sum('income'),expenses:sum('expense'),net:(cents(sum('income'))-cents(sum('expense')))/100}:null,
    review:[...groups.values()].filter(g=>g.months.size>=2 || g.count>=2).sort((a,b)=>b.amount-a.amount).slice(0,8)
      .map(g=>({name:g.name,amount:g.amount,count:g.count,months:g.months.size}))
  }
}
export function allocate(cash:number, obligations:number[], priorities:number[]) {
  if (![cash,...obligations,...priorities].every(n=>Number.isFinite(n)&&n>=0&&n<=1e12)) return null
  let rest=cents(cash)-obligations.reduce((s,n)=>s+cents(n),0)
  const gap=Math.max(0,-rest)/100
  rest=Math.max(rest,0)
  const assigned=priorities.map(n=>{const v=Math.min(rest,cents(n)); rest-=v;return v/100})
  return {gap,assigned,remaining:rest/100}
}
export function project(start:number,monthly:number,years:number,annual:number,shock:number) {
  if(![start,monthly,years,annual,shock].every(Number.isFinite)||start<0||monthly<0||years<1||years>60||!Number.isInteger(years)||annual<=-100||annual>100||shock<0||shock>100) return null
  const rate=(1+annual/100)**(1/12)
  let value=start*(1-shock/100)
  for(let m=0;m<years*12;m++) value=value*rate+monthly
  return value
}
export function performance(start:number,end:number,deposit:number,withdraw:number,benchmark:number) {
  if(![start,end,deposit,withdraw,benchmark].every(Number.isFinite)||start<=0||Math.min(end,deposit,withdraw)<0||benchmark < -100) return null
  const gain=end-start-deposit+withdraw
  return {gain,excess:deposit||withdraw?null:gain-start*benchmark/100}
}

/** Paired monthly total returns in percent, after costs. No interpolation. */
export function evaluateSeries(input:string) {
  if (!input.trim()) return null
  const pairs=input.trim().split(/\r?\n/).map(line=>line.split(',').map(v=>v.trim()?Number(v):NaN))
  if (pairs.length<2 || pairs.some(p=>p.length!==2||p.some(x=>!Number.isFinite(x)||x < -100 || x>1000))) return null
  let wealth=1, benchmark=1, peak=1, drawdown=0, wins=0
  for(const [actual,reference] of pairs) {
    wealth*=1+actual/100
    benchmark*=1+reference/100
    if (!Number.isFinite(wealth*100)||!Number.isFinite(benchmark*100)) return null
    peak=Math.max(wealth,peak)
    drawdown=Math.min(drawdown,wealth/peak-1)
    if(actual>reference) wins++
  }
  return {months:pairs.length,wins,drawdown:100*drawdown,relative:(wealth-benchmark)*100,total:(wealth-1)*100}
}
export function saleScenario(proceeds:number,basis:number,cost:number,rate:number){
  if (![proceeds,basis,cost,rate].every(n=>Number.isFinite(n)&&n>=0&&n<=1e12)||rate>100||cost>proceeds) return null
  const gain=proceeds-basis-cost
  const tax=Math.max(gain,0)*rate/100
  return {gain,tax,net:proceeds-cost-tax}
}
