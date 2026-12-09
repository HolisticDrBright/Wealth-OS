BEGIN;

-- Apply after 20260704u and 20260704v. Preserve both types of expectations.
ALTER TABLE public.strategy_expectations DROP CONSTRAINT strategy_expectations_pkey;
ALTER TABLE public.strategy_expectations ADD PRIMARY KEY (strategy_key, source);

GRANT SELECT ON public.strategy_trials, public.strategy_expectations TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.strategy_trials, public.strategy_expectations TO service_role;
GRANT SELECT, UPDATE ON public.research_proposals TO service_role;

-- A short database lease spans the price fetch and computation without keeping a transaction open.
CREATE TABLE IF NOT EXISTS public.research_queue_lease (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  owner uuid NOT NULL,
  expires_at timestamptz NOT NULL
);
ALTER TABLE public.research_queue_lease ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.research_queue_lease FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.research_queue_lease TO service_role;

CREATE OR REPLACE FUNCTION public.claim_research_queue(worker uuid) RETURNS boolean
LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $$
  WITH claimed AS (
    INSERT INTO public.research_queue_lease AS lease (owner, expires_at)
    VALUES (worker, clock_timestamp() + interval '2 minutes')
    ON CONFLICT (singleton) DO UPDATE SET owner = EXCLUDED.owner, expires_at = EXCLUDED.expires_at
    WHERE lease.expires_at <= clock_timestamp()
    RETURNING 1
  )
  SELECT EXISTS (SELECT FROM claimed);
$$;

CREATE OR REPLACE FUNCTION public.renew_research_queue(worker uuid) RETURNS boolean
LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $$
  WITH renewed AS (
    UPDATE public.research_queue_lease SET expires_at = clock_timestamp() + interval '2 minutes'
    WHERE owner = worker AND expires_at > clock_timestamp()
    RETURNING 1
  )
  SELECT EXISTS (SELECT FROM renewed);
$$;

CREATE OR REPLACE FUNCTION public.release_research_queue(worker uuid) RETURNS void
LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $$
  DELETE FROM public.research_queue_lease WHERE owner = worker;
$$;

-- Fence late writes from expired workers and commit the verdict and baseline together.
CREATE OR REPLACE FUNCTION public.save_research_checkpoint(worker uuid, trial jsonb, expectation jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  target public.strategy_trials;
BEGIN
  PERFORM 1 FROM public.research_queue_lease
  WHERE owner = worker AND expires_at > clock_timestamp() FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;

  target := jsonb_populate_record(NULL::public.strategy_trials, trial);
  UPDATE public.strategy_trials SET
    verdict = target.verdict, failed_gate = target.failed_gate, reason = target.reason,
    gates = target.gates, progress = target.progress, sharpe_per_period = target.sharpe_per_period,
    periods = target.periods, round_trips = target.round_trips, holdout_end = target.holdout_end,
    data_hash = target.data_hash, code_version = target.code_version,
    tested_at = coalesce(target.tested_at, tested_at), updated_at = clock_timestamp()
  WHERE fingerprint = target.fingerprint;
  IF NOT FOUND THEN RETURN false; END IF;

  IF expectation IS NOT NULL THEN
    INSERT INTO public.strategy_expectations
      (strategy_key, source, trade_returns, per_trade_sharpe, max_drawdown, trades, trial_fingerprint, recorded_at)
    SELECT target.strategy_id, 'validation', e.trade_returns, e.per_trade_sharpe, e.max_drawdown,
      e.trades, target.fingerprint, clock_timestamp()
    FROM jsonb_populate_record(NULL::public.strategy_expectations, expectation) AS e
    ON CONFLICT (strategy_key, source) DO UPDATE SET
      trade_returns = EXCLUDED.trade_returns, per_trade_sharpe = EXCLUDED.per_trade_sharpe,
      max_drawdown = EXCLUDED.max_drawdown, trades = EXCLUDED.trades,
      trial_fingerprint = EXCLUDED.trial_fingerprint, recorded_at = EXCLUDED.recorded_at;
  END IF;
  RETURN true;
END;
$$;

-- One database snapshot avoids PostgREST row limits and inconsistent paged totals.
CREATE OR REPLACE FUNCTION public.research_trial_stats()
RETURNS TABLE(trials bigint, sr_variance double precision, rows bigint)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT coalesce(sum(combos), 0), var_samp(sharpe_per_period)::double precision, count(*)
  FROM public.strategy_trials;
$$;

REVOKE ALL ON FUNCTION public.claim_research_queue(uuid), public.renew_research_queue(uuid), public.release_research_queue(uuid),
  public.save_research_checkpoint(uuid, jsonb, jsonb), public.research_trial_stats()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_research_queue(uuid), public.renew_research_queue(uuid), public.release_research_queue(uuid),
  public.save_research_checkpoint(uuid, jsonb, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.research_trial_stats() TO authenticated, service_role;

COMMIT;
