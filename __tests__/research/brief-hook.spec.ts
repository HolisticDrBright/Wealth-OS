/**
 * Paper review, Phase G+H+I:
 *  - the morning brief carries the research loop in one line, the one
 *    decision for you, and symbols left out for bad data;
 *  - a Claude Code hook blocks edits to applied migrations and secrets files.
 */

import { describe, it, expect } from 'vitest'
import { execFileSync } from 'child_process'
import { join } from 'path'
import { existsSync, readFileSync } from 'fs'
import { composeBrief, type BriefInputs } from '@/lib/advisory/brief'
import { researchReport, type ReportTrialRow } from '@/lib/research/research-report'

const base: BriefInputs = {
  checkupItems: [], bestNext: null, calendar: [], runbookBlockers: [], staleWarnings: [],
  killSwitchActive: false, deadWorkers: null,
  paper: { lastRunAt: null, reviewReady: 0, openPositions: 0, tracked: 0 },
  now: new Date('2026-12-08T12:00:00Z'),
}

describe('morning brief: research line', () => {
  it('no research data → no line, nothing else changes', () => {
    const b = composeBrief(base)
    expect(b.researchStatus).toBeNull()
    expect(b.moneyMoves).toEqual([])
  })

  it('survivors, rejections, the top reason, and one decision for you', () => {
    const b = composeBrief({
      ...base,
      research: {
        testedThisWeek: 47, passedThisWeek: 1, settingsTried: 1873,
        topReject: { gate: 'Walk-forward', count: 19 },
        decision: 'momentum passed every research gate on SPY — decide whether to paper trade it.',
        dataIssues: ['QQQ (last bar 2026-11-30 is 5 sessions old)'],
      },
    })
    expect(b.researchStatus).toContain('47 ideas judged this week, 1 passed')
    expect(b.researchStatus).toContain('most die at Walk-forward')
    expect(b.researchStatus).toContain('1,873 settings tried')
    expect(b.moneyMoves.find(m => m.id === 'research_decision')!.detail).toContain('decide whether to paper trade')
    expect(b.staleData.join(' ')).toContain('QQQ')
    expect(b.nothingUrgent).toBe(true)    // a research pass is a choice, not an emergency
  })
})

describe('research report: this week and data issues', () => {
  const now = new Date('2026-12-08T12:00:00Z')
  const row = (over: Partial<ReportTrialRow>): ReportTrialRow => ({
    fingerprint: Math.random().toString(36), strategy_id: 's', universe: ['SPY'], source: 'validation', combos: 1,
    verdict: 'fail', failed_gate: 'In-sample fit', reason: null, gates: [], progress: null,
    tested_at: '2026-12-07T00:00:00Z', updated_at: null, ...over,
  })
  it('counts only the last 7 days and names quarantined symbols once', () => {
    const r = researchReport([
      row({ progress: { dataIssues: [{ symbol: 'QQQ', date: '2026-12-07', kind: 'stale', detail: 'stale' }] } }),
      row({ verdict: 'pass', progress: { dataIssues: [{ symbol: 'QQQ', date: '2026-12-07', kind: 'stale', detail: 'stale' }] } }),
      row({ tested_at: '2026-11-01T00:00:00Z', progress: { dataIssues: [{ symbol: 'OLD', date: '2026-11-01', kind: 'gap', detail: 'gap' }] } }),
    ], now)
    expect(r.thisWeek).toEqual({ tested: 2, passed: 1 })
    expect(r.recentDataIssues).toEqual(['QQQ (stale)'])
  })
})

describe('Claude Code guard hook', () => {
  const root = process.cwd()
  const gitDir = process.platform === 'win32' ? execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim() : ''
  const gitBash = join(gitDir, '..', '..', '..', 'bin', 'bash.exe')
  const bash = process.platform === 'win32' && existsSync(gitBash) ? gitBash : 'bash'
  const run = (file: string): number => {
    try {
      const normalizedRoot = root.replaceAll('\\', '/')
      execFileSync(bash, ['./.claude/hooks/guard.sh'], {
        input: JSON.stringify({ tool_name: 'Edit', tool_input: { file_path: `${normalizedRoot}/${file}` } }),
        env: { ...process.env, CLAUDE_PROJECT_DIR: normalizedRoot }, stdio: ['pipe', 'pipe', 'pipe'],
      })
      return 0
    } catch (e) {
      return (e as { status: number }).status
    }
  }

  it('blocks editing an applied migration, allows a new one', () => {
    expect(run('supabase/migrations/20260704u_strategy_trials.sql')).toBe(2)
    expect(run('supabase/migrations/29991231_not_yet_written.sql')).toBe(0)
  })

  it('blocks secrets files, allows example templates and ordinary code', () => {
    expect(run('.env')).toBe(2)
    expect(run('.env.local')).toBe(2)
    expect(run('.env.local.example')).toBe(0)
    expect(run('lib/config/product-defaults.ts')).toBe(0)
  })

  it('is registered for every file-writing tool', () => {
    const settings = JSON.parse(readFileSync(join(root, '.claude', 'settings.json'), 'utf8'))
    const entry = settings.hooks.PreToolUse.find((h: { matcher: string }) => h.matcher.includes('Edit'))
    expect(entry.matcher).toBe('Edit|Write|MultiEdit|NotebookEdit')
    expect(entry.hooks[0].command).toContain('.claude/hooks/guard.sh')
  })
})
