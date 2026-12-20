# Results and measured limits

## Current real-model integration evidence

The sanitized eight-attempt history is in [`ledger/integration-attempts.json`](ledger/integration-attempts.json). All attempts are `failed_closed`, with no executable version. The earliest failed during Claude JSON/mold compilation; later attempts compiled a mold but stopped during implementation planning or development verification. No holdout examination, activation, external delivery test, package of that candidate, or GitHub mutation is recorded in those attempts.

For the latest shared run, the saved final ledger reports a `$50.00` combined ceiling and `$28.107243` reserved. That is a reservation, not actual spend. The same cumulative total appears in repeated resume reports and must not be summed. The budget ledger's `providerReportedUsd.internal` field remained `$0.000000`; this is a zero ledger value, not a provider-reported free request. The Claude API billed cost was not supplied in the saved summaries. The external provider-reported amount is `$0.000383` in the saved combined ledger. Do not interpret the reservation as vendor cost.

The integration reports record model request counters but omit a normalized provider-token table in their sanitized summaries. Exact input/output token totals and actual Claude cost are therefore **not established here**. Earlier M6 report sections in `CLAIMS.md` retain their own per-attempt observations and budgets; those separate run ledgers must not be added to this later shared ledger.

## Local regression results

The current source state is validated by the commands and actual counts recorded after this audit below. Local tests use scripted providers, local fake services and mocked GitHub transports. They are not evidence of real-model success or deployed traffic.

## Missing rubric evidence

- `conversations/`: no actual graded-run conversation export.
- `deliveries/`: no run-bound real SimHours delivery log.
- `RESULTS.md`: historical real-model failures exist, but no graded-run cost-per-stage/delivery measurement or measured routing effect.
- `RELEASES.md`: one private published package is remotely observable; no durable local publisher receipt was retained, issue linkage is unverified, and deployment is absent.
- No Docker/OCI image digest or verified `$PORT` sandbox entrypoint is recorded.
