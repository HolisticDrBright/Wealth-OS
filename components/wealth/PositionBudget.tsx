'use client'

import { useState } from 'react'

const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })

export function PositionBudget() {
  const [amounts, setAmounts] = useState(['', '', ''])
  const valid = amounts.every(value => value.trim() !== '' && Number.isFinite(Number(value)) && Number(value) >= 0)
  const [cash, reserved, position] = amounts.map(Number)
  const remaining = cash - reserved - position

  return (
    <details className="m-5 rounded-xl border border-line-strong p-4">
      <summary className="cursor-pointer font-semibold">Can my cash cover this position?</summary>
      <p className="my-3 text-sm text-text-1">Enter current cash and the amount set aside for bills, taxes and goals over the same period.</p>
      <div className="grid gap-3 sm:grid-cols-3">
        {['Liquid cash ($)', 'Reserved for obligations and goals ($)', 'Proposed purchase ($)'].map((label, index) => (
          <label key={label} className="grid gap-1 text-sm">{label}
            <input type="number" min="0" step="0.01" value={amounts[index]} className="min-w-0 rounded border border-line-strong bg-background p-2"
              onChange={event => setAmounts(amounts.map((value, i) => i === index ? event.target.value : value))} />
          </label>
        ))}
      </div>
      <p aria-live="polite" className="mt-3">{valid
        ? `Available before purchase: ${dollars.format(cash - reserved)}. ${remaining < 0 ? 'Shortfall after purchase' : 'Remaining after purchase'}: ${dollars.format(Math.abs(remaining))}.`
        : 'Enter three nonnegative amounts to see the impact.'}</p>
    </details>
  )
}
