---
name: bright-engineering
description: Use for Wealth-OS feature planning, implementation, debugging, review, UI changes, security checks and release readiness. Select only relevant steps.
---

# Wealth-OS engineering
Follow AGENTS.md and inspect package scripts and existing tests first. Keep trivial edits small. Never publish a release or touch production data without authorization.

## Plan substantial changes
- Challenge the riskiest assumption with a concrete failure case. Ask only about unresolved choices that affect behavior or safety.
- Write a short spec with user outcome, non-goals, acceptance examples and failure states.
- Trace affected interfaces, data ownership and migration or rollback needs. Prefer existing patterns.
- For major designs seek a fresh reviewer when authorized, providing requirements and proposed design without advocacy. Otherwise perform a separate adversarial pass and label it self-review. Resolve findings before implementation.

## Build and diagnose
- For behavior changes add a failing test for one observable outcome, confirm the expected failure, implement the smallest fix, rerun and refactor. If automation is unavailable record a reproducible manual check.
- For bugs reproduce, isolate the first incorrect state, test one hypothesis at a time and retain a regression case.
- Review the final diff for unrelated edits, error handling, concurrency and compatibility. Rank findings by impact and cite locations.

## Verify by risk
- Exercise affected routes in a browser at mobile and desktop widths. Check loading, empty, failure and populated states plus console and network errors.
- Check keyboard navigation, visible focus, chart text alternatives and contrast. Compare route timing and request counts before and after performance changes.
- Test financial calculations against hand-computed fixtures including rounding, negative values, duplicate imports and date boundaries. Verify server authorization with two synthetic accounts, including direct record access, exports and caches. Check database policies where applicable.
- For security findings trace untrusted input to impact, attempt to disprove each finding with existing controls and distinguish confirmed issues from hypotheses. Use isolated fixtures only.
- Before release run applicable lint, type checks, tests and build. Check rollback feasibility. Report exact checks, failures, skipped checks and remaining risks. Never claim untested behavior passed.
