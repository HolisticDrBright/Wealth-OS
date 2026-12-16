import type { AgentOutput, CIODecision } from './types'

/** An explicit risk decision is mandatory. A score alone cannot override a size limit. */
export function committeePolicy(outputs: AgentOutput[], score: number): CIODecision['decision'] {
  const risk = outputs.filter(o => o.agent === 'RiskManagementAgent')
  if (risk.some(o => o.recommendation === 'reject')) return 'reject'
  if (risk.length !== 1 || !['approve','reduce'].includes(risk[0].recommendation)) return 'defer'
  const votes = outputs.filter(o=>o.recommendation !== 'defer')
  const invalid = (n:number)=>!Number.isFinite(n)||n<0||n>100
  if (invalid(score) || votes.some(o=>invalid(o.score)||!['approve','reduce','reject'].includes(o.recommendation))) return 'defer'
  if (new Set(votes.map(o=>o.agent)).size <= outputs.length/2) return 'defer'
  if (score < 38) return 'reject'
  if (score < 52) return 'defer'
  if (score < 68 || risk[0].recommendation === 'reduce') return 'reduce'
  return 'execute'
}
