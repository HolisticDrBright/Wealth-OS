import type { ReactNode } from 'react'

type Props = {
  asset: string
  context: string
  decision: string
  impact: string
  evidence: ReactNode
}

export function PaperDecisionCard({ asset, context, decision, impact, evidence }: Props) {
  return (
    <article className="rounded-2xl border border-line-strong bg-bg-2 p-5">
      <div className="flex flex-wrap items-center gap-2 text-xs text-text-1">
        <span className="rounded border border-line-strong px-2 py-1 font-semibold">Paper</span>
        <span>{context}</span>
      </div>
      <h3 className="mt-3 text-xl font-semibold text-text-0">{asset} · {decision}</h3>
      <p className="mt-2 font-mono text-sm text-text-0">{impact}</p>
      <details className="mt-4 border-t border-line pt-3">
        <summary className="cursor-pointer text-sm font-medium text-accent-cyan">Decision evidence</summary>
        <div className="mt-3 space-y-2 text-sm leading-relaxed text-text-1">{evidence}</div>
      </details>
    </article>
  )
}
