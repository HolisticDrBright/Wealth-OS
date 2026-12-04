import Link from 'next/link'
import { DollarSign, TrendingUp, Shield, Brain, ArrowRight } from 'lucide-react'

export default function LandingPage() {
  return (
    <div className="min-h-screen bg-background text-white">
      {/* Nav */}
      <nav className="flex items-center justify-between px-8 py-5 border-b border-line-strong">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-accent-cyan">
            <DollarSign className="h-5 w-5 text-bg-0" />
          </div>
          <span className="text-lg font-bold">Wealth OS</span>
        </div>
        <div className="flex items-center gap-4">
          <Link href="/login" className="text-sm text-text-1 hover:text-white transition-colors">
            Sign In
          </Link>
          <Link
            href="/signup"
            className="rounded-lg bg-accent-cyan px-4 py-2 text-sm font-medium text-bg-0 hover:brightness-110 transition-colors"
          >
            Get Started
          </Link>
        </div>
      </nav>

      {/* Hero */}
      <section className="flex flex-col items-center justify-center px-8 pt-24 pb-16 text-center">
        <div className="mb-6 inline-flex items-center gap-2 rounded-full border border-accent-cyan/30 bg-accent-cyan/10 px-4 py-1.5 text-xs text-accent-cyan">
          <span className="h-1.5 w-1.5 rounded-full bg-accent-cyan" />
          AI investment committee
        </div>
        <h1 className="max-w-3xl text-5xl font-bold leading-tight tracking-tight">
          See the reasoning behind your{' '}
          <span className="bg-gradient-to-r from-accent-cyan to-accent-violet bg-clip-text text-transparent">
            investment decisions
          </span>
        </h1>
        <p className="mt-6 max-w-xl text-lg text-text-1">
          Follow a signal from first observation to paper-trade outcome, then see how a proposed position fits your financial goals.
        </p>
        <div className="mt-10 flex items-center gap-4">
          <Link
            href="#decision"
            className="flex items-center gap-2 rounded-xl bg-accent-cyan px-6 py-3 text-sm font-semibold text-bg-0 hover:brightness-110 transition-colors"
          >
            Explore a decision <ArrowRight className="h-4 w-4" />
          </Link>
          <Link
            href="/login"
            className="flex items-center gap-2 rounded-xl border border-white/20 px-6 py-3 text-sm font-semibold text-gray-300 hover:bg-white/5 transition-colors"
          >
            Sign In
          </Link>
        </div>
      </section>

      <section id="decision" aria-labelledby="decision-title" className="mx-auto max-w-3xl scroll-mt-8 rounded-2xl border border-line-strong p-6">
        <p className="text-sm text-accent-cyan">Illustrative paper decision · fictional prices</p>
        <h2 id="decision-title" className="my-3 text-2xl font-bold">When a momentum signal reaches its risk limit</h2>
        <p>A breakout strategy flags a purchase at $100. The price has cleared its recent range, but another position already uses the strategy’s risk allowance.</p>
        <details className="mt-4 border-t border-line-strong pt-4">
          <summary className="cursor-pointer font-semibold">See the decision and outcome</summary>
          <p className="mt-3">The committee passes. At the simulated exit of $97, a $1,000 long position would have lost $30 before costs. Passing left the allocation in cash. Had the price risen, passing would have missed the gain.</p>
          <p className="mt-2 text-sm text-text-1">Your signed-in review compares recorded paper positions and tracked passes using their actual entry and exit prices.</p>
        </details>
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
              color: 'text-accent-violet',
              bg: 'bg-accent-violet/10',
            },
            {
              icon: Shield,
              title: 'Budget & Goals',
              description: 'Set spending limits, track categories, and work toward financial milestones.',
              color: 'text-emerald-400',
              bg: 'bg-emerald-500/10',
            },
            {
              icon: Brain,
              title: 'AI Tax Advisor',
              description: 'Get personalized strategies to minimize taxes and maximize after-tax returns.',
              color: 'text-amber-400',
              bg: 'bg-amber-500/10',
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

      {/* Footer */}
      <footer className="border-t border-line-strong px-8 py-6 text-center text-xs text-gray-600">
        © 2026 Wealth OS. Built to help you build wealth.
      </footer>
    </div>
  )
}
