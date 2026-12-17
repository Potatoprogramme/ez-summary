#!/usr/bin/env node
import { readFile, readdir, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import { chromium } from "@playwright/test";

const DEFAULT_INPUT_DIRECTORY = "test-results";
const DEFAULT_OUTPUT_FILE = "test-results/summary.html";
const DEFAULT_HISTORY_DIRECTORY = "ez-summary-history";
const DEFAULT_MAX_HISTORY_RUNS = 3;
const DEFAULT_TIME_ZONE = "UTC";
const dateTimeFormatters = new Map();

function getDateTimeFormatter(timeZone) {
  let formatter = dateTimeFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
      second: "2-digit",
      hour12: true,
      timeZone,
    });
    dateTimeFormatters.set(timeZone, formatter);
  }
  return formatter;
}

export function validateTimeZone(timeZone) {
  if (typeof timeZone !== "string" || !timeZone.trim()) {
    throw new TypeError("timeZone must be a non-empty IANA time-zone name.");
  }

  try {
    getDateTimeFormatter(timeZone);
  } catch (error) {
    if (error instanceof RangeError) {
      throw new RangeError(
        `Invalid timeZone "${timeZone}". Use a valid IANA time-zone name, such as "UTC" or "Asia/Manila".`,
        { cause: error }
      );
    }
    throw error;
  }
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function validateReport(report, filePath) {
  if (
    report?.format !== "playwright-run-v1" ||
    typeof report.environment !== "string" ||
    !Array.isArray(report.tests)
  ) {
    throw new Error(
      `Unsupported or invalid report data in ${filePath}. Expected a Playwright run report.`
    );
  }

  for (const test of report.tests) {
    if (
      typeof test.caseId !== "string" ||
      typeof test.module !== "string" ||
      !["passed", "failed", "skipped"].includes(test.status)
    ) {
      throw new Error(`Invalid test result in ${filePath}.`);
    }
  }
}

function getPdfOutputPath(htmlOutputPath) {
  const parsedPath = path.parse(htmlOutputPath);
  return path.join(parsedPath.dir, `${parsedPath.name}.pdf`);
}

export function inferAppName(filePath, appNames = {}) {
  const parts = filePath.replaceAll("\\", "/").split("/");
  const testsIndex = parts.lastIndexOf("tests");
  const folderName = testsIndex === -1 ? undefined : parts[testsIndex + 1];
  if (!folderName || ["setup", "teardown"].includes(folderName.toLowerCase())) {
    return "Other";
  }
  return appNames[folderName] || folderName
    .split(/[-_]/)
    .filter(Boolean)
    .map((word) => word[0].toUpperCase() + word.slice(1))
    .join(" ");
}

export async function exportReportPdf(htmlFilePath, pdfFilePath) {
  const htmlPath = path.resolve(htmlFilePath);
  const pdfPath = path.resolve(pdfFilePath ?? getPdfOutputPath(htmlPath));
  await mkdir(path.dirname(pdfPath), { recursive: true });

  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(pathToFileURL(htmlPath).href, { waitUntil: "load" });
    await page.pdf({
      path: pdfPath,
      format: "A4",
      landscape: true,
      printBackground: true,
      margin: {
        top: "12mm",
        right: "12mm",
        bottom: "12mm",
        left: "12mm",
      },
    });
  } finally {
    await browser.close();
  }

  return pdfPath;
}

function summarizeCases(cases) {
  const summary = {
    total: cases.length,
    passed: 0,
    failed: 0,
    skipped: 0,
    flaky: 0,
    executed: 0,
    passRate: 0,
    coverage: 0,
  };

  for (const testCase of cases) {
    summary[testCase.status] += 1;
    if (testCase.flaky) {
      summary.flaky += 1;
    }
  }

  summary.executed = summary.passed + summary.failed;
  summary.passRate =
    summary.executed === 0 ? 0 : summary.passed / summary.executed;
  summary.coverage =
    summary.total === 0 ? 0 : summary.executed / summary.total;

  return summary;
}

function getReportAppName(report, result) {
  if (report.multiApp === false) {
    return result.app || report.rootProjectName || "Project";
  }
  return result.app || inferAppName(result.file || "");
}

export function aggregateReports(reports) {
  const environments = new Map();

  for (const report of reports) {
    let environment = environments.get(report.environment);
    if (!environment) {
      environment = {
        name: report.environment,
        appVersions: new Set(),
        generatedAt: [],
        cases: new Map(),
        runStatuses: new Set(),
      };
      environments.set(report.environment, environment);
    }

    environment.appVersions.add(report.appVersion || "Not specified");
    environment.generatedAt.push(report.generatedAt);
    environment.runStatuses.add(report.runStatus || "completed");

    for (const result of report.tests) {
      let testCase = environment.cases.get(result.caseId);
      if (!testCase) {
        testCase = {
          caseId: result.caseId,
          title: result.title,
          suite: result.suite ?? [],
          app: getReportAppName(report, result),
          module: result.module,
          file: result.file,
          executions: [],
        };
        environment.cases.set(result.caseId, testCase);
      }

      testCase.executions.push({
        project: result.project || "default",
        status: result.status,
        flaky: Boolean(result.flaky),
        durationMs: Number(result.durationMs) || 0,
        errors: Array.isArray(result.errors) ? result.errors : [],
      });
    }
  }

  const result = [...environments.values()].map((environment) => {
    const cases = [...environment.cases.values()].map((testCase) => {
      const statuses = testCase.executions.map((execution) => execution.status);
      const status = statuses.includes("failed")
        ? "failed"
        : statuses.includes("passed")
          ? "passed"
          : "skipped";
      const projects = [
        ...new Set(testCase.executions.map((execution) => execution.project)),
      ];

      return {
        ...testCase,
        status,
        flaky: testCase.executions.some((execution) => execution.flaky),
        projects,
        projectStatuses: projects.map((project) => {
          const projectExecutions = testCase.executions.filter(
            (execution) => execution.project === project
          );
          const projectResults = projectExecutions.map(
            (execution) => execution.status
          );
          return {
            name: project,
            status: projectResults.includes("failed")
              ? "failed"
              : projectResults.includes("passed")
                ? "passed"
                : "skipped",
          };
        }),
        durationMs: testCase.executions.reduce(
          (total, execution) => total + execution.durationMs,
          0
        ),
        errors: [
          ...new Set(testCase.executions.flatMap((execution) => execution.errors)),
        ],
      };
    });

    const modules = new Map();
    for (const testCase of cases) {
      let module = modules.get(testCase.module);
      if (!module) {
        module = [];
        modules.set(testCase.module, module);
      }
      module.push(testCase);
    }

    return {
      name: environment.name,
      appVersions: [...environment.appVersions].sort(),
      generatedAt: [...environment.generatedAt].sort(),
      runStatuses: [...environment.runStatuses].sort(),
      cases,
      summary: summarizeCases(cases),
      apps: [...new Set(cases.map((testCase) => testCase.app))]
        .sort((a, b) => a.localeCompare(b))
        .map((name) => {
          const appCases = cases.filter((testCase) => testCase.app === name);
          return {
            name,
            cases: appCases,
            summary: summarizeCases(appCases),
            modules: [...new Set(appCases.map((testCase) => testCase.module))]
              .sort((a, b) => a.localeCompare(b))
              .map((moduleName) => {
                const moduleCases = appCases.filter(
                  (testCase) => testCase.module === moduleName
                );
                return {
                  name: moduleName,
                  cases: moduleCases,
                  summary: summarizeCases(moduleCases),
                };
              }),
          };
        }),
      modules: [...modules.entries()]
        .map(([name, moduleCases]) => ({
          name,
          cases: moduleCases,
          summary: summarizeCases(moduleCases),
        }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    };
  });

  return result.sort((a, b) => a.name.localeCompare(b.name));
}

function percentage(value) {
  return `${(value * 100).toFixed(1)}%`;
}

function formatDateTime(value, timeZone) {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value || "Unknown"
    : `${getDateTimeFormatter(timeZone).format(date)} ${timeZone}`;
}

function compareGeneratedAtDescending(left, right) {
  const leftTime = new Date(left.generatedAt).getTime();
  const rightTime = new Date(right.generatedAt).getTime();
  const leftIsValid = Number.isFinite(leftTime);
  const rightIsValid = Number.isFinite(rightTime);

  if (leftIsValid && rightIsValid && leftTime !== rightTime) {
    return rightTime - leftTime;
  }
  if (leftIsValid !== rightIsValid) {
    return leftIsValid ? -1 : 1;
  }
  return left.generatedAt.localeCompare(right.generatedAt);
}

function getHistoryRunKey(run) {
  return `${run.environment}\u0000${run.runId || run.generatedAt}`;
}

function statusBadge(status) {
  return `<span class="badge ${escapeHtml(status)}">${escapeHtml(status)}</span>`;
}

function renderProjectStatuses(testCase, failedOnly = false) {
  return testCase.projectStatuses
    .filter(({ status }) => !failedOnly || status === "failed")
    .map(
      ({ name, status }) =>
        `<span class="badge browser-project ${escapeHtml(status)}">${escapeHtml(name)}: ${escapeHtml(status)}</span>`
    )
    .join(" ");
}

function renderSummaryTable(environments) {
  const rows = environments
    .map(
      (environment) => `
        <tr>
          <th>${escapeHtml(environment.name)}</th>
          <td>${environment.summary.total}</td>
          <td class="passed">${environment.summary.passed}</td>
          <td class="failed">${environment.summary.failed}</td>
          <td class="skipped">${environment.summary.skipped}</td>
          <td>${environment.summary.flaky}</td>
          <td>${environment.summary.executed}</td>
          <td>${percentage(environment.summary.passRate)}</td>
          <td>${percentage(environment.summary.coverage)}</td>
        </tr>`
    )
    .join("");

  return `
    <div class="table-wrap">
      <table>
        <thead><tr>
          <th>Environment</th><th>Scenarios</th><th>Passed</th><th>Failed</th>
          <th>Skipped</th><th>Flaky</th><th>Executed</th>
          <th>Pass rate (executed)</th><th>Execution coverage</th>
        </tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>`;
}

function renderAppSummaryTable(environments) {
  const rows = environments
    .flatMap((environment) =>
      environment.apps.map(
        (app) => `
        <tr>
          <th>${escapeHtml(environment.name)}</th>
          <th>${escapeHtml(app.name)}</th>
          <td>${app.summary.total}</td>
          <td class="passed">${app.summary.passed}</td>
          <td class="failed">${app.summary.failed}</td>
          <td class="skipped">${app.summary.skipped}</td>
          <td>${app.summary.flaky}</td>
          <td>${percentage(app.summary.passRate)}</td>
        </tr>`
      )
    )
    .join("");

  return `
    <div class="table-wrap">
      <table>
        <thead><tr>
          <th>Environment</th><th>App</th><th>Scenarios</th><th>Passed</th>
          <th>Failed</th><th>Skipped</th><th>Flaky</th><th>Pass rate</th>
        </tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>`;
}

function renderModuleTable(environments) {
  const appModules = [
    ...new Set(
      environments.flatMap((environment) =>
        environment.apps.flatMap((app) =>
          app.modules.map((module) => `${app.name}\u0000${module.name}`)
        )
      )
    ),
  ].sort((a, b) => a.localeCompare(b));
  const rows = appModules
    .map((appModule) => {
      const [appName, moduleName] = appModule.split("\u0000");
      const cells = environments
        .map((environment) => {
          const app = environment.apps.find((item) => item.name === appName);
          const module = app?.modules.find((item) => item.name === moduleName);
          if (!module) {
            return "<td>—</td>";
          }
          const { passed, failed, skipped } = module.summary;
          return `<td>${module.summary.total} <span class="muted">(${passed} / ${failed} / ${skipped})</span></td>`;
        })
        .join("");
      return `<tr><th>${escapeHtml(appName)} / ${escapeHtml(moduleName)}</th>${cells}</tr>`;
    })
    .join("");

  return `
    <div class="table-wrap">
      <table>
        <thead><tr><th>App / Module</th>${environments
          .map((environment) => `<th>${escapeHtml(environment.name)} cases (P / F / S)</th>`)
          .join("")}</tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>`;
}

function buildRunHistory(reports, maxHistoryRuns) {
  const runs = new Map();
  for (const report of reports) {
    const apps = new Map();
    for (const result of report.tests) {
      const appName = getReportAppName(report, result);
      let cases = apps.get(appName);
      if (!cases) {
        cases = new Map();
        apps.set(appName, cases);
      }

      const existing = cases.get(result.caseId);
      const executions = existing?.executions ?? [];
      executions.push(result);
      const statuses = executions.map((execution) => execution.status);
      cases.set(result.caseId, {
        caseId: result.caseId,
        title: result.title,
        module: result.module,
        flaky: executions.some((execution) => Boolean(execution.flaky)),
        status: statuses.includes("failed")
          ? "failed"
          : statuses.includes("passed")
            ? "passed"
            : "skipped",
        executions,
      });
    }

    for (const [app, cases] of apps) {
      const key = `${report.environment}\u0000${app}`;
      const historyRuns = runs.get(key) ?? [];
      const caseList = [...cases.values()];
      historyRuns.push({
        environment: report.environment,
        app,
        runId: report.runId,
        generatedAt: report.generatedAt || "Unknown",
        cases: caseList,
        summary: summarizeCases(caseList),
      });
      runs.set(key, historyRuns);
    }
  }

  const history = [...runs.values()]
    .flatMap((historyRuns) => {
      historyRuns.sort((a, b) => a.generatedAt.localeCompare(b.generatedAt));
      return historyRuns.map((current, index) => {
        const previous = historyRuns[index - 1];
        const previousCases = new Map(
          (previous?.cases ?? []).map((testCase) => [
            testCase.caseId,
            testCase,
          ])
        );
        const currentCases = new Map(
          current.cases.map((testCase) => [testCase.caseId, testCase])
        );
        const changedCases = [
          ...new Set([...previousCases.keys(), ...currentCases.keys()]),
        ]
          .map((caseId) => ({
            previous: previousCases.get(caseId),
            current: currentCases.get(caseId),
          }))
          .filter(({ previous: oldCase, current: newCase }) =>
            oldCase && newCase
              ? oldCase.status !== newCase.status ||
                Boolean(oldCase.flaky) !== Boolean(newCase.flaky)
              : Boolean(oldCase || newCase)
          );
        return { ...current, previous, changedCases };
      });
    })
    .sort(
      (a, b) =>
        a.environment.localeCompare(b.environment) ||
        a.app.localeCompare(b.app) ||
        a.generatedAt.localeCompare(b.generatedAt)
    );

  if (maxHistoryRuns === 0) {
    return [];
  }

  const environmentRuns = new Map();
  for (const run of history) {
    const groups = environmentRuns.get(run.environment) ?? new Map();
    groups.set(getHistoryRunKey(run), run);
    environmentRuns.set(run.environment, groups);
  }

  const displayedRunKeys = new Set();
  for (const groups of environmentRuns.values()) {
    const latestRuns = [...groups.entries()]
      .map(([key, run]) => ({ key, ...run }))
      .sort(compareGeneratedAtDescending)
      .slice(0, maxHistoryRuns);
    for (const run of latestRuns) {
      displayedRunKeys.add(run.key);
    }
  }

  return history.map((run) => ({
    ...run,
    displayInHistory: displayedRunKeys.has(getHistoryRunKey(run)),
  }));
}

function renderRunHistory(history, timeZone) {
  if (history.length === 0) {
    return `<p class="muted">No archived test runs yet. History is recorded automatically after each Playwright run.</p>`;
  }

  const runGroups = new Map();
  for (const run of history) {
    if (run.displayInHistory === false) {
      continue;
    }
    const key = getHistoryRunKey(run);
    const group = runGroups.get(key) ?? {
      environment: run.environment,
      runId: run.runId,
      generatedAt: run.generatedAt,
      apps: [],
    };
    group.apps.push(run);
    runGroups.set(key, group);
  }

  const groupedRuns = [...runGroups.values()].sort(
    (left, right) =>
      compareGeneratedAtDescending(left, right) ||
      left.environment.localeCompare(right.environment)
  );
  const rows = groupedRuns
    .map((group) => {
      const apps = group.apps
        .sort((left, right) => left.app.localeCompare(right.app))
        .map(
          (run) => `
          <div class="history-app">
            <strong>${escapeHtml(run.app)}</strong>
            <span class="history-counts">${run.summary.passed} / ${run.summary.failed} / ${run.summary.skipped}</span>
          </div>`
        )
        .join("");
      return `
        <tr>
          <th>${escapeHtml(group.environment)}</th>
          <td>${escapeHtml(formatDateTime(group.generatedAt, timeZone))}</td>
          <td>${apps}</td>
        </tr>`;
    })
    .join("");
  const latestRuns = new Map();
  for (const run of history) {
    latestRuns.set(`${run.environment}\u0000${run.app}`, run);
  }
  const comparisons = [...latestRuns.values()]
    .filter((run) => run.previous)
    .sort(
      (left, right) =>
        compareGeneratedAtDescending(left, right) ||
        left.environment.localeCompare(right.environment) ||
        left.app.localeCompare(right.app)
    );
  const changes = comparisons
    .flatMap((run) =>
      run.changedCases.map(({ previous, current }) => {
        const testCase = current ?? previous;
        return `
          <tr>
            <td>${escapeHtml(run.environment)}</td>
            <td>${escapeHtml(run.app)}</td>
            <td>${escapeHtml(testCase.module)}</td>
            <td>${escapeHtml(testCase.title)}</td>
            <td>${renderHistoryOutcome(previous)}</td>
            <td>${renderHistoryOutcome(current)}</td>
          </tr>`;
      })
    )
    .join("");
  const comparisonRanges = comparisons
    .map(
      (run) =>
        `${escapeHtml(run.environment)} / ${escapeHtml(run.app)}: current ${escapeHtml(
          formatDateTime(run.generatedAt, timeZone)
        )}, previous ${escapeHtml(
          formatDateTime(run.previous.generatedAt, timeZone)
        )}`
    )
    .join("<br>");

  return `
    <p class="muted">Run history is grouped by test run, with apps from the same multi-app run shown together. Times are displayed in ${escapeHtml(timeZone)}. The scenario comparison below only compares the latest run with its immediately previous run for each environment/app.</p>
    <div class="table-wrap">
      <table>
        <thead><tr><th>Environment</th><th>Run (${escapeHtml(timeZone)})</th><th>Apps (Passed / Failed / Skipped)</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
    ${
      comparisons.length === 0
        ? `<p class="muted">No previous archived run is available for comparison.</p>`
        : changes
        ? `<h3>Scenario changes (current run vs previous run)</h3><p class="muted">${comparisonRanges}</p><div class="table-wrap"><table><thead><tr><th>Environment</th><th>App</th><th>Module</th><th>Scenario</th><th>Previous</th><th>Current</th></tr></thead><tbody>${changes}</tbody></table></div>`
          : `<p>No scenario status or flaky changes between the latest runs and their previous runs.</p>`
    }`;
}

function renderHistoryOutcome(testCase) {
  if (!testCase) {
    return "Not present";
  }
  return `${statusBadge(testCase.status)}${
    testCase.flaky ? ' <span class="badge flaky">flaky</span>' : ""
  }`;
}

function renderEnvironmentTable(environments, timeZone) {
  const rows = environments
    .map(
      (environment) => `
        <tr>
          <th>${escapeHtml(environment.name)}</th>
          <td>${environment.appVersions.map(escapeHtml).join(", ")}</td>
          <td>${environment.runStatuses.map(escapeHtml).join(", ")}</td>
          <td>${environment.generatedAt
            .map((timestamp) =>
              escapeHtml(formatDateTime(timestamp, timeZone))
            )
            .join("<br>")}</td>
        </tr>`
    )
    .join("");

  return `
    <div class="table-wrap">
      <table>
        <thead><tr><th>Environment</th><th>Application version</th><th>Run status</th><th>Run generated at</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>`;
}

function renderDifferences(environments) {
  if (environments.length < 2) {
    return `<p class="muted">Provide at least two environment result files to compare outcomes.</p>`;
  }

  const [baseline, ...comparisons] = environments;
  const rows = [];

  for (const comparison of comparisons) {
    const baselineCases = new Map(
      baseline.cases.map((testCase) => [testCase.caseId, testCase])
    );
    const comparisonCases = new Map(
      comparison.cases.map((testCase) => [testCase.caseId, testCase])
    );
    const caseIds = new Set([...baselineCases.keys(), ...comparisonCases.keys()]);

    for (const caseId of caseIds) {
      const baselineCase = baselineCases.get(caseId);
      const comparisonCase = comparisonCases.get(caseId);
      if (baselineCase?.status === comparisonCase?.status) {
        continue;
      }

      rows.push(`
        <tr>
          <td>${escapeHtml(baselineCase?.app ?? comparisonCase.app)}</td>
          <td>${escapeHtml(baselineCase?.module ?? comparisonCase.module)}</td>
          <td>${escapeHtml(baselineCase?.title ?? comparisonCase.title)}</td>
          <td>${baselineCase ? statusBadge(baselineCase.status) : "Not present"}</td>
          <td>${escapeHtml(comparison.name)}</td>
          <td>${comparisonCase ? statusBadge(comparisonCase.status) : "Not present"}</td>
        </tr>`);
    }
  }

  return rows.length
    ? `<div class="table-wrap"><table><thead><tr><th>App</th><th>Module</th><th>Scenario</th><th>${escapeHtml(
        baseline.name
      )}</th><th>Compared environment</th><th>Result</th></tr></thead><tbody>${rows.join(
        ""
      )}</tbody></table></div>`
    : `<p>No outcome differences were found between the supplied environments.</p>`;
}

function renderCaseDetails(environment) {
  return environment.apps
    .map((app) => {
      const rows = app.cases
        .slice()
        .sort(
          (a, b) =>
            a.module.localeCompare(b.module) || a.title.localeCompare(b.title)
        )
        .map(
          (testCase) => `
        <tr>
          <td>${escapeHtml(testCase.module)}</td>
          <td>${escapeHtml(testCase.title)}${testCase.flaky ? ' <span class="badge flaky">flaky retry</span>' : ""}</td>
          <td>${statusBadge(testCase.status)}</td>
          <td>${renderProjectStatuses(testCase)}</td>
          <td>${(testCase.durationMs / 1000).toFixed(2)}s</td>
        </tr>`
        )
        .join("");
      return `
    <details class="app-scenarios" open>
      <summary>${escapeHtml(environment.name)} — ${escapeHtml(app.name)}</summary>
      <div class="table-wrap">
      <table>
        <thead><tr><th>Module</th><th>Scenario</th><th>Result</th><th>Browser project(s)</th><th>Duration</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
      </div>
    </details>`;
    })
    .join("");
}

function renderFailedCases(environments) {
  const groupedCases = new Map();
  for (const environment of environments) {
    for (const testCase of environment.cases) {
      const key = `${testCase.app}\u0000${testCase.caseId}`;
      const environmentCases = groupedCases.get(key) ?? new Map();
      environmentCases.set(environment.name, testCase);
      groupedCases.set(key, environmentCases);
    }
  }

  const failedCases = [...groupedCases.values()]
    .filter((cases) => [...cases.values()].some((testCase) => testCase.status === "failed"))
    .sort((left, right) => {
      const leftCase = [...left.values()][0];
      const rightCase = [...right.values()][0];
      return (
        leftCase.app.localeCompare(rightCase.app) ||
        leftCase.module.localeCompare(rightCase.module) ||
        leftCase.title.localeCompare(rightCase.title)
      );
    });

  if (failedCases.length === 0) {
    return `<p class="muted">No failed scenarios in the supplied results.</p>`;
  }

  const rows = failedCases
    .map((cases) => {
      const testCase = [...cases.values()][0];
      const environmentCells = environments
        .map((environment) => {
          const result = cases.get(environment.name);
          if (!result) {
            return "<td>Not present</td>";
          }
          const failedProjects =
            result.status === "failed"
              ? `<br><span class="muted">Failed browser(s):</span> ${renderProjectStatuses(result, true)}`
              : "";
          return `<td>${statusBadge(result.status)}${failedProjects}</td>`;
        })
        .join("");
      const remarks = environments
        .filter((environment) => cases.get(environment.name)?.status === "failed")
        .map((environment) => {
          const errors = cases.get(environment.name).errors;
          return `${escapeHtml(environment.name)}: ${
            errors.map(escapeHtml).join("<br>") || "No failure details provided"
          }`;
        })
        .join("<br>");

      return `
        <tr>
          <td>${escapeHtml(testCase.app)}</td>
          <td>${escapeHtml(testCase.module)}</td>
          <td>${escapeHtml(testCase.title)}</td>
          ${environmentCells}
          <td>${remarks}</td>
        </tr>`;
    })
    .join("");

  return `
    <div class="table-wrap">
      <table>
        <thead><tr><th>App</th><th>Module</th><th>Scenario</th>${environments
          .map((environment) => `<th>${escapeHtml(environment.name)}</th>`)
          .join("")}<th>Remarks</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>`;
}

export function renderReport(
  environments,
  history = [],
  timeZone = DEFAULT_TIME_ZONE
) {
  validateTimeZone(timeZone);
  const generatedAt = new Date().toISOString();

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Playwright Test Execution Report</title>
  <style>
    :root { color-scheme: light; font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #172033; background: #f5f7fb; }
    body { margin: 0; padding: 32px 18px 56px; }
    main { max-width: 1180px; margin: auto; }
    h1 { margin: 0 0 8px; font-size: clamp(1.8rem, 4vw, 2.5rem); }
    h2 { margin: 34px 0 14px; font-size: 1.35rem; }
    h3 { margin: 26px 0 10px; }
    .subtle, .muted { color: #657187; }
    .panel { background: white; border: 1px solid #dce3ee; border-radius: 12px; padding: 20px; box-shadow: 0 3px 12px #2538580a; }
    .table-wrap { overflow-x: auto; background: white; border: 1px solid #d7dfeb; border-radius: 9px; }
    table { width: 100%; border-collapse: collapse; min-width: 700px; }
    th, td { padding: 10px 12px; text-align: left; vertical-align: top; border-bottom: 1px solid #e1e7f0; }
    thead th { background: #f3f6fa; color: #39465c; font-weight: 650; }
    tbody tr:last-child th, tbody tr:last-child td { border-bottom: 0; }
    .passed { color: #167447; } .failed { color: #b42318; } .skipped { color: #8a5a00; }
    .badge { display: inline-block; border-radius: 999px; padding: 3px 8px; font-size: .82rem; font-weight: 650; text-transform: capitalize; background: #edf1f7; }
    .badge.passed { background: #e6f5ed; } .badge.failed { background: #fdebea; } .badge.skipped { background: #fff3d6; } .badge.flaky { background: #fff3d6; color: #8a5a00; }
    .browser-project { margin: 0 4px 4px 0; white-space: nowrap; }
    .history-app { display: flex; justify-content: space-between; gap: 16px; }
    .history-app + .history-app { margin-top: 5px; padding-top: 5px; border-top: 1px solid #e1e7f0; }
    .history-counts { white-space: nowrap; font-variant-numeric: tabular-nums; }
    .notice { margin-top: 16px; border-left: 4px solid #5273b8; padding: 12px 14px; background: #eef3ff; border-radius: 4px; }
    details { margin-top: 24px; } summary { cursor: pointer; font-weight: 650; }
    @page { size: A4 landscape; margin: 12mm; }
    @media print {
      body { background: white; padding: 0; font-size: 10pt; }
      .panel, .table-wrap { box-shadow: none; }
      .table-wrap { overflow: visible; }
      table { min-width: 0; }
      thead { display: table-header-group; }
      tr { break-inside: avoid; }
    }
  </style>
</head>
<body>
<main>
  <h1>Test Execution Report</h1>
  <p class="subtle">Generated ${escapeHtml(formatDateTime(generatedAt, timeZone))} · Results are grouped by environment, app, and scenario.</p>

  <section class="panel">
    <h2>1. Executive Summary</h2>
    <p>This report summarizes the Playwright scenarios found in the supplied run files. Each scenario is counted once per environment; if it ran in multiple browser projects, any failure makes its overall result a failure.</p>
    ${renderSummaryTable(environments)}
    <div class="notice">Executed = passed + failed. Pass rate = passed / executed. Execution coverage = executed / scenarios discovered in these run files. Flaky retries are included in the final passed result and shown separately. Skipped tests are not included in the executed count.</div>
  </section>

  <section class="panel" style="margin-top:20px">
    <h2>2. Results by App</h2>
    ${renderAppSummaryTable(environments)}
  </section>

  <section class="panel" style="margin-top:20px">
    <h2>3. Scope and Environment</h2>
    ${renderEnvironmentTable(environments, timeZone)}
  </section>

  <section class="panel" style="margin-top:20px">
    <h2>4. Results by App and Module</h2>
    <p class="muted">P = passed, F = failed, S = skipped. Rows are counted by unique scenario.</p>
    ${renderModuleTable(environments)}
  </section>

  <section class="panel" style="margin-top:20px">
    <h2>5. Differences Between Environments</h2>
    ${renderDifferences(environments)}
  </section>

  <section class="panel" style="margin-top:20px">
    <h2>6. Failed Test Cases</h2>
    ${renderFailedCases(environments)}
  </section>

  <section class="panel" style="margin-top:20px">
    <h2>7. Scenario Results</h2>
    ${environments.map(renderCaseDetails).join("")}
  </section>

  <section class="panel" style="margin-top:20px">
    <h2>8. Test Run History</h2>
    ${renderRunHistory(history, timeZone)}
  </section>

  <p class="notice">This version reports only scenarios discovered by Playwright in the supplied runs. Planned-but-unrun cases and N/A classifications require a separate test-case inventory; they are not inferred from skipped or missing tests.</p>
</main>
</body>
</html>`;
}

async function findDefaultInputs(directory) {
  let files;
  try {
    files = await readdir(directory);
  } catch (error) {
    if (error.code === "ENOENT") {
      return [];
    }
    throw error;
  }

  return files
    .filter((file) => /^report-.+\.json$/i.test(file))
    .sort()
    .map((file) => path.join(directory, file));
}

async function findHistoryInputs(directory) {
  let files;
  try {
    files = await readdir(directory);
  } catch (error) {
    if (error.code === "ENOENT") {
      return [];
    }
    throw error;
  }

  return files
    .filter((file) => /^run-.+\.json$/i.test(file))
    .sort()
    .map((file) => path.join(directory, file));
}

async function readReports(filePaths) {
  return Promise.all(
    filePaths.map(async (filePath) => {
      const absolutePath = path.resolve(filePath);
      let report;
      try {
        report = JSON.parse(await readFile(absolutePath, "utf8"));
      } catch (error) {
        throw new Error(
          `Could not read report file ${absolutePath}: ${error.message}`
        );
      }
      validateReport(report, absolutePath);
      return report;
    })
  );
}

function uniqueHistoryReports(reports) {
  const seen = new Set();
  return reports.filter((report) => {
    const key = report.runId
      ? `${report.environment}\u0000${report.runId}`
      : report.generatedAt
        ? `${report.environment}\u0000${report.generatedAt}`
        : undefined;
    if (!key) {
      return true;
    }
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

async function parseArguments(args) {
  const inputFiles = [];
  let outputFile = DEFAULT_OUTPUT_FILE;
  let timeZone = DEFAULT_TIME_ZONE;

  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === "--output") {
      const next = args[index + 1];
      if (!next || next.startsWith("--")) {
        throw new Error("The --output option requires a file path.");
      }
      outputFile = next;
      index += 1;
    } else if (args[index] === "--time-zone") {
      const next = args[index + 1];
      if (!next || next.startsWith("--")) {
        throw new Error(
          "The --time-zone option requires an IANA time-zone name."
        );
      }
      timeZone = next;
      validateTimeZone(timeZone);
      index += 1;
    } else if (args[index].startsWith("--")) {
      throw new Error(`Unknown option: ${args[index]}`);
    } else {
      inputFiles.push(args[index]);
    }
  }

  return {
    inputFiles:
      inputFiles.length > 0
        ? inputFiles
        : await findDefaultInputs(DEFAULT_INPUT_DIRECTORY),
    outputFile,
    timeZone,
  };
}

export async function buildReport(
  inputFiles,
  outputFile = DEFAULT_OUTPUT_FILE,
  {
    historyInputFiles = [],
    maxHistoryRuns = DEFAULT_MAX_HISTORY_RUNS,
    timeZone = DEFAULT_TIME_ZONE,
  } = {}
) {
  if (inputFiles.length === 0) {
    throw new Error(
      "No report input files found. Run tests first or provide JSON files explicitly."
    );
  }
  validateMaxHistoryRuns(maxHistoryRuns);
  validateTimeZone(timeZone);

  const [reports, historicalReports] = await Promise.all([
    readReports(inputFiles),
    readReports(
      uniquePaths([
        ...(await findHistoryInputs(DEFAULT_HISTORY_DIRECTORY)),
        ...historyInputFiles,
        ...inputFiles,
      ])
    ),
  ]);
  const history = buildRunHistory(
    uniqueHistoryReports(historicalReports),
    maxHistoryRuns
  );
  const environments = aggregateReports(reports);
  const html = renderReport(environments, history, timeZone);
  const absoluteOutputPath = path.resolve(outputFile);

  await mkdir(path.dirname(absoluteOutputPath), { recursive: true });
  await writeFile(absoluteOutputPath, html);
  await exportReportPdf(absoluteOutputPath);
  return absoluteOutputPath;
}

function validateMaxHistoryRuns(maxHistoryRuns) {
  if (!Number.isInteger(maxHistoryRuns) || maxHistoryRuns < 0) {
    throw new TypeError("maxHistoryRuns must be a non-negative integer.");
  }
}

function uniquePaths(filePaths) {
  return [...new Set(filePaths.map((filePath) => path.resolve(filePath)))];
}

export async function buildLatestReport({
  outputFile = DEFAULT_OUTPUT_FILE,
  additionalInputFiles = [],
  historyInputFiles = [],
  historyDirectory = DEFAULT_HISTORY_DIRECTORY,
  maxHistoryRuns = DEFAULT_MAX_HISTORY_RUNS,
  timeZone = DEFAULT_TIME_ZONE,
} = {}) {
  const defaultInputs = await findDefaultInputs(DEFAULT_INPUT_DIRECTORY);
  const inputFiles = [
    ...uniquePaths([...defaultInputs, ...additionalInputFiles]),
  ];
  const archivedInputs = await findHistoryInputs(historyDirectory);
  return buildReport(inputFiles, outputFile, {
    historyInputFiles: [...archivedInputs, ...historyInputFiles],
    maxHistoryRuns,
    timeZone,
  });
}

export async function runCli(args = process.argv.slice(2)) {
  try {
    const { inputFiles, outputFile, timeZone } = await parseArguments(args);
    const outputPath =
      inputFiles.length > 0
        ? await buildReport(inputFiles, outputFile, { timeZone })
        : await buildLatestReport({ outputFile, timeZone });
    console.log(
      `Reports written to ${outputPath} and ${getPdfOutputPath(outputPath)}`
    );
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await runCli();
}
