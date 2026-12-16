#!/usr/bin/env node
import { readFile, readdir, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "@playwright/test";

const DEFAULT_INPUT_DIRECTORY = "test-results";
const DEFAULT_OUTPUT_FILE = "test-results/summary.html";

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

      return {
        ...testCase,
        status,
        flaky: testCase.executions.some((execution) => execution.flaky),
        projects: [...new Set(testCase.executions.map((item) => item.project))],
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

function statusBadge(status) {
  return `<span class="badge ${escapeHtml(status)}">${escapeHtml(status)}</span>`;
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

function renderModuleTable(environments) {
  const moduleNames = [
    ...new Set(environments.flatMap((environment) => environment.modules.map((item) => item.name))),
  ].sort((a, b) => a.localeCompare(b));
  const rows = moduleNames
    .map((moduleName) => {
      const cells = environments
        .map((environment) => {
          const module = environment.modules.find(
            (item) => item.name === moduleName
          );
          if (!module) {
            return "<td>—</td>";
          }
          const { passed, failed, skipped } = module.summary;
          return `<td>${module.summary.total} <span class="muted">(${passed} / ${failed} / ${skipped})</span></td>`;
        })
        .join("");
      return `<tr><th>${escapeHtml(moduleName)}</th>${cells}</tr>`;
    })
    .join("");

  return `
    <div class="table-wrap">
      <table>
        <thead><tr><th>Module</th>${environments
          .map((environment) => `<th>${escapeHtml(environment.name)} cases (P / F / S)</th>`)
          .join("")}</tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>`;
}

function renderEnvironmentTable(environments) {
  const rows = environments
    .map(
      (environment) => `
        <tr>
          <th>${escapeHtml(environment.name)}</th>
          <td>${environment.appVersions.map(escapeHtml).join(", ")}</td>
          <td>${environment.runStatuses.map(escapeHtml).join(", ")}</td>
          <td>${environment.generatedAt.map(escapeHtml).join("<br>")}</td>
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
          <td>${escapeHtml(baselineCase?.module ?? comparisonCase.module)}</td>
          <td>${escapeHtml(baselineCase?.title ?? comparisonCase.title)}</td>
          <td>${baselineCase ? statusBadge(baselineCase.status) : "Not present"}</td>
          <td>${escapeHtml(comparison.name)}</td>
          <td>${comparisonCase ? statusBadge(comparisonCase.status) : "Not present"}</td>
        </tr>`);
    }
  }

  return rows.length
    ? `<div class="table-wrap"><table><thead><tr><th>Module</th><th>Scenario</th><th>${escapeHtml(
        baseline.name
      )}</th><th>Compared environment</th><th>Result</th></tr></thead><tbody>${rows.join(
        ""
      )}</tbody></table></div>`
    : `<p>No outcome differences were found between the supplied environments.</p>`;
}

function renderCaseDetails(environment) {
  const rows = environment.cases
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
          <td>${escapeHtml(testCase.projects.join(", "))}</td>
          <td>${(testCase.durationMs / 1000).toFixed(2)}s</td>
          <td>${testCase.errors.map(escapeHtml).join("<br>") || "—"}</td>
        </tr>`
    )
    .join("");

  return `
    <h3>${escapeHtml(environment.name)}</h3>
    <div class="table-wrap">
      <table>
        <thead><tr><th>Module</th><th>Scenario</th><th>Result</th><th>Project(s)</th><th>Duration</th><th>Failure details</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>`;
}

export function renderReport(environments) {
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
  <p class="subtle">Generated ${escapeHtml(generatedAt)} · Results are grouped by environment and scenario.</p>

  <section class="panel">
    <h2>1. Executive Summary</h2>
    <p>This report summarizes the Playwright scenarios found in the supplied run files. Each scenario is counted once per environment; if it ran in multiple browser projects, any failure makes its overall result a failure.</p>
    ${renderSummaryTable(environments)}
    <div class="notice">Executed = passed + failed. Pass rate = passed / executed. Execution coverage = executed / scenarios discovered in these run files. Flaky retries are included in the final passed result and shown separately. Skipped tests are not included in the executed count.</div>
  </section>

  <section class="panel" style="margin-top:20px">
    <h2>2. Scope and Environment</h2>
    ${renderEnvironmentTable(environments)}
  </section>

  <section class="panel" style="margin-top:20px">
    <h2>3. Results by Module</h2>
    <p class="muted">P = passed, F = failed, S = skipped. Rows are counted by unique scenario.</p>
    ${renderModuleTable(environments)}
  </section>

  <section class="panel" style="margin-top:20px">
    <h2>4. Differences Between Environments</h2>
    ${renderDifferences(environments)}
  </section>

  <section class="panel" style="margin-top:20px">
    <h2>5. Scenario Results</h2>
    ${environments.map(renderCaseDetails).join("")}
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

async function parseArguments(args) {
  const inputFiles = [];
  let outputFile = DEFAULT_OUTPUT_FILE;

  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === "--output") {
      const next = args[index + 1];
      if (!next || next.startsWith("--")) {
        throw new Error("The --output option requires a file path.");
      }
      outputFile = next;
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
  };
}

export async function buildReport(inputFiles, outputFile = DEFAULT_OUTPUT_FILE) {
  if (inputFiles.length === 0) {
    throw new Error(
      "No report input files found. Run tests first or provide JSON files explicitly."
    );
  }

  const reports = await Promise.all(
    inputFiles.map(async (filePath) => {
      const absolutePath = path.resolve(filePath);
      let report;
      try {
        report = JSON.parse(await readFile(absolutePath, "utf8"));
      } catch (error) {
        throw new Error(`Could not read report file ${absolutePath}: ${error.message}`);
      }
      validateReport(report, absolutePath);
      return report;
    })
  );
  const environments = aggregateReports(reports);
  const html = renderReport(environments);
  const absoluteOutputPath = path.resolve(outputFile);

  await mkdir(path.dirname(absoluteOutputPath), { recursive: true });
  await writeFile(absoluteOutputPath, html);
  await exportReportPdf(absoluteOutputPath);
  return absoluteOutputPath;
}

export async function buildLatestReport({
  outputFile = DEFAULT_OUTPUT_FILE,
  additionalInputFiles = [],
} = {}) {
  const defaultInputs = await findDefaultInputs(DEFAULT_INPUT_DIRECTORY);
  const inputFiles = [
    ...new Set(
      [...defaultInputs, ...additionalInputFiles].map((filePath) =>
        path.resolve(filePath)
      )
    ),
  ];
  return buildReport(inputFiles, outputFile);
}

export async function runCli(args = process.argv.slice(2)) {
  try {
    const { inputFiles, outputFile } = await parseArguments(args);
    const outputPath =
      inputFiles.length > 0
        ? await buildReport(inputFiles, outputFile)
        : await buildLatestReport({ outputFile });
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
