import { execFileSync } from "node:child_process";
import { expect, test, type Page } from "@playwright/test";
import { projectUrl } from "./util";

// TEMPORARY CI probe (lane-6 font-metrics investigation) — rides ONE CI run
// and is removed by a later commit. NOT a regression test: it always passes,
// changes no shared fixture state, and exists only to print, from the test
// process (Node console.log → the CI log), the font metrics the RUNNER
// actually renders. Two lane failures were traced to font-metric variance
// (CI's default sans is wider than the authoring machine's), but the runner's
// font was never read off the runner — "DejaVu Sans" is an inference.
//
// Output, one `FONT-PROBE ` line (JSON): canvas measureText of ONE fixed
// ASCII string for the app's applied UI font (the computed --font-ui stack at
// the body's computed font size and weight), each candidate family alone, and
// a nonsense family alone (an unknown name resolves to the browser's default
// font — the fallback baseline). Reported twice: at the body's size/weight
// (what the app renders) and at 100px/400 (precision reference). Width is the
// advance width; height is actualBoundingBoxAscent + actualBoundingBoxDescent.
// `match` lists the candidates whose width AND height equal the app's in both
// blocks — the family (or families; metric-compatible ones are not
// distinguishable this way) the runner renders the UI in.
// document.fonts.ready is awaited before measuring.
//
// Plus one `FONT-PROBE-FC ` line (JSON) per fontconfig command, best effort:
// a missing fc-match / fc-list is reported as skipped, never fatal.

const PROBE_TEXT = "The quick brown fox jumps over the lazy dog 0123456789";
const CANDIDATES = [
  "DejaVu Sans",
  "Liberation Sans",
  "Arial",
  "Helvetica",
  "FreeSans",
  "Noto Sans",
  "Ubuntu",
  "Roboto",
  "Segoe UI",
  "sans-serif",
  "system-ui",
];
// An unknown family: canvas falls back to the browser's default font.
const NONSENSE = "VH-Probe-No-Such-Font";
const REF_PX = 100;
const FC_COMMANDS: [string, ...string[]][] = [
  ["fc-match", "system-ui"],
  ["fc-match", "sans-serif"],
  ["fc-match", "Arial"],
  ["fc-list", ":", "family"],
];
// CSS generic family keywords: quoted, they would be read as literal family
// names and fall back to the default font instead of the generic.
const GENERICS = [
  "serif",
  "sans-serif",
  "monospace",
  "cursive",
  "fantasy",
  "system-ui",
  "ui-sans-serif",
  "ui-serif",
  "ui-monospace",
  "ui-rounded",
  "math",
  "emoji",
  "fangsong",
];

type Box = { w: number; h: number; font: string };
type Block = { app: Box } & Record<string, Box>;
interface Measured {
  fontUi: string;
  bodyFontSize: string;
  bodyWeight: string;
  ua: string;
  atBodySize: Block;
  at100: Block;
  error?: string;
}

// Everything inside the evaluate callback runs in the page: it can only use
// what is declared locally or passed in as the argument.
async function measureInPage(page: Page): Promise<Measured> {
  return page.evaluate(
    async ({ text, candidates, nonsense, refPx, generics }) => {
      const emptyBox = (): { w: number; h: number; font: string } => ({ w: 0, h: 0, font: "" });
      const failed = (error: string): Measured => ({
        error,
        fontUi: "",
        bodyFontSize: "",
        bodyWeight: "",
        ua: navigator.userAgent,
        atBodySize: { app: emptyBox() },
        at100: { app: emptyBox() },
      });
      try {
        await document.fonts.ready;
        const fontUi = getComputedStyle(document.documentElement).getPropertyValue("--font-ui").trim();
        const body = getComputedStyle(document.body);
        const bodyFontSize = body.fontSize; // computed → px
        const bodyWeight = body.fontWeight;
        const ctx = document.createElement("canvas").getContext("2d");
        if (!ctx) return { ...failed("no 2d canvas context"), fontUi, bodyFontSize, bodyWeight };
        const quote = (family: string) => (generics.includes(family) ? family : `"${family.replace(/"/g, "")}"`);
        const r3 = (n: number) => Math.round(n * 1000) / 1000;
        const measure = (font: string): Box => {
          ctx.font = font;
          const m = ctx.measureText(text);
          return {
            w: r3(m.width),
            h: r3((m.actualBoundingBoxAscent ?? 0) + (m.actualBoundingBoxDescent ?? 0)),
            // Read-back: an unparsable shorthand is ignored by the canvas, so
            // a stale default here is the only sign that a font never applied.
            font: ctx.font,
          };
        };
        const block = (size: string, weight: string): Block => {
          const out: Block = { app: measure(`${weight} ${size} ${fontUi}`) };
          for (const family of candidates) out[family] = measure(`${weight} ${size} ${quote(family)}`);
          out.fallback = measure(`${weight} ${size} "${nonsense}"`);
          return out;
        };
        return {
          fontUi,
          bodyFontSize,
          bodyWeight,
          ua: navigator.userAgent,
          atBodySize: block(bodyFontSize, bodyWeight),
          at100: block(`${refPx}px`, "400"),
        };
      } catch (err) {
        return failed(String(err));
      }
    },
    { text: PROBE_TEXT, candidates: CANDIDATES, nonsense: NONSENSE, refPx: REF_PX, generics: GENERICS },
  );
}

function fcLine(args: [string, ...string[]]): string {
  try {
    const out = execFileSync(args[0], args.slice(1), { encoding: "utf8", timeout: 10_000 });
    return "FONT-PROBE-FC " + JSON.stringify({ cmd: args.join(" "), out: out.trim() });
  } catch (err) {
    const code = (err as { code?: unknown } | undefined)?.code ?? "error";
    return "FONT-PROBE-FC " + JSON.stringify({ cmd: args.join(" "), skipped: `command not run (${String(code)})` });
  }
}

const sameBox = (a: Box | undefined, b: Box | undefined) => !!a && !!b && a.w === b.w && a.h === b.h;

// A page that died mid-measure still yields a report line (with `error`),
// so the probe never fails on the environment it is meant to describe.
const failedMeasure = (err: unknown): Measured => ({
  error: String(err),
  fontUi: "",
  bodyFontSize: "",
  bodyWeight: "",
  ua: "",
  atBodySize: { app: { w: 0, h: 0, font: "" } },
  at100: { app: { w: 0, h: 0, font: "" } },
});

test("font probe: prints the UI font metrics this runner renders", async ({ page }) => {
  // Read-only toward the shared fixture: the probe only reads computed
  // styles, so every non-GET request the app fires while this page is open
  // is aborted — nothing later specs in the serial suite depend on can change.
  await page.route("**/*", (route) => (route.request().method() === "GET" ? route.continue() : route.abort()));
  // Non-fatal too: a page that did not load is reported (`loadError`), never
  // thrown — the probe describes the runner, it does not gate it.
  const loadError = await page.goto(projectUrl("/")).then(
    () => undefined,
    (err: unknown) => String(err),
  );

  // The app applies --font-ui on <html> at boot (web/src/index.tsx →
  // applyFont()). Best effort only: a timeout falls through to whatever the
  // stylesheet cascade applies — the probe never fails on it.
  await page
    .waitForFunction(() => document.documentElement.style.getPropertyValue("--font-ui").trim().length > 0, null, {
      timeout: 5_000,
    })
    .catch(() => undefined);

  const m = await measureInPage(page).catch(failedMeasure);
  const match = CANDIDATES.filter(
    (family) => sameBox(m.atBodySize.app, m.atBodySize[family]) && sameBox(m.at100.app, m.at100[family]),
  );
  const line = "FONT-PROBE " + JSON.stringify({ v: 1, ...m, loadError, text: PROBE_TEXT, refPx: REF_PX, match });
  console.log(line);
  for (const args of FC_COMMANDS) console.log(fcLine(args));

  // The probe never gates CI: its only check is that a report line was produced.
  expect(line.startsWith("FONT-PROBE ")).toBe(true);
});
