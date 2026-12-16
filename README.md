# ez-summary

Generate HTML and PDF execution summaries from Playwright JSON results. The
package includes a Playwright reporter that writes those results automatically
and rebuilds the summary after each run.

## Install

Install from a local checkout:

```sh
npm install ../ez-summary
```

Or install from its Git repository after publishing/pushing it:

```sh
npm install git+https://your-git-host/your-org/ez-summary.git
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
    ["ez-summary/reporter", {
      outputFile: "test-results/report-local.json",
      summaryOutputFile: "test-results/summary.html",
      appNames: {
        "customer-portal": "Customer Portal",
        "admin-console": "Admin Console"
      }
    }]
  ]
});
```

The reporter writes a PDF beside the HTML summary. JSON files named
`report-*.json` in `test-results/` are combined. Tests under
`tests/<app-name>/...` are grouped by their first folder after `tests`; names
are title-cased by default. Use the optional `appNames` map to set friendly
display names keyed by that folder name. Setup and teardown tests are excluded.
Set `historyDirectory` in the reporter options to change where archived runs
are saved; the default is `test-results/history/`.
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
   project makes that scenario fail overall.
4. It saves a uniquely named copy of the JSON run in
   `test-results/history/`, then compares each app's results with its previous
   run in the same environment.
5. It generates `test-results/summary.html` and a matching
   `test-results/summary.pdf`. The run history and changed scenario outcomes
   appear in both the HTML summary and the PDF.

Set `TEST_ENV` (or let the reporter infer the environment from `BASE_URL`) to
label each run. Run tests for different environments and their JSON files will
be included in the comparison summary.
The history archive is local to the project; keep `test-results/history/` if
you want to retain it between runs or CI jobs.

## Use the API or CLI

```js
import { buildReport, buildLatestReport } from "ez-summary";

await buildReport(
  ["test-results/report-review.json"],
  "test-results/summary.html"
);
await buildLatestReport();
```

The CLI combines discovered `test-results/report-*.json` files, or explicit
input files:

```sh
npx ez-summary
npx ez-summary test-results/report-review.json --output reports/review.html
```

The output PDF is written beside the HTML file. The API also exports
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
