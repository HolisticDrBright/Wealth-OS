import { afterEach, describe, expect, it, vi } from 'vitest'

const { getUser, createAdminClient, getUiMode, runResearchValidation } = vi.hoisted(() => ({
  getUser: vi.fn(),
  createAdminClient: vi.fn(),
  getUiMode: vi.fn(async () => 'pro'),
  runResearchValidation: vi.fn(async () => ({ idle: true, steps: [], note: null })),
}))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ auth: { getUser } }) }))
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient }))
vi.mock('@/lib/actions/ui-prefs', () => ({ getUiMode }))
vi.mock('@/lib/research/validation-runner', () => ({ runResearchValidation }))

import { runResearchNowAction } from '@/lib/actions/research'

describe('manual research queue access', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.clearAllMocks()
  })

  it.each([
    ['', 'operator@example.test', '2026-12-01'],
    ['operator@example.test', 'other@example.test', '2026-12-01'],
    ['operator@example.test', 'operator@example.test', undefined],
  ])('requires a confirmed account on the configured allowlist', async (allowlist, email, confirmedAt) => {
    vi.stubEnv('ADMIN_EMAILS', allowlist)
    getUser.mockResolvedValue({ data: { user: { email, email_confirmed_at: confirmedAt } } })
    expect(await runResearchNowAction()).toMatchObject({ ok: false })
    expect(createAdminClient).not.toHaveBeenCalled()
  })

  it('allows a confirmed listed operator to start the queue', async () => {
    vi.stubEnv('ADMIN_EMAILS', '  operator@example.test ')
    getUser.mockResolvedValue({ data: { user: { email: 'Operator@example.test', email_confirmed_at: '2026-12-01' } } })
    expect(await runResearchNowAction()).toMatchObject({ ok: true })
    expect(runResearchValidation).toHaveBeenCalledOnce()
  })
})
