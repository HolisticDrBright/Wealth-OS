import { PaperDecisionCard } from '@/components/wealth/PaperDecisionCard'
import Link from 'next/link'
import { DollarSign, TrendingUp, Shield, Brain, ArrowRight } from 'lucide-react'

export default function LandingPage() {
  return (
    <div className="min-h-screen bg-background text-white">
      {/* Nav */}
      <nav className="flex items-center justify-between flex-wrap gap-3 px-4 sm:px-8 py-5 border-b border-line-strong">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-accent-cyan">
            <DollarSign className="h-5 w-5 text-bg-0" />
          </div>
          <span className="text-lg font-bold">Wealth OS</span>
        </div>
        <div className="flex items-center gap-4">
          <Link href="/login" className="text-sm text-text-1 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent-cyan hover:text-white transition-colors">
            Sign In
          </Link>
          <Link
            href="/signup"
            className="rounded-lg bg-accent-cyan px-4 py-2 text-sm font-medium text-bg-0 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent-cyan hover:brightness-110 transition-colors"
          >
            Get Started
          </Link>
        </div>
      </nav>

      <main>
      <section className="flex flex-col items-center justify-center px-5 pt-12 sm:pt-24 pb-12 text-center">
        <div className="mb-6 inline-flex items-center gap-2 rounded-full border border-accent-cyan/30 bg-accent-cyan/10 px-4 py-1.5 text-xs text-accent-cyan">
          <span className="h-1.5 w-1.5 rounded-full bg-accent-cyan" />
          Net worth · Spending · Goals
        </div>
        <h1 className="max-w-3xl text-4xl sm:text-5xl font-bold leading-tight tracking-tight">
          See where your money{' '}
          <span className="bg-gradient-to-r from-accent-cyan to-accent-violet bg-clip-text text-transparent">
            is going.
          </span>
        </h1>
        <p className="mt-6 max-w-xl text-lg text-text-1">
          Review what you own and owe, compare spending with your budget, and see how close you are to your next goal.
        </p>
        <div className="mt-8 flex w-full max-w-sm flex-col sm:flex-row justify-center gap-3">
          <Link
            href="/signup"
            className="flex min-h-12 items-center justify-center gap-2 rounded-xl bg-accent-cyan px-6 py-3 text-sm font-semibold text-bg-0 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent-cyan hover:brightness-110 transition-colors"
          >
            Create account <ArrowRight className="h-4 w-4" />
          </Link>
          <Link
            href="/login"
            className="flex min-h-12 items-center justify-center gap-2 rounded-xl border border-white/20 px-6 py-3 text-sm font-semibold text-gray-300 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent-cyan hover:bg-white/5 transition-colors"
          >
            Sign In
          </Link>
        </div>
        <a href="#decision" className="mt-5 text-sm text-accent-cyan underline">Explore a sample investment decision</a>
      </section>

      <section id="decision" aria-label="Example decision" className="mx-auto max-w-3xl scroll-mt-6 px-4">
        <PaperDecisionCard asset="Example stock" context="Fictional walkthrough" decision="Passed on breakout"
          impact="$30 loss avoided per $1,000 in this example"
          evidence={<><p>The signal fired at $100. Another holding already used the strategy’s risk allowance, so the committee passed.</p>
            <p>The simulated exit was $97. Buying ten shares would have lost $30 before costs. The cash allocation held its value.</p></>} />
      </section>

      {/* Features */}
      <section className="px-8 py-16">
        <div className="mx-auto max-w-5xl grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
          {[
            {
              icon: DollarSign,
              title: 'Net Worth Tracking',
              description: 'Monitor all your assets and liabilities with real-time updates and historical trends.',
              color: 'text-accent-cyan',
              bg: 'bg-accent-cyan/10',
            },
            {
              icon: TrendingUp,
              title: 'Portfolio Intelligence',
              description: 'Track stocks, crypto, real estate, and more with performance analytics.',
              color: 'text-text-1',
              bg: 'bg-fill',
            },
            {
              icon: Shield,
              title: 'Budget & Goals',
              description: 'Set spending limits, track categories, and work toward financial milestones.',
              color: 'text-text-1',
              bg: 'bg-fill',
            },
            {
              icon: Brain,
              title: 'AI Tax Advisor',
              description: 'Get personalized strategies to minimize taxes and maximize after-tax returns.',
              color: 'text-text-1',
              bg: 'bg-fill',
            },
          ].map(({ icon: Icon, title, description, color, bg }) => (
            <div key={title} className="rounded-xl border border-line-strong bg-white/5 p-6">
              <div className={`inline-flex h-10 w-10 items-center justify-center rounded-xl ${bg} mb-4`}>
                <Icon className={`h-5 w-5 ${color}`} />
              </div>
              <h3 className="text-base font-semibold text-white mb-2">{title}</h3>
              <p className="text-sm text-text-1 leading-relaxed">{description}</p>
            </div>
          ))}
        </div>
      </section>

      </main>
      <footer className="border-t border-line-strong px-8 py-6 text-center text-xs text-text-1">
        © 2026 Wealth OS. Built to help you build wealth.
      </footer>
    </div>
  )
}
