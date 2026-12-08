import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, devices } from "@playwright/test";

const webRoot = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(webRoot, "..");

// The consolidated demo project dir, shared by the Go fixtureserver (which
// creates it on disk) and the TS test harness (which builds ?dir= URLs from
// util.demoDir). MUST be the SAME path fixture-web.sh passes to the
// fixtureserver, else the attach upload (writes under <dir>/.vh-solara/...) and
// the ?dir= the tests load won't match. Set before tests load util.ts.
process.env.VH_DEMO_DIR = process.env.VH_DEMO_DIR || path.join(repoRoot, "tmp", "fixture-demo");

// Artifacts stay under repo-scoped tmp/ (mirrors trueai-dev's discipline).
const artifactRoot = process.env.PLAYWRIGHT_ARTIFACTS_DIR
  ? path.resolve(process.env.PLAYWRIGHT_ARTIFACTS_DIR)
  : path.join(repoRoot, "tmp/agent-runs/playwright");

const baseURL = process.env.PLAYWRIGHT_BASE_URL ?? "http://127.0.0.1:8099";

// Fixture-backed by default. Set PLAYWRIGHT_USE_EXISTING_WEB_SERVER=1 and
// PLAYWRIGHT_BASE_URL=<live daemon> to run the same specs against a real
// `--web=vh` daemon.
const useExistingWebServer = process.env.PLAYWRIGHT_USE_EXISTING_WEB_SERVER === "1";

export default defineConfig({
  globalSetup: path.resolve(webRoot, "global-setup.ts"),
  testDir: path.join(webRoot, "tests/e2e"),
  // Two specs are EXCLUDED from ordinary discovery and run ONLY via their
  // dedicated dispatch-only configs:
  //   - queue-delivery-custody.spec.ts needs the DAEMON-DISPATCH fixture
  //     posture (custody drain owns dispatch) — a different server than this
  //     config's webServer boots (playwright.queue-delivery.config.ts).
  //   - multiproject-soak.spec.ts is the FULL-SCALE sustained-demand soak
  //     (~49s body; test-speed plan slice 3). Its structural obligations
  //     stay per-PR in multiproject-latency.spec.ts (scaled form) plus the
  //     Go latency guard (tests/e2e/multiproject_latency_guard_test.go);
  //     the soak itself runs via playwright.multiproject-soak.config.ts
  //     (nightly/workflow_dispatch, NOT PR-blocking).
  testIgnore: /(queue-delivery-custody|multiproject-soak)\.spec\.ts$/,
  fullyParallel: false,
  // One shared fixture backend with mutable session state -> run serially so
  // state-mutating specs don't perturb each other.
  workers: 1,
  retries: process.env.CI ? 2 : 0,
  reporter: [
    ["list"],
    ["html", { open: "never", outputFolder: path.join(artifactRoot, "report") }],
  ],
  outputDir: path.join(artifactRoot, "output"),
  use: {
    baseURL,
    trace: "on-first-retry",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    // The FIRST firefox project: the codeview regression ONLY. (Firefox does
    // not run the suite wholesale — this project and each narrow one below add
    // one flow that needs a second engine.) The parent<->iframe ready
    // handshake can lose the open command on firefox (the child's vh-code:ready
    // is processed before the iframe `load` event, so the parent flushed through
    // a still-null frame reference) but not on chromium, which ordered them the
    // other way and masked the bug. Scoped via testMatch so the serial,
    // fixture-state-shared suite is NOT re-run wholesale on a second engine
    // (flakiness/noise).
    { name: "firefox", use: { ...devices["Desktop Firefox"] }, testMatch: /codeview\.spec\.ts/ },
    // A SECOND firefox project, deliberately separate from the one above so
    // the codeview scoping stays untouched: exposes exactly ONE zoom-
    // placement outcome to Firefox — the terminal wheel-parity proof
    // (rewriteWheelEvent's non-legacy deltaY path; Firefox never exposes the
    // Chromium wheelDelta* trio, which is precisely what this run exercises
    // live). CSS zoom needs Firefox >= 126; the lane bundles Firefox 150.
    // Per-project grep keeps the other 24 placement tests chromium-only.
    {
      name: "firefox-zoom",
      use: { ...devices["Desktop Firefox"] },
      testMatch: /zoom-placement\.spec\.ts/,
      grep: /identical pixel wheel events/,
    },
    // Animation pause/resume contract (the .pane-hidden working-dots freeze
    // class of bug) on the operator's actual engine too — Firefox is where
    // the UI runs hot, and the spec is setContent-only (no fixture state).
    // Scoped via testMatch like firefox-zoom so the serial suite is not
    // re-run wholesale on a second engine.
    {
      name: "firefox-animation",
      use: { ...devices["Desktop Firefox"] },
      testMatch: /animation-resume\.spec\.ts/,
    },
    // E-ink scroll-follow lane on Firefox — closes the slice-5 F4 DEFER
    // ("Firefox pass for the new scroll-follow e-ink tests before
    // cross-browser claims"): the tests are titles-prefixed "e-ink ON:" in
    // scroll-follow.spec.ts (the settle block (19)–(25) from 914b18c plus
    // the UX-Slice-1 paging/reading-intent block (27)–(30)). Scoped by
    // testMatch + grep so the serial, fixture-state-shared suite is NOT
    // re-run wholesale on a second engine; the OFF-absence probe (26) stays
    // chromium-only (profile-off is engine-agnostic by construction).
    {
      name: "firefox-eink-scroll",
      use: { ...devices["Desktop Firefox"] },
      testMatch: /scroll-follow\.spec\.ts/,
      grep: /e-ink ON:/,
    },
    // Thinking block boundary on Firefox — the operator's actual engine, where
    // the block outline (an ::after cap anchored on its header) and the
    // bounded body's real-wheel reachability are asserted through Gecko's own
    // layout and scroll model (fractional scrollTop, its own smooth scroll).
    // Scoped via testMatch like the projects above so the serial,
    // fixture-state-shared suite is NOT re-run wholesale on a second engine.
    {
      name: "firefox-thinking-boundary",
      use: { ...devices["Desktop Firefox"] },
      testMatch: /thinking-boundary\.spec\.ts$/,
    },
  ],
  webServer: useExistingWebServer
    ? undefined
    : {
        // Builds the SPA, then serves it through the real aggregator + web
        // server backed by the fake OpenCode fixtures.
        command: "bash scripts/fixture-web.sh",
        cwd: webRoot,
        url: baseURL,
        reuseExistingServer: !process.env.CI,
        timeout: 120_000,
        stdout: "pipe",
        stderr: "pipe",
      },
});
