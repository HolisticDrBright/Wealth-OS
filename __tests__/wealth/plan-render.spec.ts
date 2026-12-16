import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { it, expect } from 'vitest'
import { summarize } from '@/lib/wealth/plan'
import { Plan } from '@/app/(app)/plan/plan'

it('renders a blank financial review without fabricating a balance',()=>{
  const month='2026-11'
  const html=renderToStaticMarkup(createElement(Plan,{report:summarize([],[],month),month}))
  expect(html).toContain('Your money plan')
  expect(html).toContain('Unavailable')
  expect(html).not.toContain('$0.00')
  expect(html).toContain('Complete all seven')
})
