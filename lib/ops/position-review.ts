import type {SupabaseClient} from '@supabase/supabase-js'
import {diffPositions} from './reconcile'

type Fill={symbol:string;side:string;filled_qty:number|string;broker_order_id:string|null;status:string}
type Holding={symbol:string;qty:string|number}
export function reviewPositions(fills:Fill[],holdings:Holding[]){
  const local=new Map<string,number>(),seen=new Set<string>()
  const symbols=new Set<string>()
  for(const f of fills){
    if(f.status==='cancelled'&&Number(f.filled_qty)===0)continue
    if(!f.broker_order_id||seen.has(f.broker_order_id)||!f.symbol?.trim()||!['buy','sell'].includes(f.side)||
      !['filled','cancelled','expired'].includes(f.status)||!Number.isFinite(Number(f.filled_qty))||Number(f.filled_qty)<=0)throw Error('Incomplete order history')
    seen.add(f.broker_order_id)
    const key=f.symbol.trim().toUpperCase()
    local.set(key,(local.get(key)??0)+Number(f.filled_qty)*(f.side==='buy'?1:-1))
  }
  const broker=holdings.map(h=>{
    const symbol=h.symbol?.trim().toUpperCase()
    if(!symbol||symbols.has(symbol)||!Number.isFinite(Number(h.qty))||!Number(h.qty))throw Error('Invalid broker response')
    symbols.add(symbol)
    return {symbol,assetClass:'position',quantity:Number(h.qty)}
  })
  return diffPositions([...local].filter(([,q])=>Math.abs(q)>1e-8).map(([symbol,quantity])=>({symbol,quantity,assetClass:'position'})),broker)
}

// Explicitly bound single-account reconciliation. No broker order endpoints.
export async function reconcileAlpaca(db:SupabaseClient){
  const owner=process.env.WEALTH_ALPACA_OWNER_ID
  const account=process.env.WEALTH_ALPACA_ACCOUNT_ID
  if(!owner||!account)return {state:'unbound'}
  const live=process.env.ALPACA_LIVE==='true'
  const base=live?'https://api.alpaca.markets':'https://paper-api.alpaca.markets'
  async function read(path:string){
    const key=process.env.ALPACA_API_KEY,secret=process.env.ALPACA_SECRET_KEY
    if(!key||!secret)throw Error('No broker connection')
    const r=await fetch(base+path,{headers:{'APCA-API-KEY-ID':key,'APCA-API-SECRET-KEY':secret},cache:'no-store',redirect:'error',signal:AbortSignal.timeout(8000)})
    if(!r.ok)throw Error('Broker unavailable')
    return r.json()
  }
  let state='unavailable',count=0
  try{
    if((await read('/v2/account')).id!==account)throw Error('Account mismatch')
    const {data,error,count:n}=await db.from('orders').select('symbol,side,filled_qty,broker_order_id,status',{count:'exact'}).eq('user_id',owner).eq('broker','alpaca').neq('status','rejected')
    if(error||!data||n!==data.length)throw Error('Partial ledger')
    const positions=await read('/v2/positions')
    if(!Array.isArray(positions))throw Error('Invalid snapshot')
    count=reviewPositions(data,positions).length
    state=count?'drift':'matched'
  }catch{state='unavailable'}
  if(state!=='matched'){
    if(live){
      const halt=await db.from('system_flags').upsert({user_id:owner,key:'trading_halted',enabled:true,reason:'Reconcile the bound brokerage account before resuming.',updated_at:new Date().toISOString()},{onConflict:'user_id,key'})
      if(halt.error)throw Error('Broker review could not confirm halt')
    }
    const title=(live?'Live':'Paper')+' brokerage review required'
    const earlier=await db.from('alerts').select('id').eq('user_id',owner).eq('title',title).eq('is_read',false).limit(1)
    if(earlier.error)throw Error('Review notification lookup failed')
    if(!earlier.data?.length){
      const alert=await db.from('alerts').insert({user_id:owner,type:'system',severity:'warning',title,body:'Check orders, transfers, fills and external holdings. No corrective orders placed.',action_url:'/orders'})
      if(alert.error)throw Error('Review notification failed')
    }
  }
  return {state,count,mode:live?'live':'paper'}
}
