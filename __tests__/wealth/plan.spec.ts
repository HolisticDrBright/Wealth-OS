import { committeePolicy } from '@/lib/agents/committee-policy'
import type { AgentOutput } from '@/lib/agents/types'
import {describe,it,expect} from 'vitest'
import {evaluateSeries,saleScenario,allocate,project,performance,summarize} from '@/lib/wealth/plan'
describe('wealth plan',()=>{
  it('protects reserves and caps priorities to the last cent',()=>{
    expect(allocate(10,[1.01,2],[3,8,1])).toEqual({gap:0,assigned:[3,3.99,0],remaining:0})
    expect(allocate(1,[5],[20])).toEqual({gap:4,assigned:[0],remaining:0})
    expect(allocate(1,[NaN],[20])).toBeNull()
    expect(allocate(1,[],[-1])).toBeNull()
  })
  it('keeps unknown balances distinct from zero',()=>{
    expect(summarize([],[],'2026-11')).toMatchObject({cash:null,assets:null,flow:null})
    expect(summarize([{name:'Bank',current_value:0,category:'cash'}],[],'2026-11').cash).toBe(0)
  })
  it('counts repeat expenses without crediting savings',()=>{
    const r=summarize([],['10','11'].map(m=>({amount:12.34,date:'2026-'+m+'-01',description:'Service',type:'expense'})),'2026-11')
    expect(r.flow?.net).toBe(-12.34)
    expect(r.review[0].months).toBe(2)
  })
  it('applies shocks before future deposits',()=>{
    expect(project(100,10,1,0,30)).toBe(190)
    expect(project(1,0,1,10,0)).toBeCloseTo(1.1)
    expect(project(100,10,1.5,0,30)).toBeNull()
  })
  it('excludes deposits and withholds unfounded comparisons',()=>{
    expect(performance(100,200,120,10,4)).toEqual({gain:-10,excess:null})
    expect(performance(100,110,0,0,8)).toEqual({gain:10,excess:2})
    expect(performance(0,10,0,0,1)).toBeNull()
  })
})
describe('committee mandates',()=>{
  const vote=(agent:string,recommendation:AgentOutput['recommendation']='approve'):AgentOutput=>({agent,recommendation,confidence:'high',score:90,reasoning:'test',keyPoints:[]})
  it('holds on missing risk, deferrals or invalid scores',()=>{
    expect(committeePolicy([vote('a'),vote('b')],95)).toBe('defer')
    expect(committeePolicy([vote('RiskManagementAgent'),vote('b','defer')],95)).toBe('defer')
    expect(committeePolicy([vote('RiskManagementAgent'),vote('b')],NaN)).toBe('defer')
  })
  it('respects risk veto and size limits even at high scores',()=>{
    for(const choice of ['reduce','reject','defer'] as const)
      expect(committeePolicy([vote('RiskManagementAgent',choice),vote('b')],95)).toBe(choice)
    expect(committeePolicy([vote('RiskManagementAgent'),vote('b')],95)).toBe('execute')
  })
})

it('does not monetize a loss or count a tax deferral as savings',()=>{
  expect(saleScenario(100,110,2,30)).toEqual({gain:-12,tax:0,net:98})
  expect(saleScenario(120,100,5,20)).toEqual({gain:15,tax:3,net:112})
  expect(saleScenario(10,10,0,101)).toBeNull()
})
it('compounds monthly returns and measures decline from the prior high',()=>{
  const stats=evaluateSeries('10,5\n-10,0')
  expect(stats?.total).toBeCloseTo(-1)
  expect(stats?.drawdown).toBeCloseTo(-10)
  expect(stats?.relative).toBeCloseTo(-6)
  expect(evaluateSeries('10,5\n,2')).toBeNull()
})
