# Delivery evidence

No checked-in `deliveries/` event log currently proves deliveries submitted by a graded SimHours run. Ignored `data/orders/deliveries.json` contains mixed local and earlier runtime rows, but those records do not carry a reliable per-row run identity, served executable version and external request identity suitable for this rubric. They are intentionally not copied or attributed to a graded run.

The application has local delivery behavior and idempotency regressions in `tests/deliver.test.ts`, `tests/production.test.ts`, and `tests/generic-production-release.test.ts`. Those are test evidence, not actual routed traffic. A future accepted record should include run ID, product ID, delivery/request ID, served implementation version, response/status, trusted service-call outcome and timestamp, with private payload fields redacted.

## Export tool

`npm run evidence:export` copies one run's delivery log into this folder as `deliveries/<run>.json`. Each row keeps the request id, the version that served it, the status, the kind, the virtual time and the recorded time. The tool exists and is tested; this folder stays empty until a run serves deliveries.
