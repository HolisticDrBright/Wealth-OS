'use client'
import {useState} from 'react'
import {brightMonth,fields,totals,type Book} from '@/lib/wealth/books'
import {saveBook} from './books-action'
const cash=(n:number)=>n.toLocaleString('en-US',{style:'currency',currency:'USD'})
const box='mt-1 block w-full rounded-lg border border-line-strong bg-transparent p-3'
const labels=['Gross receipts','Refunds','Operating costs','Owner draws','Tax payments']
export function Books({rows,month,bright}:{bright?:{modified:string;gross:string;refunds:string;dates:string[]}|null;rows:(Book&{updated_at:string})[]|null;month:string}){
  const [period,when]=useState(month)
  const [entity,who]=useState('')
  const [msg,tell]=useState('')
  const [pending,busy]=useState(false)
  const existing=rows?.find(b=>b.period===period+'-01'&&b.entity===entity.trim())
  const [draft,fill]=useState<Record<string,string>>({})
  return <details className="space-y-4 rounded-2xl border border-line-strong p-5">
    <summary className="cursor-pointer font-semibold">Business records and Bright OS</summary>
    <p>Record monthly totals separately for each entity. Draws and taxes reduce cash separately from operating costs. These records never increase your household balances automatically.</p>
    {rows===null?<p>Records unavailable. Check your connection and database setup.</p>:<>
    <form className="space-y-4" action={async data=>{busy(true);try{tell(await saveBook(data))}catch{tell('Could not confirm the save. Refresh before retrying.')}finally{busy(false)}}}>
      <div className="grid gap-4 sm:grid-cols-2">
      <label>Month<input required className={box} type="month" name="period" value={period} onChange={e=>{when(e.target.value);fill({});tell('')}}/></label>
      <label>Entity<input required maxLength={60} className={box} name="entity" value={entity} onChange={e=>{who(e.target.value);fill({});tell('')}}/></label></div>
      <input type="hidden" name="version" value={existing?.updated_at??''}/>
      {bright&&period===month&&<div>Bright OS export · {bright.modified} · {bright.dates.join(' · ')}
        <button type="button" className="block p-3 text-teal-200" onClick={()=>{fill({...draft,gross:bright.gross,refunds:bright.refunds});tell('Review receipts and refunds before saving.')}}>Preview receipts and refunds</button></div>}
      <label className="block text-sm">Optional Bright OS monthly aggregate JSON. Reads gross receipts, refunds and paid affiliate commissions locally. Confirm coverage before saving.
        <input className={box} type="file" accept=".json" onChange={async e=>{
          const file=e.target.files?.[0];if(!file)return
          e.target.value=''
          const imported=file.size<=500000?brightMonth(await file.text().catch(()=>''),period):null
          if(!imported){fill({});tell('Invalid, duplicate or mismatched monthly totals.');return}
          fill({gross:imported.gross,refunds:imported.refunds});tell(imported.dates.join(' · '))
        }}/></label>
      <div className="grid gap-3 sm:grid-cols-2">{fields.map((f,i)=><label key={f}>{labels[i]} ($)<input className={box} required type="number" min={0} step="0.01" name={f} value={draft[f]??existing?.[f]??''} onChange={e=>fill({...draft,[f]:e.target.value})}/></label>)}</div>
      <button disabled={pending} className="rounded-xl bg-teal-200 px-4 py-3 text-slate-950">{existing?'Update selected record':'Save monthly record'}</button>
      <p role="status">{msg}</p>
    </form>
    {rows.map(b=><button key={b.period+b.entity} className="block w-full rounded-xl border border-line-strong p-3 text-left" onClick={()=>{when(b.period.slice(0,7));who(b.entity);fill({});tell('Editing selected record')}}>
      <strong>{b.entity} · {b.period.slice(0,7)}</strong><p>Operating result {cash(totals(b).profit)} · Cash after draws and taxes {cash(totals(b).remaining)}</p>
    </button>)}</>}
  </details>
}
