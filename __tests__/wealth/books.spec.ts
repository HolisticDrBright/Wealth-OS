import {expect,it} from 'vitest'
import {parseBook,brightMonth,totals} from '@/lib/wealth/books'
const record={period:'2026-11',entity:'Clinic',gross:'1000',refunds:'20',tax_paid:'30',draws:'100',expenses:'500'}
it('separates operating profit from cash',()=>{
  expect(totals(parseBook(record)!)).toEqual({profit:480,remaining:350})
  expect(parseBook({...record,period:'2026-13'})).toBeNull()
  expect(parseBook({...record,expenses:'-1'})).toBeNull()
})
it('accepts only same-month nonduplicated Bright OS revenue aggregates',()=>{
  const entry={month:'2026-11',payload:{source:'jane',through:'2026-11-30',metrics:{gross_usd:70,refunds_usd:10}}}
  const read=(feeds:unknown[])=>brightMonth(JSON.stringify({shared:{feeds}}),'2026-11')
  expect(read([entry])).toMatchObject({gross:'70.00',refunds:'10.00'})
  expect(read([entry,entry])).toBeNull()
  expect(read([{...entry,month:'2026-10'}])).toBeNull()
  expect(read([{...entry,payload:{...entry.payload,metrics:{}}}])).toBeNull()
})
