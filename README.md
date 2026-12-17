# ez-summary

Generate HTML and PDF execution summaries from Playwright JSON results. The
package includes a Playwright reporter that writes those results automatically
and rebuilds the summary after each run.

## Install

Install from a local checkout:

```sh
npm install ../ez-summary
```

The consuming project needs `@playwright/test`. Install Chromium once for PDF
export:

```sh
npx playwright install chromium
```

## Use as a Playwright reporter

Add the package reporter to `playwright.config.ts` (or `.js`):

```js
export default defineConfig({
  reporter: [
    ["html"],
    [
      "ez-summary/reporter",
      {
        outputFile: "test-results/report-local.json",
        summaryOutputFile: "test-results/summary.html",
        multiApp: true,
        maxHistoryRuns: 3,
        timeZone: "Asia/Manila",
        appNames: {
          "customer-portal": "Customer Portal",
          "admin-console": "Admin Console",
        },
      },
    ],
  ],
});
```

The reporter writes a PDF beside the HTML summary. JSON files named
`report-*.json` in `test-results/` are combined. Tests are grouped into apps
using the first folder under `tests/`. For example:

```text
tests/
  customer-portal/
    auth/
    profile/
  admin-console/
    users/
```

This creates `Customer Portal` and `Admin Console` app groups, each with its
own modules and scenario results. Folder names are title-cased by default.
Optionally set `appNames` to map folder names to display names, as shown above.
Tests directly under `tests/` are grouped as `Other`. Setup and teardown tests
are excluded.

Each run is archived as a JSON file in `ez-summary-history/` at the consuming
project root. This is intentionally outside Playwright's usual `test-results/`
output directory, which Playwright cleans before a run. Set
`multiApp: false` to group all tests under one app named from the consuming
project's nearest ancestor `package.json` `name` (falling back to the project
root folder name). This works when Playwright's `rootDir` points at `tests/`.
With multi-app support disabled, all folders under `tests/` are retained in the
module path (for example, `tests/workroom/branches/...` becomes
`Workroom / Branches`). The `appNames` map only applies when multi-app support
is enabled.

Set `historyDirectory` in the reporter options to change the archive location;
keep it outside the configured Playwright `outputDir`.
`maxHistoryRuns` controls how many recent runs per environment appear in the
HTML/PDF history and defaults to `3`. A multi-app run counts as one run, with
each app shown under it. It does not delete older JSON files: all runs remain
archived and are available for future comparisons.

Set `timeZone` to an IANA time-zone name to control timestamps in the generated
HTML and PDF reports. For example, use `"Asia/Manila"`,
`"America/Los_Angeles"`, or `"UTC"`. It defaults to `"UTC"`; invalid time-zone
names are rejected when the reporter is configured.

For a project where the first-level `tests/` folders are modules rather than
apps, disable multi-app grouping:

```js
[
  "ez-summary/reporter",
  {
    multiApp: false,
    maxHistoryRuns: 5,
  },
];
```

Set `maxHistoryRuns: 0` to omit history from the generated report while keeping
all archived JSON files.

`TEST_ENV` sets the environment label, `BASE_URL` is used to infer one when it
is unset, and `APP_VERSION` provides the application version.

## How it works

1. Run `npx playwright test` with `ez-summary/reporter` configured in your
   Playwright config.
2. When the test run finishes, the reporter collects the results and writes a
   JSON file such as `test-results/report-local.json`. This file is created by
   the ez-summary reporter; it is not Playwright's built-in JSON report.
3. The report groups scenarios by app folder and module. Results for the same
   scenario across browser projects are combined; a failure in any browser
   project makes that scenario fail overall. **Scenario Results** shows each
   browser project's outcome as a badge, with failed browsers highlighted in
   red; the failed-case table also identifies which browser(s) failed.
4. It saves a uniquely named copy of the JSON run in `ez-summary-history/`,
   then compares each app's results with its previous run in the same
   environment.
5. It generates `test-results/summary.html` and a matching
   `test-results/summary.pdf`. Open either file and scroll to **Test Run
   History** to see archived runs grouped by test run, with apps from the same
   multi-app run shown together. Runs are ordered newest first, and timestamps
   are displayed in a readable format using the configured time zone. Each
   app's passed/failed/skipped counts and the number of changed scenarios are
   included.
   **Scenario changes (current run vs previous run)** compares only the latest
   run with its immediately preceding run for each environment/app. It lists
   changed, added, or removed scenarios, including status and flaky-state
   changes. The PDF contains the same history sections as the HTML.

In the HTML report, click an app name under **Scenario Results** to collapse or
expand that app's scenarios. **Failed Test Cases** is a separate table of
scenarios that failed in at least one environment; it shows environment
statuses and failure remarks, without a priority column.

Set `TEST_ENV` (or let the reporter infer the environment from `BASE_URL`) to
label each run. Run tests for different environments and their JSON files will
be included in the comparison summary. Each app/environment is compared with
its immediately preceding archived run.

By default, the history table includes the latest three runs per environment.
Apps from the same multi-app run share one row. Change `maxHistoryRuns` to show
a different number; this limits the report, not the archive. There is no
pagination. The detailed scenario table shows the current results, while
history lists scenario-level details only when an outcome changes. With many
apps or frequent changes, the HTML and PDF can still be long.

All JSON run files are retained in `ez-summary-history/` (ignored by Git), even
when they are outside the displayed history window. Persist that directory as
a CI artifact or cache if you need history across CI jobs; otherwise, each
fresh CI workspace starts without earlier runs. Archives previously stored
inside Playwright's cleaned `outputDir` may already have been deleted and
cannot be recovered by ez-summary.

## Use the API or CLI

```js
import { buildReport, buildLatestReport } from "ez-summary";

await buildReport(
  ["test-results/report-review.json"],
  "test-results/summary.html",
  { timeZone: "Asia/Manila" },
);
await buildLatestReport({ timeZone: "Asia/Manila" });
```

The CLI combines discovered `test-results/report-*.json` files, or explicit
input files:

```sh
npx ez-summary
npx ez-summary --time-zone Asia/Manila
npx ez-summary test-results/report-review.json \
  --output reports/review.html \
  --time-zone Asia/Manila
```

`--time-zone` accepts an IANA time-zone name and defaults to `UTC`. The output
PDF is written beside the HTML file. The API also exports
`aggregateReports`, `renderReport`, `exportReportPdf`, `runCli`, and
`PlaywrightJsonReporter`.

Run this package's tests with `npm test`.

## Releasing a new version

Every npm release needs a new version; npm does not replace an already
published version. Use semantic versioning:

- `patch` for fixes and documentation-only updates, such as `1.0.2` → `1.0.3`
- `minor` for backwards-compatible features, such as `1.0.2` → `1.1.0`
- `major` for breaking changes, such as `1.0.2` → `2.0.0`

From the package repository:

1. Finish and review your changes, then run the tests and inspect the package:

   ```sh
   npm test
   npm pack --dry-run
   git status
   ```

2. Commit the intended changes. `npm version` requires a clean working tree:

   ```sh
   git add README.md package.json package-lock.json scripts bin
   git commit -m "Describe your changes"
   ```

3. Bump the appropriate version. This updates `package.json` and
   `package-lock.json`, then creates a release commit and Git tag:

   ```sh
   npm version patch
   ```

   Replace `patch` with `minor` or `major` when appropriate.

4. Push the release commit and tag to GitHub:

   ```sh
   git push origin main --follow-tags
   ```

5. Publish the new version to npm:

   ```sh
   npm publish --access public
   ```

   Complete npm's browser/passkey prompt if requested. Do not share
   authentication codes or tokens.

6. Confirm the new version is available:

   ```sh
   npm view ez-summary@latest version
   ```

   npm may take a few minutes to finish processing a newly published version.

## License

MIT

# ez-summary
