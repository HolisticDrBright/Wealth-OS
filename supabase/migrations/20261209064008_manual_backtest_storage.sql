BEGIN;

CREATE TABLE IF NOT EXISTS public.backtest_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  strategy_id text,
  name text NOT NULL,
  description text,
  symbols text[] NOT NULL DEFAULT '{}',
  asset_class text DEFAULT 'stock',
  start_date date NOT NULL,
  end_date date NOT NULL,
  initial_capital_usd numeric(15,2) DEFAULT 100000,
  rebalance_frequency text DEFAULT 'none' CHECK (rebalance_frequency IN ('none','daily','weekly','monthly')),
  benchmark_symbol text DEFAULT 'SPY',
  status text DEFAULT 'pending' CHECK (status IN ('pending','running','completed','failed')),
  started_at timestamptz,
  completed_at timestamptz,
  error_message text,
  metadata jsonb DEFAULT '{}',
  created_at timestamptz DEFAULT now()
);

-- Older full-schema installs used a foreign key to saved strategies. The API
-- now sends registry keys. Keep existing UUID values as text during conversion.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns WHERE table_schema = 'public'
      AND table_name = 'backtest_jobs' AND column_name = 'strategy_id' AND data_type = 'uuid'
  ) THEN
    ALTER TABLE public.backtest_jobs DROP CONSTRAINT IF EXISTS backtest_jobs_strategy_id_fkey;
    ALTER TABLE public.backtest_jobs ALTER COLUMN strategy_id TYPE text USING strategy_id::text;
  END IF;
END;
$$;

CREATE TABLE IF NOT EXISTS public.backtest_results (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL UNIQUE REFERENCES public.backtest_jobs(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  total_return_pct numeric(12,4),
  annualized_return_pct numeric(12,4),
  benchmark_return_pct numeric(12,4),
  alpha numeric(10,4),
  beta numeric(10,4),
  sharpe_ratio numeric(10,4),
  sortino_ratio numeric(10,4),
  max_drawdown_pct numeric(10,4),
  max_drawdown_duration_days int,
  win_rate_pct numeric(10,4),
  profit_factor numeric(10,4),
  total_trades int DEFAULT 0,
  winning_trades int DEFAULT 0,
  losing_trades int DEFAULT 0,
  avg_win_usd numeric(12,2),
  avg_loss_usd numeric(12,2),
  final_portfolio_value_usd numeric(15,2),
  equity_curve jsonb DEFAULT '[]',
  monthly_returns jsonb DEFAULT '{}',
  trade_log jsonb DEFAULT '[]',
  created_at timestamptz DEFAULT now()
);

CREATE INDEX IF NOT EXISTS backtest_jobs_user_created_idx ON public.backtest_jobs (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS backtest_results_user_idx ON public.backtest_results (user_id);
ALTER TABLE public.backtest_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.backtest_results ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users manage own backtests" ON public.backtest_jobs;
DROP POLICY IF EXISTS "Users view own backtest results" ON public.backtest_results;
DROP POLICY IF EXISTS "read own backtest jobs" ON public.backtest_jobs;
DROP POLICY IF EXISTS "read own backtest results" ON public.backtest_results;
CREATE POLICY "read own backtest jobs" ON public.backtest_jobs FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()));
CREATE POLICY "read own backtest results" ON public.backtest_results FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()));
REVOKE ALL ON public.backtest_jobs, public.backtest_results FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.backtest_jobs, public.backtest_results TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.backtest_jobs, public.backtest_results TO service_role;

COMMIT;
