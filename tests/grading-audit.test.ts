import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const read = (file: string) => JSON.parse(fs.readFileSync(path.resolve(file), "utf8"));

test("audit ledger preserves failed real-model outcomes without promoting stages", () => {
  const ledger = read("ledger/integration-attempts.json");
  assert.equal(ledger.attempts.length, 8);
  assert.ok(ledger.attempts.every((row: { status: string }) => row.status === "failed_closed"));
  assert.ok(ledger.attempts.every((row: { executableVersion: unknown }) => row.executableVersion === null));
  assert.equal(ledger.interpretation.successfulRealModelCandidate, false);
  assert.equal(ledger.interpretation.latestIntegrationPointer.isSuccessfulEvidence, false);
  assert.equal(ledger.interpretation.githubMutationsInTheseAttempts, 0);
  assert.equal(ledger.interpretation.reservationIsNotActualSpend, true);
  assert.equal(ledger.interpretation.providerReportedClaudeCost, null);
});

test("remote publication evidence is package-bound and does not claim issues or deployment", () => {
  const evidence = read("ledger/github-publication-check.json");
  assert.equal(evidence.repository.private, true);
  assert.equal(evidence.headCommit.sha, "ce45a8dcfc0457e998779e4e10c1c5d3cbc94a09");
  assert.equal(evidence.identityBinding.run, "library-run");
  assert.equal(evidence.identityBinding.product, "desk");
  assert.equal(evidence.identityBinding.version, "1.0.0");
  assert.equal(evidence.identityBinding.fingerprintsMatch, true);
  assert.equal(evidence.issuesEndpoint.verifiedIssueCount, null);
  assert.equal(evidence.localIntegrationSummary.status, "candidate_packaged");
  assert.equal(evidence.localIntegrationSummary.publisherJournalRetainedAtRecordedStoragePath, false);
  assert.ok(evidence.limits.some((value: string) => value.includes("not deployment")));
});

