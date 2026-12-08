'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { runResearchNowAction } from '@/lib/actions/research'

export function RunResearchButton() {
  const router = useRouter()
  const [pending, start] = useTransition()
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const run = () => start(async () => {
    setMsg(null)
    const res = await runResearchNowAction()
    setMsg({ ok: res.ok, text: res.message })
    router.refresh()
  })
  return (
    <div className="text-sm">
      <button
        className="min-h-[40px] rounded-lg border border-line-strong px-3 text-text-0 hover:bg-white/5 disabled:opacity-40"
        disabled={pending}
        onClick={run}
      >
        {pending ? 'Running for up to 20 seconds…' : 'Run the queue for 20 seconds'}
      </button>
      {msg && <p role={msg.ok ? 'status' : 'alert'} className={`mt-2 ${msg.ok ? 'text-text-1' : 'text-red-300'}`}>{msg.text}</p>}
    </div>
  )
}
