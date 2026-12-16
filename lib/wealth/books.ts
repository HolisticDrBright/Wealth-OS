export const fields=['gross','refunds','expenses','draws','tax_paid'] as const
export type Book=Record<typeof fields[number],number>&{period:string;entity:string}
export const monthOk=(s:string)=>/^20\d\d-(0[1-9]|1[0-2])$/.test(s)
export function parseBook(x:Record<string,unknown>):Book|null{
  if(typeof x.entity!=='string'||!x.entity.trim()||x.entity.length>60||typeof x.period!=='string'||!monthOk(x.period))return null
  const result={entity:x.entity.trim(),period:x.period+'-01'} as Book
  for(const k of fields){
    const v=x[k]
    if(typeof v!=='string'||!/^\d+(\.\d{1,2})?$/.test(v)||Number(v)>1e12)return null
    result[k]=Number(v)
  }
  return result
}
export function totals(b:Book){
  const profit=b.gross-b.refunds-b.expenses
  return {profit,remaining:profit-b.draws-b.tax_paid}
}
// Only aggregate financial fields are accepted. Ignore contact and appointment details.
export function brightMonth(raw:string,month:string){
  if(!monthOk(month)||raw.length>500000)return null
  try{
    const data=JSON.parse(raw)
    const feeds=data?.shared?.feeds??data?.feeds
    if(!Array.isArray(feeds))return null
    const seen=new Set<string>()
    let gross=0,refunds=0
    const dates:string[]=[]
    for(const entry of feeds){
      const {source,through,metrics}=entry.payload
      if(!['jane','practice_better','affiliate'].includes(source))continue
      if(entry.month!==month||seen.has(source)||typeof through!=='string'||through.slice(0,7)!==month||!/^\d{4}-\d{2}-\d{2}$/.test(through)||new Date(through).toISOString().slice(0,10)!==through)return null
      seen.add(source)
      const income=source==='affiliate'?metrics.paid_usd:metrics.gross_usd
      const offset=source==='affiliate'?0:metrics.refunds_usd
      if([income,offset].some(n=>!Number.isFinite(n)||n<0||n>1e12))return null
      gross+=income;refunds+=offset;dates.push(source+' through '+through)
    }
    return dates.length?{gross:gross.toFixed(2),refunds:refunds.toFixed(2),dates}:null
  }catch{return null}
}
