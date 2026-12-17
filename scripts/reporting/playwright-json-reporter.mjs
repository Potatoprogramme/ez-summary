import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import {
  buildLatestReport,
  inferAppName,
  validateTimeZone,
} from "./build-report.mjs";

const ENVIRONMENT_LABELS = [
  ["review", "Review"],
  ["canary", "Canary"],
  ["staging", "Staging"],
  ["stage", "Staging"],
  ["production", "Production"],
  ["prod", "Production"],
  ["qa", "QA"],
  ["development", "Development"],
  ["dev", "Development"],
  ["test", "Test"],
];

function getEnvironment() {
  const explicitEnvironment = process.env.TEST_ENV?.trim();
  if (explicitEnvironment) {
    return explicitEnvironment;
  }

  const urlTokens = (process.env.BASE_URL ?? "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

  for (const [token, label] of ENVIRONMENT_LABELS) {
    if (urlTokens.includes(token)) {
      return label;
    }
  }

  return "Local";
}

function safeName(value) {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

function getModule(filePath, multiApp) {
  const parts = filePath.replaceAll("\\", "/").split("/");
  const testsIndex = parts.lastIndexOf("tests");
  const moduleParts =
    testsIndex === -1
      ? parts.slice(0, -1)
      : parts.slice(testsIndex + (multiApp ? 2 : 1), -1);

  if (moduleParts.length === 0) {
    return "Other";
  }

  return moduleParts
    .map((part) =>
      part
        .split(/[-_]/)
        .filter(Boolean)
        .map((word) => word[0].toUpperCase() + word.slice(1))
        .join(" ")
    )
    .join(" / ");
}

function getDescribeTitles(test) {
  const titles = [];
  let suite = test.parent;

  while (suite && suite.type !== "file") {
    if (suite.type === "describe") {
      titles.unshift(suite.title);
    }
    suite = suite.parent;
  }

  return titles;
}

function getStatus(outcome) {
  if (outcome === "unexpected") {
    return "failed";
  }
  if (outcome === "skipped") {
    return "skipped";
  }
  return "passed";
}

async function getRootProject(rootDir) {
  let directory = path.resolve(rootDir);
  while (true) {
    let packageJson;
    try {
      packageJson = await readFile(path.join(directory, "package.json"), "utf8");
    } catch (error) {
      if (error.code !== "ENOENT") {
        throw error;
      }
    }

    if (packageJson !== undefined) {
      const packageName = JSON.parse(packageJson).name;
      if (typeof packageName === "string" && packageName.trim()) {
        return { name: packageName.trim(), directory };
      }
    }

    const parentDirectory = path.dirname(directory);
    if (parentDirectory === directory) {
      break;
    }
    directory = parentDirectory;
  }

  const absoluteRootDir = path.resolve(rootDir);
  const projectDirectory =
    path.basename(absoluteRootDir).toLowerCase() === "tests"
      ? path.dirname(absoluteRootDir)
      : absoluteRootDir;
  return {
    name: path.basename(projectDirectory),
    directory: projectDirectory,
  };
}

export default class PlaywrightJsonReporter {
  constructor(options = {}) {
    this.environment = getEnvironment();
    this.appVersion = process.env.APP_VERSION?.trim() || "Not specified";
    const defaultFile = path.join(
      "test-results",
      `report-${safeName(this.environment) || "local"}.json`
    );
    this.outputFile = path.resolve(
      options.outputFile || process.env.PW_RESULTS_FILE || defaultFile
    );
    this.summaryOutputFile = path.resolve(
      options.summaryOutputFile || path.join("test-results", "summary.html")
    );
    this.historyDirectory = options.historyDirectory
      ? path.resolve(options.historyDirectory)
      : undefined;
    this.appNames = options.appNames || {};
    this.multiApp = options.multiApp ?? true;
    if (typeof this.multiApp !== "boolean") {
      throw new TypeError("multiApp must be a boolean.");
    }
    this.maxHistoryRuns = options.maxHistoryRuns ?? 3;
    if (!Number.isInteger(this.maxHistoryRuns) || this.maxHistoryRuns < 0) {
      throw new TypeError("maxHistoryRuns must be a non-negative integer.");
    }
    this.timeZone = options.timeZone ?? "UTC";
    validateTimeZone(this.timeZone);
    this.rootDir = process.cwd();
    this.suite = undefined;
  }

  onBegin(config, suite) {
    this.rootDir = config.rootDir;
    this.suite = suite;
  }

  printsToStdio() {
    return false;
  }

  async onEnd(runResult) {
    try {
      if (!this.suite) {
        throw new Error("Playwright reporter did not receive the test suite.");
      }
      const rootProject = await getRootProject(this.rootDir);
      const rootProjectName = this.multiApp ? undefined : rootProject.name;
      const historyDirectory =
        this.historyDirectory ||
        path.join(rootProject.directory, "ez-summary-history");

      const tests = this.suite
        .allTests()
        .filter((test) => {
          const relativeFile = path
            .relative(this.rootDir, test.location.file)
            .replaceAll("\\", "/");
          const parts = test.location.file.replaceAll("\\", "/").split("/");
          const testsIndex = parts.lastIndexOf("tests");
          const appFolder = parts[testsIndex + 1]?.toLowerCase();
          return (
            test.results.length > 0 &&
            !["setup", "teardown"].includes(
              test.parent.project()?.name?.toLowerCase()
            ) &&
            !["setup", "teardown"].includes(appFolder)
          );
        })
        .map((test) => {
          const relativeFile = path
            .relative(this.rootDir, test.location.file)
            .replaceAll("\\", "/");
          const titles = [...getDescribeTitles(test), test.title];
          const finalResult = test.results[test.results.length - 1];
          const errors =
            test.outcome() === "unexpected"
              ? (finalResult?.errors ?? [])
                  .map((error) => error.message)
                  .filter(Boolean)
              : [];

          return {
            caseId: `${relativeFile}::${titles.join(" > ")}`,
            title: test.title,
            suite: titles.slice(0, -1),
            app: this.multiApp
              ? inferAppName(test.location.file, this.appNames)
              : rootProjectName,
            module: getModule(test.location.file, this.multiApp),
            file: relativeFile,
            project: test.parent.project()?.name ?? "default",
            status: getStatus(test.outcome()),
            flaky: test.outcome() === "flaky",
            durationMs: test.results.reduce(
              (duration, result) => duration + result.duration,
              0
            ),
            errors,
          };
        });

      const report = {
        format: "playwright-run-v1",
        runId: randomUUID(),
        multiApp: this.multiApp,
        ...(rootProjectName ? { rootProjectName } : {}),
        environment: this.environment,
        appVersion: this.appVersion,
        generatedAt: new Date().toISOString(),
        runStatus: runResult.status,
        tests,
      };

      await mkdir(path.dirname(this.outputFile), { recursive: true });
      const serializedReport = `${JSON.stringify(report, null, 2)}\n`;
      await writeFile(this.outputFile, serializedReport);
      await mkdir(historyDirectory, { recursive: true });
      const archiveFile = `run-${safeName(this.environment) || "local"}-${report.generatedAt.replaceAll(
        /[:.]/g,
        "-"
      )}-${report.runId.slice(0, 8)}.json`;
      await writeFile(
        path.join(historyDirectory, archiveFile),
        serializedReport,
        { flag: "wx" }
      );
      await buildLatestReport({
        outputFile: this.summaryOutputFile,
        additionalInputFiles: [this.outputFile],
        currentInputFilesOnly: true,
        historyDirectory,
        maxHistoryRuns: this.maxHistoryRuns,
        timeZone: this.timeZone,
      });
    } catch (error) {
      console.error(`Could not write Playwright report: ${error.message}`);
      return { status: "failed" };
    }
  }
}
