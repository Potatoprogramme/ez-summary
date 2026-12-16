import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  aggregateReports,
  buildReport,
  exportReportPdf,
  renderReport,
} from "./build-report.mjs";

function makeReport(environment, tests) {
  return {
    format: "playwright-run-v1",
    environment,
    appVersion: "1.2.3",
    generatedAt: "2026-12-16T00:00:00.000Z",
    tests,
  };
}

function makeCase(caseId, status, project = "chromium", extra = {}) {
  return {
    caseId,
    title: caseId,
    suite: [],
    module: "Workroom / Branches",
    file: "tests/workroom/branches/branches.spec.ts",
    project,
    status,
    flaky: false,
    durationMs: 100,
    errors: [],
    ...extra,
  };
}

test("aggregates browser projects into one scenario per environment", () => {
  const [environment] = aggregateReports([
    makeReport("Review", [
      makeCase("branches::search", "passed"),
      makeCase("branches::search", "failed", "firefox", {
        errors: ["Expected result not found"],
      }),
      makeCase("branches::delete", "skipped"),
    ]),
  ]);

  assert.deepEqual(environment.summary, {
    total: 2,
    passed: 0,
    failed: 1,
    skipped: 1,
    flaky: 0,
    executed: 1,
    passRate: 0,
    coverage: 0.5,
  });
  assert.equal(environment.cases[0].status, "failed");
  assert.deepEqual(environment.cases[0].projects, ["chromium", "firefox"]);
});

test("compares environment results and escapes report content", () => {
  const environments = aggregateReports([
    makeReport("Review", [
      makeCase("branches::<script>", "failed", "chromium", {
        title: "<script>alert(1)</script>",
        errors: ["<script>failure</script>"],
      }),
    ]),
    makeReport("Canary", [
      makeCase("branches::<script>", "passed", "chromium", {
        title: "<script>alert(1)</script>",
      }),
    ]),
  ]);
  const html = renderReport(environments);

  assert.match(html, /Differences Between Environments/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<script>alert/);
  assert.match(html, /Review/);
  assert.match(html, /Canary/);
});

test("builds an HTML file from a run-results JSON file", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "report-builder-"));
  const inputPath = path.join(directory, "review.json");
  const outputPath = path.join(directory, "summary.html");

  try {
    await writeFile(
      inputPath,
      JSON.stringify(makeReport("Review", [makeCase("branches::search", "passed")]))
    );

    await buildReport([inputPath], outputPath);
    const html = await readFile(outputPath, "utf8");
    const pdf = await readFile(outputPath.replace(/\.html$/i, ".pdf"));

    assert.match(html, /Test Execution Report/);
    assert.match(html, /Workroom \/ Branches/);
    assert.match(html, /100\.0%/);
    assert.equal(pdf.subarray(0, 5).toString(), "%PDF-");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("exports an HTML summary to PDF at a requested path", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "report-pdf-"));
  const htmlPath = path.join(directory, "summary.html");
  const pdfPath = path.join(directory, "custom-report.pdf");

  try {
    await writeFile(
      htmlPath,
      "<!doctype html><html><body><h1>Summary</h1></body></html>"
    );
    await exportReportPdf(htmlPath, pdfPath);

    const pdf = await readFile(pdfPath);
    assert.equal(pdf.subarray(0, 5).toString(), "%PDF-");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
