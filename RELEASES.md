# Release and publication ledger

This ledger does not backdate. Commit and repository times below come from a read-only GitHub API observation made on 2026-12-20 UTC and are preserved in [`ledger/github-publication-check.json`](ledger/github-publication-check.json).

| Product/run | Version | Repository | Commit observed at remote head | Evidence/status |
| --- | --- | --- | --- | --- |
| Cedar Library `desk` / `library-run` | 1.0.0 | [private `harness-library-publish-check-20261219`](https://github.com/Lozaashenafi/harness-library-publish-check-20261219) | `ce45a8dcfc0457e998779e4e10c1c5d3cbc94a09`; commit author time `2026-12-19T09:34:04Z` | Remote manifest package fingerprint matches the saved signed authorization. Read-only remote head exists. The saved integration summary says `candidate_packaged`, and no durable publisher journal was retained at its recorded storage path. Issues endpoint returned 403, so no issue linkage is claimed. Not deployed. |

No entry is made for the real-Claude Cedar order because it produced no executable version. The synthetic M5 files under `examples/m5/` name mock GitHub URLs and local bare-Git commit IDs; they are not releases to the listed real repository. No SimHours deployment, external traffic switch, live release notification or production cutover is evidenced by this ledger.
