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
      summaryOutputFile: "test-results/summary.html"
    }]
  ]
});
```

The reporter writes a PDF beside the HTML summary. By default, JSON files named
`report-*.json` in `test-results/` are combined. `TEST_ENV` sets the environment
label, `BASE_URL` is used to infer one when it is unset, and `APP_VERSION`
provides the application version.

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
# ez-summary
