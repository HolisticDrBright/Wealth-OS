import {project,saleScenario} from './plan'

export type Closed={strategy_key:string;realized_pnl_usd:number|null;notional_usd:number|null;closed_at:string|null}
export function strategies(rows:Closed[],bps:number) {
  if(!Number.isFinite(bps)||bps<0||bps>10000)return null
  const groups=new Map<string,{count:number;wins:number;net:number;months:Set<string>}>()
  for(const r of rows){
    if(!r.strategy_key||!r.closed_at||!Number.isFinite(Date.parse(r.closed_at))||
       !Number.isFinite(r.realized_pnl_usd)||!Number.isFinite(r.notional_usd)||r.notional_usd!<=0)return null
    const g=groups.get(r.strategy_key)??{count:0,wins:0,net:0,months:new Set<string>()}
    const cents=Math.round(100*(r.realized_pnl_usd!-r.notional_usd!*bps/10000))
    if(!Number.isSafeInteger(cents)||!Number.isSafeInteger(g.net+cents))return null
    g.net+=cents;g.count++;if(cents>0)g.wins++
    g.months.add(new Date(r.closed_at).toISOString().slice(0,7))
    groups.set(r.strategy_key,g)
  }
  return Array.from(groups,([name,g])=>({name,count:g.count,months:g.months.size,net:g.net/100,
    win:Math.round(100*g.wins/g.count)})).sort((a,b)=>b.net-a.net)
}
export function freedom(balance:number,monthly:number,annualSpend:number,withdrawal:number,realReturn:number,shock:number){
  if(![balance,monthly,annualSpend,withdrawal,realReturn,shock].every(Number.isFinite)||
    annualSpend<=0||withdrawal<=0||withdrawal>100||project(balance,monthly,1,realReturn,shock)==null)return null
  const target=annualSpend*100/withdrawal
  if(!Number.isFinite(target))return null
  let years=0
  while(years<=60&&(years===0?balance*(1-shock/100):project(balance,monthly,years,realReturn,shock)!)<target)years++
  return {target,years:years>60?null:years}
}
export function lots(csv:string){
  if(!csv.trim()||csv.length>20000)return null
  const result=[]
  for(const line of csv.trim().split(/\r?\n/)){
    const parts=line.split(',').map(v=>v.trim()?Number(v):NaN)
    if(parts.length!==4)return null
    const item=saleScenario(parts[0],parts[1],parts[2],parts[3])
    if(!item)return null
    result.push(item)
  }
  return result
}
export function market(series:number[]){
  if(series.length<12)return null
  const last=series.slice(-12)
  if(last.some(r=>!Number.isFinite(r)||r< -1))return null
  let v=1,peak=1,dd=0
  for(const r of last){v*=1+r;peak=Math.max(v,peak);dd=Math.min(dd,v/peak-1)}
  return {change:100*(v-1),drawdown:100*dd}
}