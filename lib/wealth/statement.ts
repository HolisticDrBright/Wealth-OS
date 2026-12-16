/** One broker account per CSV. Balances include cash and reflect trading costs.
 *  No attribution to a strategy, no inference about when flows occurred.
 */
export function statement(csv:string){
  const rows=csv.trim().split(/\r?\n/)
  if(rows.shift()?.trim()!=='month,opening,closing,deposits,withdrawals,benchmark_pct'||!rows.length||rows.length>600)return null
  let prior=-1,closing=0,opening=0,flows=0,gains=0,benchmark=1,peak=0,worst=0
  let comparable=true
  for(const [i,line] of rows.entries()){
    const [date,...values]=line.split(',').map(x=>x.trim())
    if(!/^20\d{2}-(0[1-9]|1[0-2])$/.test(date)||values.length!==5||values.some(x=>!/^[-]?\d+(\.\d{1,6})?$/.test(x)))return null
    const index=Number(date.slice(0,4))*12+Number(date.slice(5))
    const [start,end,added,taken,ref]=values.map(Number)
    if(start<=0||Math.min(end,added,taken)<0||ref< -100||ref>1000||values.some(x=>Math.abs(Number(x))>1e12))return null
    if(i&&(index!==prior+1||Math.round(start*100)!==Math.round(closing*100)))return null
    if(!i)opening=peak=start
    prior=index
    closing=end
    if(added||taken)comparable=false
    flows+=added-taken
    gains+=end-start-added+taken
    benchmark*=1+ref/100
    peak=Math.max(peak,end)
    worst=Math.min(worst,end/peak-1)
  }
  if(!Number.isFinite(benchmark*opening))return null
  return {months:rows.length,opening,closing,flows,gains,drawdown:comparable?100*worst:null,excess:comparable?closing-opening*benchmark:null}
}
