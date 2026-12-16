import {describe,it,expect} from 'vitest'
import {strategies,freedom,lots,market} from '../../lib/wealth/review'
describe('review worksheets',()=>{
 const row={strategy_key:'test',realized_pnl_usd:5,notional_usd:1000,closed_at:'2026-01-01'}
 it('charges round trip friction once and counts distinct months',()=>{
  expect(strategies([row,row,{...row,closed_at:'2026-02-01',realized_pnl_usd:0}],10)).toEqual([{name:'test',count:3,months:2,win:67,net:7}])
 })
 it('withholds partial records',()=>{
  expect(strategies([row,{...row,notional_usd:null}],1)).toBeNull()
  expect(strategies([row],-1)).toBeNull()
 })
 it('distinguishes immediate, delayed and unreachable targets',()=>{
  expect(freedom(120000,1000,4800,4,0,0)?.years).toBe(0)
  expect(freedom(120000,1000,4800,4,0,20)?.years).toBe(2)
  expect(freedom(0,0,4800,4,0,0)?.years).toBeNull()
  expect(freedom(0,0,4800,0,0,0)).toBeNull()
 })
 it('produces no loss credit and rejects malformed comparisons',()=>{
  expect(lots('1000,700,5,25\n1000,1200,5,25')?.map(l=>l.tax)).toEqual([73.75,0])
  expect(lots('1000,,5,25')).toBeNull()
 })
 it('tracks peak to trough and refuses insufficient history',()=>{
  expect(market([0.2])).toBeNull()
  const m=market([1,-0.5,...Array(10).fill(0)])
  expect(m).toEqual({change:0,drawdown:-50})
 })
})