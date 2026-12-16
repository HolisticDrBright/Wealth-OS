import {statement} from '@/lib/wealth/statement'
import { expect,it } from 'vitest'
import {reviewPositions} from '@/lib/ops/position-review'
import {runPlanningMonteCarlo} from '@/lib/planning/monte-carlo'
it('nets fills once, flags drift and refuses uncertain books',()=>{
 const a={symbol:'X',side:'buy',status:'filled',broker_order_id:'one',filled_qty:5}
 const b={...a,side:'sell',broker_order_id:'two',filled_qty:3}
 expect(reviewPositions([a,b],[{symbol:'X',qty:'2'}])).toEqual([])
 expect(reviewPositions([a,b],[])[0].kind).toBe('missing_at_broker')
 expect(()=>reviewPositions([a,a],[])).toThrow()
 expect(()=>reviewPositions([{...a,status:'submitted'}],[])).toThrow()
})
it('measures funding when withdrawals start, not when they end',()=>{
 const result=runPlanningMonteCarlo({currentAge:65,retireAge:65,horizonAge:66,marketBucketUsd:12000,sleeveUsd:0,annualSavingsUsd:0,incomeStability:'stable_w2',annualRetirementSpendUsd:12000,marketMonthlyReturns:[0],taxDragRate:0,paths:10})
 expect(result.fundedRatioP50).toBeCloseTo(1,1)
})

it('enforces statement continuity and isolates new capital',()=>{
 const a='month,opening,closing,deposits,withdrawals,benchmark_pct\n2026-01,100,120,0,0,10\n'
 expect(statement(a+'2026-02,120,114,0,0,0')?.excess).toBeCloseTo(4)
 expect(statement(a+'2026-02,120,114,0,0,0')?.drawdown).toBeCloseTo(-5)
 expect(statement(a+'2026-02,120,214,100,0,0')).toMatchObject({flows:100,gains:14,excess:null})
 expect(statement(a+'2026-03,120,114,0,0,0')).toBeNull()
 expect(statement(a+'2026-02,150,114,0,0,0')).toBeNull()
})
