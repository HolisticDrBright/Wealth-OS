# Research gates

The research loop's job is **rejecting lucky strategies**, not finding them.
An AI or a person that tests ideas all night will find false winners, because
heavy optimization looks good even on noise. So every idea goes through gates
that code runs; no model computes or estimates a result. Most ideas fail, and
that is the system working.

Research never trades. A strategy that passes every gate changes nothing until
you decide to paper trade it (a manual registry edit, as always).

## What counts as an idea

One row in `strategy_trials` per distinct idea: strategy + parameter grid +
symbols. Every backtest you run, every walk-forward sweep and every validation
is logged, with how many parameter settings it tried. The luck tests charge
for **every setting of every idea**, so the bar rises as more is tried.

Ideas come from:

1. the library strategies (`lib/strategies/all-strategies.ts`), each on a
   small fixed set of symbols per asset class (`VALIDATION_UNIVERSES`);
2. research proposals (weekly ideation) that name a backtestable strategy and
   a parameter change — tested automatically, never twice;
3. backtests you run on the Backtests page (logged and counted; not judged).
   Distinct date windows and research settings produce distinct experiments.
   Older backtests logged without date windows cannot be reconstructed from
   the trial log alone. An unavailable trial count pauses validation and
   leaves the corresponding readiness gates unevaluated.

New alpha hypotheses from ideation must state their edge in **one sentence**
and name **who loses on the other side**; ideas that can't are dropped.

## The gates, in order

Cheap gates (seconds):

| # | Gate | Passes when |
|---|------|-------------|
| 1 | Clean data | at least one symbol survives the price checks (gaps, unexplained jumps, bad prints, stale data); failures are named |
| 2 | Enough history | 4 years of training plus 6 walk-forward windows fit before the locked-away data |
| 3 | No look-ahead | fills happen at the next bar's open and the engine never lets a future bar reach a decision |
| 4 | In-sample fit | Sharpe ≥ 1.0, and below 4.0 (higher is usually a leak or overfitting) |
| 5 | Parameter plateau | every neighbouring setting keeps ≥ 50% of the chosen setting's Sharpe; settings are picked from the middle of a plateau |
| 6 | Sample size | ≥ 100 round-trip trades |
| 7 | Costs ×2 | still profitable with trading costs doubled |
| 8 | Walk-forward | profitable in ≥ 5 of 6 windows, and out-of-sample Sharpe ≥ half of in-sample |
| 9 | Significance | t-statistic above the Bonferroni bar for every idea tried |
| 10 | Selection bias | deflated Sharpe ratio ≥ 0.95 (beats the luckiest of every idea tried, allowing for skew and fat tails) |

Slow gates (minutes; resumable across runs):

| # | Gate | Passes when |
|---|------|-------------|
| 11 | In-sample permutation | the same parameter search on 1,000 shuffled price paths does as well less than 1% of the time |
| 12 | Walk-forward permutation | shuffling everything after the first training window, 200 paths: p < 5% (under two years of walk-forward) or < 1% (two years or more) |

Last, and only if everything else passed:

| # | Gate | Passes when |
|---|------|-------------|
| 13 | Unseen data | Sharpe ≥ 0.5 on the locked-away last 30% of history |

**Locked-away data is spent once.** After any idea for a strategy and its
symbols has looked at it, a later idea for the same pair may only judge data
that arrived afterwards, and waits until there are at least 126 new trading
days.

A strategy that passed is **re-checked weekly** on the newest data
(walk-forward and its permutation test). If it fails, its verdict changes to
rejected.

Shuffled price paths keep each day's overnight gap and intraday shape (shuffled
separately), so they have the same statistics as the real market but no
patterns. If the search finds something just as good on those, the real
result was luck.

Every threshold is a product default in `lib/config/product-defaults.ts`.

## After research: paper must match walk-forward

When a strategy passes, the per-trade returns of its walk-forward test
windows are saved as what paper trading *should* look like
(`strategy_expectations`). The weekly retirement review then switches a
paper strategy off when, after at least 30 closed trades:

- its per-trade Sharpe after costs is under half of the test's, or
- its drawdown is more than twice the test's.

It is alerted like the other retirement rules ("Switched off: …"), keeps
being tracked, and can be turned back on. This only applies to strategies
with an expectation on file: validation passes record one automatically;
`npx tsx lib/workers/backtest/tier1-runner.ts --save-expectations` records the
tier-1 backtest's trades for the pipeline strategies it covers (a plain
backtest, so a stricter yardstick).
The two sources are stored separately. When both exist, the weekly review
uses the walk-forward expectation.

## Data checks before trading

The same price checks guard new paper trades and copies: a symbol whose
daily bars are more than 2 sessions old, or that shows a gap, an unexplained
jump or a bad price in the last 14 days, gets no NEW position until its prices
look right (exits are never blocked). Symbols without a daily series —
prediction markets, options — aren't judged. The kill switch also stops new
strategy positions once 50 are open (Core and Safety holdings don't count).

Backtests you run now say when a symbol had no real data and was filled with
synthetic (random) prices, list price-data issues, and note survivor bias
for stock universes.

## Sizing and trading costs

- **Volatility for sizing** is the larger of plain realized volatility and a
  fast EWMA estimate (λ = 0.94, half-life about 11 days), so a sudden spike
  shrinks new positions within days; a calm spell never grows them.
- **Costs grow with order size** (square-root law: impact ≈ σ_d·√(order /
  daily dollar volume)). Backtests and validation charge it on every fill,
  estimated from the 20 bars before the fill. New paper positions and copies
  are shrunk so expected impact stays under 50 bps — this only binds in thin
  markets. Validation reports each strategy's **capacity**: the order size at
  which impact alone would eat its average edge.

## Data

Validation uses real, dividend- and split-adjusted daily bars from Yahoo.
A symbol with no data is reported as missing, never filled with invented bars.
Universes are today's tickers, so backtests skip companies that later went
bankrupt (survivor bias) — the small, liquid ETF universes keep this small.

## Running it

Apply `20260704g_research_proposals.sql` if the proposal table is missing,
then `20260704u_strategy_trials.sql`, `20260704v_strategy_expectations.sql`,
and `20261209061443_research_queue_integrity.sql`, in that order. Give the
operator accounts confirmed email addresses and add those addresses to the
server-only `ADMIN_EMAILS` allowlist to enable the manual run button.
Install `20261209064008_manual_backtest_storage.sql` to support Backtests
on databases bootstrapped without the full base schema.

- **Daily**: the ops cron gives the queue up to `RESEARCH_CRON_BUDGET_MS` (20 s)
  and resumes next day.
- **Overnight** (recommended — the permutation tests take minutes per idea):

  ```
  npm run research:validate -- --minutes=480
  ```

  Needs `NEXT_PUBLIC_SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` in
  `.env.local`. Results are stamped with the git commit and a hash of the
  exact price data used.
- **On demand**: Strategies › Research gates › "Run the queue for 20 seconds"
  (operators only).

Cron, CLI and manual runs share a single expiring database lease. A busy
worker leaves the queue untouched. A stopped worker's saved progress can
resume once its lease is released or expires.

## Reproducibility and guardrails

- Every validation and every backtest you run is stamped with the git commit
  that computed it and a hash of the price data it used (trial rows: a hash
  of the in-sample price path, unchanged by dividend back-adjustment;
  backtest job `metadata.codeVersion` / `metadata.dataHash`: the exact bars),
  so any number can be rebuilt.
- A Claude Code hook (`.claude/hooks/guard.sh`, registered in
  `.claude/settings.json`) blocks Claude from editing an applied migration or
  writing a secrets file (`.env`, `.env.local`, …). New migrations and
  `*.example` templates are fine. To change an old migration on purpose,
  edit it yourself.

## Where to look

Strategies › Research gates: how many ideas survive each gate, the most
common reason ideas die, each idea's gate-by-gate results with p-values,
its capacity, and — when something passes — the one decision for you.

The morning brief (Home and Advisor) carries it in one line: ideas judged
this week, how many passed, where most die, symbols left out for bad data,
and the one decision when something passes.
