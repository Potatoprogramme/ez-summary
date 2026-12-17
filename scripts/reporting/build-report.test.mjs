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
    const runTable = historyHtml.split("</table>")[0];
    const runRows = runTable.match(/<tbody>([\s\S]*?)<\/tbody>/)?.[1]?.match(/<tr>[\s\S]*?<\/tr>/g);

    assert.equal(runRows?.length, 2);
    assert.match(runRows[0], /Dec 17, 2026, 12:20:55 AM UTC/);
    assert.match(runRows[0], /Login/);
    assert.match(runRows[0], /Workroom/);
    assert.match(runRows[1], /Dec 16, 2026, 9:00:01 AM UTC/);
    assert.match(runRows[1], /Login/);
    assert.match(runRows[1], /Workroom/);
    assert.doesNotMatch(runTable, /2026-12-\d\dT/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("limits history runs per environment across apps while comparing earlier archives", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "report-history-limit-"));
  const historyInputFiles = [];
  const timestamps = [
    "2026-12-10T12:00:00.000Z",
    "2026-12-11T12:00:00.000Z",
    "2026-12-12T12:00:00.000Z",
    "2026-12-13T12:00:00.000Z",
  ];
  const reports = timestamps.map((generatedAt, index) =>
    makeReport(
      "Review",
      [
        makeCase(
          "login::valid",
          index === 2 ? "failed" : "passed",
          "chromium",
          {
            file: "tests/login/auth/login.spec.ts",
            module: "Auth",
          }
        ),
        makeCase("workroom::branches", "passed", "chromium", {
          file: "tests/workroom/branches/branches.spec.ts",
          module: "Branches",
        }),
      ],
      { generatedAt, runId: `run-${index}` }
    )
  );
  const currentPath = path.join(directory, "current.json");
  const outputPath = path.join(directory, "summary.html");

  try {
    for (const [index, report] of reports.slice(0, -1).entries()) {
      const historyPath = path.join(directory, `history-${index}.json`);
      await writeFile(historyPath, JSON.stringify(report));
      historyInputFiles.push(historyPath);
    }
    await writeFile(currentPath, JSON.stringify(reports.at(-1)));
    await buildReport([currentPath], outputPath, {
      historyInputFiles,
      maxHistoryRuns: 2,
    });

    const html = await readFile(outputPath, "utf8");
    const historyHtml = html.split("<h2>8. Test Run History</h2>")[1].split("</section>")[0];
    const runTable = historyHtml.split("</table>")[0];
    const runRows = runTable.match(/<tbody>([\s\S]*?)<\/tbody>/)?.[1]?.match(/<tr>[\s\S]*?<\/tr>/g);
    assert.equal(runRows?.length, 2);
    assert.doesNotMatch(runTable, /Dec 10, 2026/);
    assert.doesNotMatch(runTable, /Dec 11, 2026/);
    assert.match(runTable, /Dec 12, 2026, 12:00:00 PM UTC/);
    assert.match(runTable, /Dec 13, 2026, 12:00:00 PM UTC/);
    for (const row of runRows) {
      assert.match(row, /Login/);
      assert.match(row, /Workroom/);
    }
    assert.ok(
      runTable.indexOf("Dec 13, 2026") < runTable.indexOf("Dec 12, 2026"),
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
    assert.match(comparison, /Dec 11, 2026, 12:00:00 PM UTC/);
    assert.match(comparison, /Dec 12, 2026, 12:00:00 PM UTC/);
    assert.doesNotMatch(comparison, /Dec 10, 2026/);
    assert.match(comparison, /failed/);
    assert.match(comparison, /passed/);
    assert.match(comparison, /flaky/);
    assert.equal((comparison.match(/<tr>/g) ?? []).length, 3);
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
    assert.match(html, /Run \(Asia\/Manila\)/);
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
