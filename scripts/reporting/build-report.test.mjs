import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  aggregateReports,
  buildReport,
  exportReportPdf,
  inferAppName,
  renderReport,
} from "./build-report.mjs";

function makeReport(environment, tests, extra = {}) {
  return {
    format: "playwright-run-v1",
    environment,
    appVersion: "1.2.3",
    generatedAt: "2026-12-16T00:00:00.000Z",
    tests,
    ...extra,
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
  assert.deepEqual(environment.cases[0].projectStatuses, [
    { name: "chromium", status: "passed" },
    { name: "firefox", status: "failed" },
  ]);
  const html = renderReport([environment]);
  assert.match(html, /class="badge browser-project passed">chromium: passed/);
  assert.match(html, /class="badge browser-project failed">firefox: failed/);
  const failedCases = html.split("<h2>6. Failed Test Cases</h2>")[1].split("</section>")[0];
  assert.match(failedCases, /Failed browser\(s\):/);
  assert.match(failedCases, /firefox: failed/);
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
      makeCase("branches::stable", "passed", "chromium", {
        title: "Stable scenario",
      }),
    ]),
  ]);
  const html = renderReport(environments);

  assert.match(html, /Differences Between Environments/);
  assert.match(html, /6\. Failed Test Cases/);
  assert.match(html, /Remarks/);
  assert.match(html, /<details class="app-scenarios" open>/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<script>alert/);
  assert.match(html, /Review/);
  assert.match(html, /Canary/);
  const failedCases = html.split("<h2>6. Failed Test Cases</h2>")[1].split("</section>")[0];
  assert.match(failedCases, /&lt;script&gt;failure&lt;\/script&gt;/);
  assert.doesNotMatch(failedCases, /Stable scenario/);
  const scenarioResults = html.split("<h2>7. Scenario Results</h2>")[1].split("</section>")[0];
  assert.doesNotMatch(scenarioResults, /&lt;script&gt;failure/);
  assert.doesNotMatch(scenarioResults, /Remarks/);
  assert.match(html, /&lt;script&gt;failure&lt;\/script&gt;/);
  assert.doesNotMatch(html, /Priority/);
});

test("formats report dates in the configured time zone", () => {
  const environments = aggregateReports([
    makeReport("Review", [makeCase("branches::search", "passed")]),
  ]);
  const html = renderReport(environments, [], "Asia/Manila");

  assert.match(html, /Dec 16, 2026, 8:00:00 AM Asia\/Manila/);
  assert.throws(
    () => renderReport(environments, [], "Mars/Olympus"),
    /Invalid timeZone "Mars\/Olympus"/
  );
});

test("groups test results by app folder and applies explicit display names", () => {
  const environments = aggregateReports([
    makeReport("Review", [
      makeCase("portal::login", "passed", "chromium", {
        file: "tests/customer-portal/auth/login.spec.ts",
        module: "Auth",
      }),
      makeCase("portal::login", "passed", "firefox", {
        file: "tests/customer-portal/auth/login.spec.ts",
        module: "Auth",
      }),
      makeCase("admin::users", "failed", "chromium", {
        file: "tests/admin-console/users/list.spec.ts",
        module: "Users",
      }),
    ]),
  ]);
  const [environment] = environments;

  assert.deepEqual(
    environment.apps.map(({ name, summary }) => [name, summary.total]),
    [
      ["Admin Console", 1],
      ["Customer Portal", 1],
    ].sort(([left], [right]) => left.localeCompare(right))
  );
  assert.equal(inferAppName("tests/customer-portal/auth/login.spec.ts"), "Customer Portal");
  assert.equal(
    inferAppName("tests/customer-portal/auth/login.spec.ts", {
      "customer-portal": "Customer Web",
    }),
    "Customer Web"
  );
  assert.equal(inferAppName("tests/setup/global.setup.ts"), "Other");
  const html = renderReport(environments);
  assert.match(html, /Results by App/);
  assert.match(html, /Customer Portal/);
  assert.match(html, /Admin Console/);
});

test("groups repeated app and module labels in summary tables", () => {
  const environments = aggregateReports([
    makeReport("Review", [
      makeCase("portal::login", "passed", "chromium", {
        file: "tests/portal/auth/login.spec.ts",
        module: "Auth",
        title: "Valid login",
      }),
      makeCase("portal::reset", "passed", "chromium", {
        file: "tests/portal/auth/reset.spec.ts",
        module: "Auth",
        title: "Reset password",
      }),
      makeCase("portal::billing", "passed", "chromium", {
        file: "tests/portal/billing/invoice.spec.ts",
        module: "Billing",
        title: "Create invoice",
      }),
      makeCase("admin::users", "passed", "chromium", {
        file: "tests/admin/users/list.spec.ts",
        module: "Users",
        title: "List users",
      }),
    ]),
  ]);
  const html = renderReport(environments);
  const moduleSummary = html
    .split("<h2>4. Results by App and Module</h2>")[1]
    .split("</section>")[0];
  const scenarioResults = html
    .split("<h2>7. Scenario Results</h2>")[1]
    .split("</section>")[0];
  const portalScenarios = scenarioResults
    .split("<summary>Review — Portal</summary>")[1]
    .split("</details>")[0];

  assert.match(moduleSummary, /<th>App<\/th><th>Module<\/th>/);
  assert.match(moduleSummary, /<th class="grouped-label" rowspan="2">Portal<\/th>/);
  assert.match(portalScenarios, /<td class="grouped-label" rowspan="2">Auth<\/td>/);
  assert.equal((portalScenarios.match(/>Auth<\/td>/g) ?? []).length, 1);
});

test("compares archived runs for the same app and includes history in report", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "report-history-"));
  const previousPath = path.join(directory, "previous.json");
  const currentPath = path.join(directory, "current.json");
  const outputPath = path.join(directory, "summary.html");
  const file = "tests/customer-portal/login.spec.ts";
  const previous = makeReport(
    "Review",
    [makeCase("login::valid", "failed", "chromium", {
      file,
      module: "Authentication",
      title: "Valid login",
    })],
    { generatedAt: "2026-12-15T12:00:00.000Z", runId: "previous" }
  );
  const current = makeReport(
    "Review",
    [makeCase("login::valid", "passed", "chromium", {
      file,
      module: "Authentication",
      title: "Valid login",
    })],
    { generatedAt: "2026-12-16T12:00:00.000Z", runId: "current" }
  );

  try {
    await writeFile(previousPath, JSON.stringify(previous));
    await writeFile(currentPath, JSON.stringify(current));
    await buildReport([currentPath], outputPath, {
      historyInputFiles: [previousPath],
    });

    const html = await readFile(outputPath, "utf8");
    assert.match(html, /Test Run History/);
    assert.match(html, /Dec 15, 2026, 12:00:00 PM UTC/);
    assert.match(html, /Dec 16, 2026, 12:00:00 PM UTC/);
    assert.match(html, /Customer Portal/);
    assert.match(html, /Scenario changes \(current run vs previous run\)/);
    assert.match(html, /failed/);
    assert.match(html, /passed/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("groups apps from the same run and sorts history newest first", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "report-history-groups-"));
  const previousPath = path.join(directory, "previous.json");
  const currentPath = path.join(directory, "current.json");
  const outputPath = path.join(directory, "summary.html");
  const previous = makeReport(
    "Review",
    [
      makeCase("login::valid", "passed", "chromium", {
        file: "tests/login/auth.spec.ts",
        module: "Auth",
      }),
      makeCase("workroom::branches", "failed", "chromium", {
        file: "tests/workroom/branches.spec.ts",
        module: "Branches",
      }),
    ],
    { generatedAt: "2026-12-16T09:00:01.710Z", runId: "multi-app-previous" }
  );
  const current = makeReport(
    "Review",
    [
      makeCase("login::valid", "passed", "chromium", {
        file: "tests/login/auth.spec.ts",
        module: "Auth",
      }),
      makeCase("workroom::branches", "passed", "chromium", {
        file: "tests/workroom/branches.spec.ts",
        module: "Branches",
      }),
    ],
    { generatedAt: "2026-12-17T00:20:55.028Z", runId: "multi-app-current" }
  );

  try {
    await writeFile(previousPath, JSON.stringify(previous));
    await writeFile(currentPath, JSON.stringify(current));
    await buildReport([currentPath], outputPath, {
      historyInputFiles: [previousPath],
    });

    const html = await readFile(outputPath, "utf8");
    const historyHtml = html.split("<h2>8. Test Run History</h2>")[1].split("</section>")[0];
    const timelineItems = historyHtml.match(/<article class="timeline-item">/g);

    assert.equal(timelineItems?.length, 2);
    assert.match(historyHtml, /Dec 17, 2026, 12:20:55 AM UTC/);
    assert.match(historyHtml, /Dec 16, 2026, 9:00:01 AM UTC/);
    assert.match(historyHtml, /Login/);
    assert.match(historyHtml, /Workroom/);
    assert.doesNotMatch(historyHtml, /2026-12-\d\dT/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("history includes all environments but compares only current runs in the same mode", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "report-history-scope-"));
  const currentPath = path.join(directory, "current.json");
  const historyPaths = [];
  const outputPath = path.join(directory, "summary.html");
  const file = "tests/portal/auth/login.spec.ts";
  const reports = [
    makeReport(
      "Development",
      [makeCase("login::valid", "passed", "chromium", { file, module: "Auth" })],
      { generatedAt: "2026-12-16T12:00:00.000Z", runId: "dev-multi-previous", multiApp: true }
    ),
    makeReport(
      "Development",
      [
        makeCase("login::valid", "failed", "chromium", {
          file: "tests/root/auth/login.spec.ts",
          module: "Auth",
        }),
      ],
      {
        generatedAt: "2026-12-16T13:00:00.000Z",
        runId: "dev-single",
        multiApp: false,
        rootProjectName: "Root project",
      }
    ),
    makeReport(
      "Local",
      [makeCase("login::valid", "passed", "chromium", { file, module: "Auth" })],
      { generatedAt: "2026-12-16T14:30:00.000Z", runId: "local-multi-previous", multiApp: true }
    ),
    makeReport(
      "Local",
      [makeCase("login::valid", "failed", "chromium", { file, module: "Auth" })],
      { generatedAt: "2026-12-16T14:45:00.000Z", runId: "local-multi-latest", multiApp: true }
    ),
  ];

  try {
    await writeFile(
      currentPath,
      JSON.stringify(
        makeReport(
          "Development",
          [makeCase("login::valid", "failed", "chromium", { file, module: "Auth" })],
          {
            generatedAt: "2026-12-17T12:00:00.000Z",
            runId: "dev-multi-current",
            multiApp: true,
          }
        )
      )
    );
    for (const [index, report] of reports.entries()) {
      const historyPath = path.join(directory, `history-${index}.json`);
      await writeFile(historyPath, JSON.stringify(report));
      historyPaths.push(historyPath);
    }

    await buildReport([currentPath], outputPath, {
      historyInputFiles: historyPaths,
      maxHistoryRuns: 5,
    });

    const html = await readFile(outputPath, "utf8");
    const historyHtml = html
      .split("<h2>8. Test Run History</h2>")[1]
      .split("</section>")[0];
    const timelineItems = historyHtml.match(/<article class="timeline-item">/g);

    assert.equal(timelineItems?.length, 5);
    assert.match(historyHtml, /Development/);
    assert.match(historyHtml, /Local/);
    assert.match(historyHtml, /Root project/);
    assert.match(historyHtml, /Multi-app/);
    assert.match(historyHtml, /Single-app/);
    assert.match(historyHtml, /Development — Portal/);
    assert.match(historyHtml, /Dec 16, 2026, 12:00:00 PM UTC/);
    assert.match(historyHtml, /Dec 17, 2026, 12:00:00 PM UTC/);
    const comparisonHtml = historyHtml.split(
      "<h3>Scenario changes (current run vs previous run)</h3>"
    )[1];
    assert.match(comparisonHtml, /Development — Portal/);
    assert.match(
      comparisonHtml,
      /previous run from <strong>Local<\/strong> at <strong>Dec 16, 2026, 2:45:00 PM UTC<\/strong> with current run from <strong>Development<\/strong>/
    );
    assert.doesNotMatch(comparisonHtml, /Local — Portal/);
    assert.doesNotMatch(comparisonHtml, /Root project/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("limits the total number of previous runs across environments", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "report-history-limit-"));
  const historyInputFiles = [];
  const archivedReports = [
    ["Local", "2026-12-10T12:00:00.000Z", "local-1"],
    ["Review", "2026-12-11T12:00:00.000Z", "review-1"],
    ["Staging", "2026-12-12T12:00:00.000Z", "staging-1"],
    ["Development", "2026-12-12T12:30:00.000Z", "development-1"],
  ];
  const makeRun = (environment, generatedAt, runId, status = "passed") =>
    makeReport(
      environment,
      [
        makeCase("login::valid", status, "chromium", {
          file: "tests/login/auth/login.spec.ts",
          module: "Auth",
        }),
        makeCase("workroom::branches", "passed", "chromium", {
          file: "tests/workroom/branches/branches.spec.ts",
          module: "Branches",
        }),
      ],
      { generatedAt, runId, multiApp: true }
    );
  const currentReport = makeRun(
    "Development",
    "2026-12-13T12:00:00.000Z",
    "development-current",
    "failed"
  );
  const currentPath = path.join(directory, "current.json");
  const outputPath = path.join(directory, "summary.html");

  try {
    for (const [index, [environment, generatedAt, runId]] of archivedReports.entries()) {
      const report = makeRun(environment, generatedAt, runId);
      const historyPath = path.join(directory, `history-${index}.json`);
      await writeFile(historyPath, JSON.stringify(report));
      historyInputFiles.push(historyPath);
    }
    await writeFile(currentPath, JSON.stringify(currentReport));
    await buildReport([currentPath], outputPath, {
      historyInputFiles,
      maxHistoryRuns: 2,
    });

    const html = await readFile(outputPath, "utf8");
    const historyHtml = html.split("<h2>8. Test Run History</h2>")[1].split("</section>")[0];
    const timelineItems = historyHtml.match(/<article class="timeline-item">/g);
    assert.equal(timelineItems?.length, 3);
    assert.doesNotMatch(historyHtml, /Dec 10, 2026/);
    assert.doesNotMatch(historyHtml, /Dec 11, 2026/);
    assert.match(historyHtml, /Dec 12, 2026, 12:00:00 PM UTC/);
    assert.match(historyHtml, /Dec 12, 2026, 12:30:00 PM UTC/);
    assert.match(historyHtml, /Dec 13, 2026, 12:00:00 PM UTC/);
    assert.match(historyHtml, /Staging/);
    assert.match(historyHtml, /Development/);
    assert.ok(
      historyHtml.indexOf("Dec 13, 2026") < historyHtml.indexOf("Dec 12, 2026, 12:30:00 PM"),
      "history should be displayed newest first"
    );
    assert.match(historyHtml, /Scenario changes \(current run vs previous run\)/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("compares only the latest run with its previous run, including flaky changes", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "report-history-latest-"));
  const file = "tests/portal/auth/login.spec.ts";
  const runs = [
    makeReport(
      "Review",
      [
        makeCase("login::valid", "passed", "chromium", {
          file,
          module: "Auth",
        }),
      ],
      { generatedAt: "2026-12-10T12:00:00.000Z", runId: "run-1" }
    ),
    makeReport(
      "Review",
      [
        makeCase("login::valid", "failed", "chromium", {
          file,
          module: "Auth",
        }),
        makeCase("login::otp", "passed", "chromium", {
          file,
          module: "Auth",
          flaky: true,
        }),
      ],
      { generatedAt: "2026-12-11T12:00:00.000Z", runId: "run-2" }
    ),
    makeReport(
      "Review",
      [
        makeCase("login::valid", "passed", "chromium", {
          file,
          module: "Auth",
        }),
        makeCase("login::otp", "passed", "chromium", {
          file,
          module: "Auth",
          flaky: false,
        }),
      ],
      { generatedAt: "2026-12-12T12:00:00.000Z", runId: "run-3" }
    ),
  ];
  const previousPaths = [];
  const currentPath = path.join(directory, "current.json");
  const outputPath = path.join(directory, "summary.html");

  try {
    for (const [index, run] of runs.slice(0, -1).entries()) {
      const reportPath = path.join(directory, `previous-${index}.json`);
      await writeFile(reportPath, JSON.stringify(run));
      previousPaths.push(reportPath);
    }
    await writeFile(currentPath, JSON.stringify(runs.at(-1)));
    await buildReport([currentPath], outputPath, {
      historyInputFiles: previousPaths,
    });

    const html = await readFile(outputPath, "utf8");
    const comparison = html
      .split("<h3>Scenario changes (current run vs previous run)</h3>")[1]
      .split("</table>")[0];
    assert.match(comparison, /Review — Portal/);
    assert.match(
      comparison,
      /previous run from <strong>Review<\/strong> at <strong>Dec 11, 2026, 12:00:00 PM UTC<\/strong> with current run from <strong>Review<\/strong> at <strong>Dec 12, 2026, 12:00:00 PM UTC<\/strong>/
    );
    assert.match(comparison, /<th>Module<\/th><th>Scenario<\/th><th>Previous<\/th><th>Current<\/th>/);
    assert.match(comparison, /Dec 11, 2026, 12:00:00 PM UTC/);
    assert.match(comparison, /Dec 12, 2026, 12:00:00 PM UTC/);
    assert.doesNotMatch(comparison, /Dec 10, 2026/);
    assert.match(comparison, /failed/);
    assert.match(comparison, /passed/);
    assert.match(comparison, /flaky/);
    assert.equal((comparison.match(/<tr>/g) ?? []).length, 3);
    assert.match(comparison, /<th class="grouped-label" rowspan="2">Auth<\/th>/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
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

    await buildReport([inputPath], outputPath, {
      timeZone: "Asia/Manila",
    });
    const html = await readFile(outputPath, "utf8");
    const pdf = await readFile(outputPath.replace(/\.html$/i, ".pdf"));

    assert.match(html, /Test Execution Report/);
    assert.match(html, /Workroom \/ Branches/);
    assert.match(html, /100\.0%/);
    assert.match(html, /<div class="run-timeline">/);
    assert.match(html, /Current run/);
    assert.match(html, /Dec 16, 2026, 8:00:00 AM Asia\/Manila/);
    assert.equal(pdf.subarray(0, 5).toString(), "%PDF-");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("CLI accepts a configured time zone", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "report-cli-timezone-"));
  const inputPath = path.join(directory, "review.json");
  const outputPath = path.join(directory, "summary.html");

  try {
    await writeFile(
      inputPath,
      JSON.stringify(makeReport("Review", [makeCase("branches::search", "passed")]))
    );
    const result = spawnSync(
      process.execPath,
      [
        fileURLToPath(new URL("./build-report.mjs", import.meta.url)),
        inputPath,
        "--output",
        outputPath,
        "--time-zone",
        "Asia/Manila",
      ],
      { cwd: directory, encoding: "utf8" }
    );

    assert.equal(result.status, 0, result.stderr);
    const html = await readFile(outputPath, "utf8");
    assert.match(html, /Dec 16, 2026, 8:00:00 AM Asia\/Manila/);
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
