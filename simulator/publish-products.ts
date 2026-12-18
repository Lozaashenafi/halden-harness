import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { scenario, rejectUnknownAsset } from "./examine-products.js";
import { bareGit, mockPublication } from "./mock-publication.js";
import { write } from "../src/discovery/conversation-store.js";

const target = process.argv[2] ?? fs.mkdtempSync(path.join(os.tmpdir(), "published-products-"));
if (process.argv[2]) fs.mkdirSync(target);
const mock = mockPublication();
let success = false;
try {
  for (const domain of ["maintenance", "library", "appointment"] as const) {
    const s = await scenario(domain);
    try {
      const publisher = () => s.runtime.publication(mock.config);
      let previous: string | null = null;
      for (const version of domain === "maintenance" ? ["1.0.0", "2.0.0"] : ["1.0.0"]) {
        await s.submit(version === "1.0.0" ? s.p.order : s.p.change);
        const examination = await s.runtime.examineLocal(version);
        assert.equal(examination.assessment.passed, true);
        s.runtime.qualifyLocal(version);
        const pkg = await s.runtime.packageProduct(version);
        const p = publisher();
        const authorization = p.authorize(mock.grant(pkg, domain, previous));
        const result = await p.publish(authorization.id);
        assert.equal(result.state, "remote_verified", JSON.stringify(p.status(authorization.id)));
        assert.equal(result.commit, result.remoteCommit);
        const repo = mock.repoPath(result.repository!.id);
        const parents = (
          await bareGit(repo, ["rev-list", "--parents", "-1", result.commit!])
        ).split(" ");
        assert.deepEqual(parents, previous ? [result.commit, previous] : [result.commit]);
        const dest = path.join(target, domain, version);
        fs.mkdirSync(dest, { recursive: true });
        fs.cpSync(pkg.dir, path.join(dest, "project"), { recursive: true });
        write(path.join(dest, "publication.json"), {
          product: pkg.manifest.binding.product,
          version,
          examination: examination.assessment.total,
          packageFingerprint: pkg.manifest.fingerprint,
          secretScan: "passed",
          simulatedRepository: result.repository!.html_url,
          commit: result.commit,
          parent: previous,
          status: result.state,
        });
        console.log(
          domain,
          pkg.manifest.binding.product,
          version,
          "examined",
          examination.assessment.total + "/100",
          "package",
          dest,
          pkg.manifest.fingerprint,
          "secret scan passed",
        );
        console.log(
          "Simulated GitHub",
          result.repository!.html_url,
          "local bare",
          repo,
          "commit",
          result.commit,
          result.state,
          previous ? "parent " + previous : "",
        );
        s.runtime.activateExaminedLocal(version, version === "1.0.0" ? null : "1.0.0");
        previous = result.commit!;
      }
    } finally {
      await s.close();
    }
  }
  const bad = await scenario("maintenance", { mutate: rejectUnknownAsset });
  try {
    await bad.submit();
    await bad.runtime.examineLocal("1.0.0");
    bad.runtime.qualifyLocal("1.0.0");
    bad.runtime.activateExaminedLocal("1.0.0", null);
    await bad.submit(bad.p.change);
    const report = await bad.runtime.examineLocal("2.0.0");
    assert.equal(report.assessment.passed, false);
    const requests = mock.requests.length;
    await assert.rejects(bad.runtime.packageProduct("2.0.0"));
    assert.equal(mock.requests.length, requests);
    write(path.join(target, "rejected-candidate", "publication.json"), {
      status: "blocked",
      score: report.assessment.total,
      reason: "Failed local holdout",
      remoteRequests: 0,
    });
    console.log(
      "Defective maintenance revision blocked before publication",
      report.assessment.total + "/100",
    );
  } finally {
    await bad.close();
  }
  success = true;
  console.log("Sanitized projects and publication reports", target);
} finally {
  if (!success) mock.close();
}
