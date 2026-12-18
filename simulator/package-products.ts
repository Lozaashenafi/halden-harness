import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { scenario } from "./examine-products.js";

const exportDir = process.argv[2] ?? fs.mkdtempSync(path.join(os.tmpdir(), "standalone-products-"));
if (process.argv[2]) fs.mkdirSync(exportDir);
for (const domain of ["maintenance", "library", "appointment"] as const) {
  const s = await scenario(domain);
  try {
    await s.submit();
    const report = await s.runtime.examineLocal("1.0.0");
    s.runtime.qualifyLocal("1.0.0");
    const pkg = await s.runtime.packageProduct("1.0.0");
    const dest = path.join(exportDir, domain, pkg.manifest.binding.version);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.cpSync(pkg.dir, dest, { recursive: true });
    console.log(
      domain,
      pkg.manifest.binding.version,
      report.assessment.total + "/100",
      dest,
      pkg.manifest.fingerprint,
      "standalone verified and secret scan passed",
    );
  } finally {
    await s.close();
  }
}
