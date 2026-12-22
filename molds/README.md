# Mold and rule-trace index

The repository's reproducible fictional artifacts are under `examples/`, not under private `data/`:

| Synthetic mold | Mold | Evidence | Executable trace | Verification |
| --- | --- | --- | --- | --- |
| Cedar Library, 1.0.0 | [`mold.json`](../examples/m3/library/1.0.0/mold.json) | [`evidence.json`](../examples/m3/library/1.0.0/evidence.json) | [`traceability.json`](../examples/m3/library/1.0.0/traceability.json) | [`verification-report.json`](../examples/m3/library/1.0.0/verification-report.json) |
| North Mill, 1.0.0 and 2.0.0 | [`1.0 mold`](../examples/m3/plant14/1.0.0/mold.json), [`2.0 mold`](../examples/m3/plant14/2.0.0/mold.json) | Per-version `evidence.json` in that folder | Per-version `traceability.json` | Per-version `verification-report.json` |

These are fictional scripted-provider artifacts. They demonstrate artifact shape and traceability, not actual SimHours client discovery. The real Claude run in the local report ledger did compile a mold in later attempts, but none passed executable planning and development verification; the private mold is not included here as actual customer evidence.

## Export tool

`npm run evidence:export` copies one run's molds into this folder as `molds/<run>/<product>/<version>.json`, keeping the mold and its fingerprint. The tool exists and is tested; this folder stays empty until a run saves a mold.
