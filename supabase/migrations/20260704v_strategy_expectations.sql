-- ─── strategy_expectations: what paper trading SHOULD look like ─────────────
-- A strategy that stops behaving like its tests is switched off first and
-- investigated second. One row per strategy: the per-trade returns its
-- walk-forward test windows produced (or, if recorded on purpose, its tier-1
-- backtest), from which the expected per-trade Sharpe and drawdown are
-- computed. The weekly retirement review compares paper trading with it:
-- paper Sharpe below half of it, or a drawdown over twice it, switches the
-- strategy's paper trading off (never a maturity change, never more trading).

CREATE TABLE IF NOT EXISTS public.strategy_expectations (
  strategy_key      text PRIMARY KEY,
  source            text NOT NULL CHECK (source IN ('validation','tier1_backtest')),
  trade_returns     jsonb NOT NULL DEFAULT '[]',
  per_trade_sharpe  numeric,
  max_drawdown      numeric,
  trades            integer NOT NULL DEFAULT 0,
  trial_fingerprint text,
  recorded_at       timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.strategy_expectations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "read strategy expectations" ON public.strategy_expectations;
CREATE POLICY "read strategy expectations" ON public.strategy_expectations FOR SELECT
  USING (auth.role() = 'authenticated' OR auth.role() = 'service_role');

DROP POLICY IF EXISTS "service writes strategy expectations" ON public.strategy_expectations;
CREATE POLICY "service writes strategy expectations" ON public.strategy_expectations FOR ALL
  USING (auth.role() = 'service_role')
  WITH CHECK (auth.role() = 'service_role');
