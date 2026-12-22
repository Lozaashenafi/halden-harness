# Discovery conversations

The repository currently contains no raw persisted graded-run conversations. The runtime records them under `data/`, and `.gitignore` excludes that private directory. The local `data/conversations/` directory is empty in this checkout. Therefore the required conversation for each actual SimHours mold is **missing**.

The only checked-in conversation-like record is the clearly labeled scripted Cedar Library evidence row in [`examples/m3/library/1.0.0/evidence.json`](../examples/m3/library/1.0.0/evidence.json). It records persona `shelf-83`, one question and answer, evidence ID, timestamp and `model: scripted-fixture`; it is a synthetic example, not a real client interview. Its corresponding mold and rule trace are linked from [`molds/README.md`](../molds/README.md).

Do not fill this directory with raw production payloads or hidden holdouts. For an authorized graded run, export a sanitized transcript preserving each question, persona answer, evidence ID, timestamp, model identity, default/decision label and contradiction resolution, plus the mold fingerprint.

## Export tool

`npm run evidence:export` copies one run's question-and-answer logs into this folder as `conversations/<run>/<product>/<order>.json`. Each file keeps the question, the persona answer, the requirement, the priority, the outcome, the model and the time. The tool exists and is tested (`tests/evidence.test.ts`); this folder stays empty until a run has interview records.
