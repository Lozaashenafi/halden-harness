# Verified Delivery Harness

This project is the Halden Trail "Verified Delivery Harness" for the Sim Hours
assignment. It takes a client order, interviews the client's people, learns the
rules, builds a small application, tests it, delivers it and publishes the code.

The harness does not guess. Every rule comes from an answer that is saved as
evidence. Every release needs a passed check before it can go live.

## How it works

1. **Order**: the client submits a request.
2. **Discovery**: the harness asks the client's people questions and saves each answer.
3. **Mold**: the harness builds a "mold" — a written model of the client's rules,
   services and data.
4. **Build**: a plan becomes a small application that follows the mold.
5. **Examine**: the application runs against hidden test cases. It must pass all checks.
6. **Deliver**: client requests go to the active version of the application.
7. **Package and publish**: the code is verified by hash, then pushed to Git.

Source code is in `src/`. Tests are in `tests/`. The local simulators and the
live demo are in `simulator/`.

## Quick start: the live demo

The live demo needs no Sim Hours account. It runs on this machine with a real
model. A fictional client (Cedar Library) answers six questions. Then the host
builds an app and pushes it to GitHub.

1. Run `npm install`.
2. Copy `.env.example` to `.env` and fill your model and GitHub keys. Keep
   `.env` private. Never commit it.
3. Run:

```sh
LOCAL_MODEL_BUDGET_USD=3.00 DEMO_PERSON_MODEL=openrouter DEMO_SCRIPTED_PLANNER=true npm run demo:live
```

4. Open the printed page address (default `http://127.0.0.1:7800/`).
5. Press **Start the simulation**.

The page shows progress through six phases. It shows the six questions and the
model answers, the learned mold, the workflow steps with their times, and the
release link with the repository and commit.

Notes:

- `DEMO_PERSON_MODEL=openrouter` makes each answer faster than the main model.
- `DEMO_SCRIPTED_PLANNER=true` uses the fixed Cedar Library plan for discovery
  and planning. The six answers still come from a real model.
- `DEMO_GITHUB_PUSH=false` keeps the release on a local Git folder instead of GitHub.
- The demo refuses a model budget above USD 3.00 unless you also set
  `DEMO_ALLOW_HIGH_BUDGET=true`.
- Full demo details are in [simulator/README.md](simulator/README.md).

## Other commands

| Command | Use |
| --- | --- |
| `npm install` | Install dependencies. |
| `npm run build` | Compile `src/` to `dist/`. |
| `npm test` | Run all unit tests. |
| `npm run demo:live` | Start the live demo page (see above). |
| `npm run sim:start` | Start the local fake world and the harness server. |
| `npm run test:simulation` | Run the nine end-to-end simulation scenarios. |
| `npm run evidence:export` | Copy one run's evidence into `conversations/`, `molds/`, `deliveries/`, `ledger/` and `RESULTS.md`. |
| `npm run integration:preflight` | Check integration settings. It prints no secrets and changes nothing. |

## Project map

| Path | What is in it |
| --- | --- |
| `src/` | The harness: discovery, mold, build, examination, delivery, packaging and publishing. |
| `simulator/` | Local fake clients, services and people, the demo runner and the demo page. |
| `tests/` | Unit and integration tests. |
| `clients/` | External model test clients (OpenRouter and Gemini). |
| `integration/` | Commands for the controlled real-model and real-GitHub test. |
| `examples/` | Saved example runs (mold, plan, report, package). |
| `molds/`, `conversations/`, `deliveries/`, `ledger/` | Assignment evidence folders. Each has a README that says what it holds. |
| `data/` | Local run data. It is not committed. |
| `docs/` | Assignment briefs and interview notes. It is not committed. |

## Where to read more

| File | Content |
| --- | --- |
| [DESIGN.md](DESIGN.md) | Short design: the runtime path, the checks and the limits. |
| [RESULTS.md](RESULTS.md) | Test results and cost per stage. |
| [RELEASES.md](RELEASES.md) | Release and publication records. |
| [CLAIMS.md](CLAIMS.md) | The full validation record, milestone by milestone. |
| [RUBRIC-AUDIT.md](RUBRIC-AUDIT.md) | What is built and what is still missing for grading. |
| [INTERVIEW_QA.md](INTERVIEW_QA.md) | Answers for the project interview. |
| [HISTORY.md](HISTORY.md) | The old README with setup notes for each milestone (M3 to M6). |

## Current limits

- The live demo reaches a release with the fixed Cedar Library plan. The path
  that lets the real model plan the mold can fail the strict mold check.
- The Docker image, the Sim Hours Git push and release issues exist in code.
  None has run against the real Sim Hours sandbox yet.
- Publishing to GitHub is code publication. It is not a deployed service.
