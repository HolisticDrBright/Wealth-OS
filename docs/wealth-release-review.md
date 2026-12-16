# Wealth OS release review

## Release decision

Keep this revision in paper mode. A local build, test balances and reconciled quantities do not establish investment performance or commercial readiness. The dedicated Free project has the empty paper-mode baseline and beta migration. No financial providers or customer accounts were connected during installation.

## New environments

From the repository root, capture stdout from node scripts/wealth-baseline.mjs as UTF-8 SQL and execute as a single transaction on a fresh Supabase project. Apply 20261217_wealth_beta.sql separately, then later migrations in order. Never replay the baseline against existing installations. The baseline generator orders the paper tables ahead of dependencies, skips superseded catalog definitions, removes historical table resets, omits a time-dependent generated tax flag and tightens grants. Check holding periods at the date of sale. Historical files stay untouched.

Use the public project URL and publishable client key in NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY. Keep LIVE_TRADING_ENABLED and ALPACA_LIVE false. Configure server credentials separately only for approved jobs. Confirm owner access, data isolation, recovery and user sign-in end to end before inviting testers.

WEALTH_PRIVATE_BETA=true checks authenticated web sessions against unexpired, unrevoked wealth_beta rows provisioned by an administrator. This switch is off by default. It does not restrict Supabase signup, direct database API access or independently authenticated bearer endpoints. Disable public registration, review those channels and test invite, expiry and revocation before external beta. No billing activation is included.

For automatic local reading on each plan load, set WEALTH_BRIGHT_OWNER_ID to the operator's exact authenticated UUID and WEALTH_BRIGHT_EXPORT_DIR to a trusted, absolute local directory containing YYYY-MM.json for the previous UTC month. Provide only aggregate business feeds, under 500 KB. Export creation remains a separate Bright OS step. Preview and verify the period, dates, duplicate sources and selected business before saving. Other users never receive the file. No unattended login or shared patient data.

The review uses deterministic rules. The market summary uses the last twelve available observations. A missing series suppresses the summary. Cost scenarios use closed paper positions and an additional hurdle. A larger sample is no proof of an edge. Expense reductions are session entries. The privacy toggle hides plan contents only and is not a session lock.

## Existing installations and rollback

1. Start with a disposable clone of the target schema. Check for existing duplicate pairs of user_id and trader_trade_id in user_copied_positions, excluding null trade IDs. Investigate duplicates without deleting records. A duplicate prevents index creation.
2. Apply missing incremental migrations in filename order after checking the current schema. Verify service_role access to transactions and alerts and permission to run refresh_wealth_reviews. Check with two signed-in accounts that one cannot read or change the other's records. Confirm anonymous access is denied.
3. Exercise two concurrent PostgreSQL sessions for one user and two different trade IDs. A first pending reservation of 60 against a 100 cap must prevent a second reservation of 41. Verify retry, rollback, repeated source, simultaneous date rollover, timeouts and reconciliation against the broker. The embedded fixture is single-session. Do not assume it certifies production contention.
4. Run refresh_wealth_reviews twice in isolation as service_role. Confirm one in-app alert per participating account for the preceding UTC month. Modify the prior month's test transaction and rerun. The amount should change without another alert. Months without valid postings do not generate zero-income reports. Check the deployment's daily job history separately. Do not trigger unrelated trading jobs for a test.
5. For rollback, disable affected jobs, revert the app revision, retain the audit records and freeze trading. Back up the books and reports before any schema reversal. Do not remove reservation protections from an executing system.

## Integrations

- Bright OS. In a signed-in Bright OS operator session the business endpoint is /api/business?month=YYYY-MM. The Wealth OS business worksheet accepts its JSON response or just the shared feeds. Only aggregate Jane and Practice Better receipts and refunds plus paid affiliate revenue are prefilled. Confirm dates and overlapping sources before saving. No patient-level records, tokens or raw file are needed. This is a local user-initiated import. Household records stay separate.
- Plaid. Check missing balances, incomplete snapshots, sign-in errors, USD coverage, reconnect and explicit disconnect in the provider sandbox. The daily task reads account balances. Transaction reporting uses records in the transactions table. Confirm coverage against statements before trusting summaries.
- Brokerage. The operations watchdog uses a dedicated Alpaca account only when WEALTH_ALPACA_OWNER_ID and WEALTH_ALPACA_ACCOUNT_ID are configured alongside the existing server-only credentials. Verify that database owner and broker account belong together and the local ledger covers the full account starting from zero. Do not mix paper and funded history. Unknown order states, external transfers, splits, missing fills and more rows than the API returns can prevent reconciliation. Mismatches create a review alert and attempt a user halt in live mode. Verify the halt separately. No order correction or automatic resume. Other custodians require their own verified read-only adapters.
- Keep secrets in the runtime secret manager. Never expose service roles in a browser. Enforce least privilege, token rotation, redaction, deletion procedures and access logs. Verify retention and vendor data handling for financial records before onboarding customers.

## Product and compliance sign-off

| Owner | Evidence to retain before launch |
| --- | --- |
| Securities counsel | Written classification of each paid advisory, discretionary, signal, copy trading and referral feature by jurisdiction. Registration, disclosures, conflicts, custody and recordkeeping assessment. |
| Tax professional | Validate lot selection, adjusted basis, household and retirement-account coverage, carryforwards, applicable state rules and estimated-payment assumptions. Operating results are management summaries, not filed returns. |
| Investment lead | Dated broker statements, opening holdings, transfers, fills, fees, dividends and benchmark series. Reconcile ending balances independently. Document methodology, survivor bias, benchmark selection and drawdown. Separate hypothetical, paper and actual results. |
| Operations | Access and recovery drills, stale feed tests, idempotency under concurrency, kill switch verification, support escalation and incident notices. |
| Product | Test mobile, keyboard, assistive technology, consent, account unlinking, export and cancellation. Review claims before publishing. No claims of guaranteed returns or verified tax savings. |

Regulatory review references include [SEC Form ADV and IARD FAQs](https://www.sec.gov/about/divisions-offices/division-investment-management/electronic-filing-investment-advisers-iard/frequently-asked-questions-form-adv-iard) and [SEC marketing compliance FAQs](https://www.sec.gov/rules-regulations/staff-guidance/division-investment-management-frequently-asked-questions/marketing-compliance-frequently-asked-questions). These questions require qualified review of the actual product and business model.

## Reproducible local tests

Use Node 24. Run scripts/check-wealth-db.mjs with @electric-sql/pglite available or PGLITE_MODULE set to its file URL. It creates an in-memory database with synthetic users. For browser validation build and start Next on 127.0.0.1 port 3847 using NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321 and a placeholder public key. With that same URL in the process environment, run scripts/check-wealth-browser.cjs with playwright-core installed or PLAYWRIGHT_MODULE set to its module path and CHROME_PATH pointing to an isolated Chromium executable. Use only a synthetic local deployment. The test creates a loopback fixture on port 54321 and never needs real credentials.
