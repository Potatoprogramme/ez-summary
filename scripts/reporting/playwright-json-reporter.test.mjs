import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import PlaywrightJsonReporter from "./playwright-json-reporter.mjs";

test("writes normalized test results with environment and module metadata", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "pw-reporter-"));
  const outputFile = path.join(directory, "review.json");
  const summaryOutputFile = path.join(directory, "summary.html");
  const historyDirectory = path.join(directory, "history");
  const previousTestEnv = process.env.TEST_ENV;
  const previousBaseUrl = process.env.BASE_URL;
  delete process.env.TEST_ENV;
  process.env.BASE_URL = "https://review.example.com";

  const projectSuite = {
    type: "project",
    parent: { type: "root" },
    project: () => ({ name: "chromium" }),
  };
  const fileSuite = {
    type: "file",
    parent: projectSuite,
    project: projectSuite.project,
  };
  const describeSuite = {
    type: "describe",
    title: "Positive",
    parent: fileSuite,
    project: projectSuite.project,
  };
  let outcome = "expected";
  const testCase = {
    parent: describeSuite,
    location: { file: "/repo/tests/workroom/branches/branches.spec.ts" },
    title: "Search branches",
    results: [{ duration: 125, errors: [] }],
    outcome: () => outcome,
  };
  const setupTest = {
    ...testCase,
    location: { file: "/repo/tests/setup/global.setup.ts" },
    title: "Global setup",
  };
  const reporter = new PlaywrightJsonReporter({
    outputFile,
    summaryOutputFile,
    historyDirectory,
    timeZone: "Asia/Manila",
    appNames: { workroom: "Customer App" },
  });

  try {
    reporter.onBegin(
      { rootDir: "/repo/tests" },
      { allTests: () => [testCase, setupTest] }
    );
    await reporter.onEnd({ status: "passed" });

    const report = JSON.parse(await readFile(outputFile, "utf8"));
    const summary = await readFile(summaryOutputFile, "utf8");
    assert.equal(report.environment, "Review");
    assert.ok(report.runId);
    assert.equal(report.runStatus, "passed");
    assert.equal(report.tests[0].app, "Customer App");
    assert.equal(report.tests[0].module, "Branches");
    assert.equal(report.tests[0].caseId, "workroom/branches/branches.spec.ts::Positive > Search branches");
    assert.equal(report.tests[0].status, "passed");
    assert.equal(report.tests[0].durationMs, 125);
    assert.equal(report.tests.length, 1);
    assert.match(summary, /Test Execution Report/);
    assert.match(summary, /Review/);
    assert.match(summary, /Customer App/);
    assert.match(summary, /Test Run History/);
    assert.match(summary, /Runs from all environments are shown newest first/);
    assert.match(summary, /Current run/);
    assert.match(summary, /Asia\/Manila/);
    assert.match(summary, /0\.13s/);
    const archivedFiles = await readdir(historyDirectory);
    assert.equal(archivedFiles.length, 1);
    assert.deepEqual(
      JSON.parse(await readFile(path.join(historyDirectory, archivedFiles[0]), "utf8")),
      report
    );

    outcome = "unexpected";
    await reporter.onEnd({ status: "failed" });
    const nextReport = JSON.parse(await readFile(outputFile, "utf8"));
    const updatedSummary = await readFile(summaryOutputFile, "utf8");
    const allArchivedFiles = await readdir(historyDirectory);
    assert.equal(allArchivedFiles.length, 2);
    assert.notEqual(nextReport.runId, report.runId);
    assert.match(updatedSummary, /Scenario changes \(current run vs previous run\)/);
    assert.match(updatedSummary, /passed/);
    assert.match(updatedSummary, /failed/);
  } finally {
    if (previousTestEnv === undefined) {
      delete process.env.TEST_ENV;
    } else {
      process.env.TEST_ENV = previousTestEnv;
    }
    if (previousBaseUrl === undefined) {
      delete process.env.BASE_URL;
    } else {
      process.env.BASE_URL = previousBaseUrl;
    }
    await rm(directory, { recursive: true, force: true });
  }
});

test("an explicit TEST_ENV overrides the inferred URL label", () => {
  const previousTestEnv = process.env.TEST_ENV;
  const previousBaseUrl = process.env.BASE_URL;
  process.env.TEST_ENV = "Canary";
  process.env.BASE_URL = "https://review.example.com";

  try {
    const reporter = new PlaywrightJsonReporter();
    assert.equal(reporter.environment, "Canary");
  } finally {
    if (previousTestEnv === undefined) {
      delete process.env.TEST_ENV;
    } else {
      process.env.TEST_ENV = previousTestEnv;
    }
    if (previousBaseUrl === undefined) {
      delete process.env.BASE_URL;
    } else {
      process.env.BASE_URL = previousBaseUrl;
    }
  }
});

test("rejects an invalid configured time zone", () => {
  assert.throws(
    () => new PlaywrightJsonReporter({ timeZone: "Mars/Olympus" }),
    /Invalid timeZone "Mars\/Olympus"/
  );
});

test("groups all results under the package root when multi-app mode is disabled", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "pw-single-app-"));
  const outputDirectory = path.join(directory, "test-results");
  const outputFile = path.join(outputDirectory, "report.json");
  const summaryOutputFile = path.join(outputDirectory, "summary.html");
  const historyDirectory = path.join(directory, "ez-summary-history");
  await writeFile(
    path.join(directory, "package.json"),
    JSON.stringify({ name: "root-project-name" })
  );
  const projectSuite = {
    type: "project",
    parent: { type: "root" },
    project: () => ({ name: "chromium" }),
  };
  let outcome = "expected";
  const testCase = {
    parent: projectSuite,
    location: {
      file: path.join(directory, "tests/workroom/branches/branches.spec.ts"),
    },
    title: "Search branches",
    results: [{ duration: 50, errors: [] }],
    outcome: () => outcome,
  };
  const loginTest = {
    ...testCase,
    location: {
      file: path.join(directory, "tests/login/login.spec.ts"),
    },
    title: "Login works",
  };
  const reporter = new PlaywrightJsonReporter({
    outputFile,
    summaryOutputFile,
    multiApp: false,
  });

  try {
    reporter.onBegin(
      { rootDir: path.join(directory, "tests") },
      { allTests: () => [testCase, loginTest] }
    );
    await reporter.onEnd({ status: "passed" });

    const report = JSON.parse(await readFile(outputFile, "utf8"));
    assert.equal(report.multiApp, false);
    assert.equal(report.rootProjectName, "root-project-name");
    assert.deepEqual(
      report.tests.map(({ app, module }) => ({ app, module })),
      [
        { app: "root-project-name", module: "Workroom / Branches" },
        { app: "root-project-name", module: "Login" },
      ]
    );
    assert.equal((await readdir(historyDirectory)).length, 1);

    outcome = "unexpected";
    await rm(outputDirectory, { recursive: true, force: true });
    await reporter.onEnd({ status: "failed" });

    const updatedReport = JSON.parse(await readFile(outputFile, "utf8"));
    const updatedSummary = await readFile(summaryOutputFile, "utf8");
    assert.notEqual(updatedReport.runId, report.runId);
    assert.equal((await readdir(historyDirectory)).length, 2);
    assert.match(updatedSummary, /Scenario changes \(current run vs previous run\)/);
    assert.match(updatedSummary, /passed/);
    assert.match(updatedSummary, /failed/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
