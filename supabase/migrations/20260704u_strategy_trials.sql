-- ─── strategy_trials: every strategy idea ever tried (research gates) ────────
-- Try enough worthless strategies and the best one looks good by luck. The
-- luck tests (Bonferroni t-test, deflated Sharpe) must therefore charge a
-- result for EVERY idea tried — every backtest a person runs, every
-- parameter sweep, every validation run — not just the strategies that
-- survived. One row per distinct idea (fingerprint = strategy + parameters
-- + symbols); `combos` counts the parameter settings it swept.
--
-- The row also carries the validation verdict, the gate-by-gate results, the
-- resumable progress of the slow permutation tests, and the code version and
-- data hash that make the result rebuildable. Research data only: nothing
-- here trades or changes a maturity status.

CREATE TABLE IF NOT EXISTS public.strategy_trials (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  fingerprint       text NOT NULL UNIQUE,
  strategy_id       text NOT NULL,
  params            jsonb NOT NULL DEFAULT '{}',
  universe          text[] NOT NULL DEFAULT '{}',
  source            text NOT NULL
                      CHECK (source IN ('backtest','walk_forward','validation','research_proposal')),
  proposal_id       uuid REFERENCES public.research_proposals(id) ON DELETE SET NULL,
  combos            integer NOT NULL DEFAULT 1 CHECK (combos >= 1),
  -- Per-period (daily) Sharpe of the chosen setting — feeds the across-trial
  -- Sharpe variance the deflated Sharpe ratio needs.
  sharpe_per_period numeric,
  periods           integer,
  round_trips       integer,
  verdict           text CHECK (verdict IN ('running','pass','fail','error')),
  failed_gate       text,
  reason            text,
  gates             jsonb NOT NULL DEFAULT '[]',
  progress          jsonb NOT NULL DEFAULT '{}',
  -- Last day of locked-away data this idea has looked at. Out-of-sample data
  -- is spent once: a re-test may only judge data AFTER this date.
  holdout_end       date,
  code_version      text,
  data_hash         text,
  tested_at         timestamptz
);

ALTER TABLE public.strategy_trials ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "read strategy trials" ON public.strategy_trials;
CREATE POLICY "read strategy trials" ON public.strategy_trials FOR SELECT
  USING (auth.role() = 'authenticated' OR auth.role() = 'service_role');

DROP POLICY IF EXISTS "service writes strategy trials" ON public.strategy_trials;
CREATE POLICY "service writes strategy trials" ON public.strategy_trials FOR ALL
  USING (auth.role() = 'service_role')
  WITH CHECK (auth.role() = 'service_role');

CREATE INDEX IF NOT EXISTS strategy_trials_verdict_idx
  ON public.strategy_trials(verdict, updated_at DESC);
CREATE INDEX IF NOT EXISTS strategy_trials_strategy_idx
  ON public.strategy_trials(strategy_id, created_at DESC);
