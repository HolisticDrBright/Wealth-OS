/**
 * Research gates (paper review) — pro mode. Every strategy idea tried, and
 * how far it got: the attrition funnel, then each idea's gate-by-gate
 * results with p-values, in plain language. Research only — nothing on this
 * page trades or changes a strategy's status.
 */

import { getResearchReport } from '@/lib/actions/research'
import { getUiMode } from '@/lib/actions/ui-prefs'
import { RunResearchButton } from './RunResearchButton'

const VERDICT: Record<string, { label: string; tone: string }> = {
  pass: { label: 'Passed', tone: 'text-emerald-300' },
  fail: { label: 'Rejected', tone: 'text-orange-300' },
  running: { label: 'Testing', tone: 'text-sky-300' },
  waiting: { label: 'Waiting for new data', tone: 'text-sky-300' },
  error: { label: 'Could not test', tone: 'text-text-1' },
}

export default async function ResearchPage() {
  if ((await getUiMode()) !== 'pro') {
    return <div className="mx-auto max-w-2xl px-4 py-10 text-sm text-text-1">Research gates live in Pro mode.</div>
  }
  const { available, report, canRun } = await getResearchReport()

  return (
    <div className="mx-auto max-w-6xl space-y-6 px-4 py-6">
      <div>
        <h1 className="text-2xl font-bold text-text-0">Research gates</h1>
        <p className="mt-1 text-sm text-text-1">
          Testing ideas all night finds false winners, so this loop&apos;s job is rejecting lucky strategies. Code runs every backtest and
          every number; most ideas fail, and every one is logged so the luck tests charge for it. A pass changes nothing by itself —
          paper trading a strategy stays your decision.
        </p>
      </div>

      {!available || !report ? (
        <p className="rounded-lg border border-line-strong p-3 text-sm text-text-1">
          The trial log isn&apos;t available yet (migration 20260704u not applied).
        </p>
      ) : (
        <>
          {report.decision && (
            <p className="rounded-lg border border-emerald-500/40 bg-emerald-950/20 p-3 text-sm text-emerald-100">{report.decision}</p>
          )}

          <section className="grid grid-cols-2 gap-3 md:grid-cols-3">
            {[
              ['Ideas logged', report.ideasLogged.toLocaleString()],
              ['Settings tried (what luck is charged for)', report.settingsTried.toLocaleString()],
              ['Most common reason ideas die', report.topReject ? `${report.topReject.gate} (${report.topReject.count})` : '—'],
            ].map(([k, v]) => (
              <div key={k} className="rounded-xl border border-line-strong bg-white/[0.03] p-3">
                <p className="text-xs text-text-1">{k}</p>
                <p className="mt-1 font-mono text-lg text-text-0">{v}</p>
              </div>
            ))}
          </section>

          <section className="rounded-xl border border-line-strong p-4">
            <h2 className="text-sm font-semibold text-text-0">How many ideas survive each gate</h2>
            <ol className="mt-3 space-y-2">
              {report.funnel.map(step => {
                const top = Math.max(1, report.funnel[0].count)
                return (
                  <li key={step.label} className="grid grid-cols-[minmax(0,14rem)_1fr_3rem] items-center gap-3 text-sm">
                    <span className="text-text-1">{step.label}</span>
                    <span className="h-3 rounded bg-white/5" aria-hidden>
                      <span className="block h-3 rounded bg-sky-400/70" style={{ width: `${(step.count / top) * 100}%` }} />
                    </span>
                    <span className="text-right font-mono text-text-0">{step.count}</span>
                  </li>
                )
              })}
            </ol>
          </section>

          {canRun && <RunResearchButton />}

          <section className="space-y-3">
            <h2 className="text-sm font-semibold text-text-0">Ideas</h2>
            {report.ideas.length === 0 && (
              <p className="text-sm text-text-1">No ideas validated yet. The daily ops job works through the queue a little each day; run it overnight with <code>npm run research:validate</code>.</p>
            )}
            {report.ideas.map(idea => {
              const v = VERDICT[idea.verdict] ?? VERDICT.running
              return (
                <details key={idea.fingerprint} className="rounded-xl border border-line-strong p-3">
                  <summary className="flex cursor-pointer flex-wrap items-baseline gap-x-3 gap-y-1 text-sm">
                    <span className="font-medium text-text-0">{idea.strategyId}</span>
                    <span className="text-text-1">{idea.universe.join(', ')}</span>
                    <span className={v.tone}>{v.label}</span>
                    {idea.failedGate && <span className="text-text-1">at {idea.failedGate}</span>}
                    {idea.when && <span className="ml-auto text-xs text-text-1">{idea.when.slice(0, 10)}</span>}
                  </summary>
                  {(idea.reason || idea.progress) && <p className="mt-2 text-sm text-text-1">{idea.progress ?? idea.reason}</p>}
                  {idea.capacityUsd != null && (
                    <p className="mt-1 text-xs text-text-1">
                      Capacity: around ${Math.round(idea.capacityUsd).toLocaleString()} per trade before market impact eats the average edge.
                    </p>
                  )}
                  {idea.gates.length > 0 && (
                    <div className="mt-3 overflow-x-auto">
                      <table className="w-full min-w-[640px] text-left text-xs">
                        <thead className="text-text-1">
                          <tr><th className="py-1 pr-3">Gate</th><th className="py-1 pr-3">Needed</th><th className="py-1 pr-3">Result</th><th className="py-1">p-value</th></tr>
                        </thead>
                        <tbody>
                          {idea.gates.map(g => (
                            <tr key={g.name} className="border-t border-line-strong/50 align-top">
                              <td className={`py-1 pr-3 ${g.pass ? 'text-emerald-300' : g.evaluable ? 'text-orange-300' : 'text-text-1'}`}>
                                {g.pass ? '✓' : g.evaluable ? '✗' : '–'} {g.name}
                              </td>
                              <td className="py-1 pr-3 text-text-1">{g.required}</td>
                              <td className="py-1 pr-3 text-text-0">{g.actual}</td>
                              <td className="py-1 font-mono text-text-1">{g.pValue == null ? '' : g.pValue < 0.001 ? g.pValue.toExponential(1) : g.pValue.toFixed(3)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </details>
              )
            })}
          </section>
        </>
      )}
    </div>
  )
}
