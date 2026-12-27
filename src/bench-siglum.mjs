import http from "node:http";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join, dirname, extname, basename } from "node:path";
import { createRequire } from "node:module";
import esbuild from "esbuild";
import { chromium } from "playwright-core";
import {
  appendBodyEdit,
  buildInlinedTex,
  detectBrowser,
  ensureDir,
  fmtSec,
  getHostInfo,
  getTexEnv,
  hasFlag,
  makeScratchDir,
  parseTexLog,
  REPO_ROOT,
  resolveArg,
  resolveTargetTex,
  safeRemove,
  stageTexProject,
  RESULTS_DIR,
} from "./config.mjs";
import { generateSyntheticLatex } from "./generate-synthetic.mjs";

const SIGLUM_ROOT = join(REPO_ROOT, "node_modules", "@siglum", "engine");
const SIGLUM_PKG_JSON = join(SIGLUM_ROOT, "package.json");
const SIGLUM_WORKER = join(SIGLUM_ROOT, "src", "worker.js");
const SIGLUM_VERSION = JSON.parse(readFileSync(SIGLUM_PKG_JSON, "utf8")).version;

function patchBbmToDsfont(text) {
  return text
    .replace(/\\usepackage(\[[^\]]*\])?\{bbm\}/g, "\\usepackage{dsfont}")
    .replace(/\\usepackage(\[[^\]]*\])?\{bbm,\s*/g, "\\usepackage$1{")
    .replace(/,\s*bbm(\s*[},])/g, "$1")
    .replace(/\\mathbbm\{/g, "\\mathds{");
}

function preparePayload(texPath, scratchDir, { compatDsfont = false } = {}) {
  const stageDir = ensureDir(join(scratchDir, "stage"));
  const { mainPath, mainName, siblings } = stageTexProject(texPath, stageDir);

  if (compatDsfont) {
    for (const name of readdirSync(stageDir)) {
      if (!/\.(tex|sty)$/i.test(name)) continue;
      const p = join(stageDir, name);
      const text = readFileSync(p, "utf8");
      const next = patchBbmToDsfont(text);
      if (next !== text) writeFileSync(p, next);
    }
  }

  // Pre-generate paper.bbl if bibtex refs exist, so Siglum's 1-pass compile matches native warm runs.
  const texEnv = getTexEnv();
  const rawMain = readFileSync(mainPath, "utf8");
  const mainBase = basename(mainName, extname(mainName));
  if (/\\bibliography\{/.test(rawMain)) {
    spawnSync("pdflatex", ["-interaction=nonstopmode", mainName], { cwd: stageDir, env: texEnv, stdio: "ignore", timeout: 90_000 });
    spawnSync("bibtex", [mainBase], { cwd: stageDir, env: texEnv, stdio: "ignore", timeout: 60_000 });
  }
  const bblPath = join(stageDir, `${mainBase}.bbl`);
  const bblText = existsSync(bblPath) ? readFileSync(bblPath, "utf8") : "";

  const additionalFiles = {};
  for (const name of readdirSync(stageDir)) {
    if (name === mainName) continue;
    const ext = extname(name).toLowerCase();
    if ([".sty", ".cls", ".bib", ".bst", ".def", ".clo", ".bbl"].includes(ext)) {
      additionalFiles[name] = readFileSync(join(stageDir, name), "utf8");
    }
  }

  const inlined = buildInlinedTex(mainPath, { mainName });
  let inlinedSrc = inlined.source;
  if (compatDsfont && bblText) {
    inlinedSrc = inlinedSrc
      .replace(/\\bibliographystyle\{[^}]+\}\s*\\bibliography\{[^}]+\}/, () => bblText)
      .replace(/\\bibliography\{[^}]+\}/, () => bblText);
  }
  const inlinedEdited = appendBodyEditText(inlinedSrc, "siglum-inlined-edit");
  const multiEdited = appendBodyEditText(rawMain, "siglum-multi-edit");
  const multiEdited2 = appendBodyEditText(rawMain, "siglum-multi-edit-2");

  return {
    mainName,
    source: rawMain,
    sourceEdited: multiEdited,
    sourceEdited2: multiEdited2,
    additionalFiles,
    additionalFileCount: Object.keys(additionalFiles).length,
    inlinedSource: inlinedSrc,
    inlinedSourceEdited: inlinedEdited,
    inlinedCount: inlined.inlined.length,
    siblingsCount: siblings.length,
  };
}

function appendBodyEditText(src, marker) {
  const idx = src.lastIndexOf("\\end{document}");
  if (idx < 0) return src + `\n% ${marker}\n`;
  return `${src.slice(0, idx)}\n% bench-edit-${marker}\nBenchmark edit probe ${marker}.\n${src.slice(idx)}`;
}

async function bundleBrowserHarness(outDir) {
  const entry = join(outDir, "entry.js");
  writeFileSync(
    entry,
    `
import { SiglumCompiler, resolveRuntime } from "@siglum/engine";

function parseLog(logText = "") {
  const pageMatch = logText.match(/Output written on [^\\n(]+\\((\\d+)\\s+page/);
  const pages = pageMatch ? Number.parseInt(pageMatch[1], 10) : null;
  const errors = (logText.match(/^!/gm) || []).length;
  const firstError = (logText.match(/^!.*$/m) || [null])[0];
  return { pages, errors, firstError };
}

function countPdfPages(u8) {
  if (!u8) return null;
  const txt = new TextDecoder("latin1").decode(u8);
  const m = txt.match(/\\/Type\\s*\\/Page\\b/g);
  return m ? m.length : null;
}

function networkStats() {
  const entries = performance.getEntriesByType("resource") || [];
  let bytes = 0;
  let requests = 0;
  for (const e of entries) {
    if (e.name.startsWith(location.origin)) continue;
    requests++;
    bytes += e.transferSize || 0;
  }
  return { requests, transferBytes: bytes };
}

window.__runSiglumBench = async ({ engine, mode = "both", runs = 2, prefetchLw35 = false }) => {
  const res = { engine, steps: [], releaseId: null, error: null };
  const payload = await (await fetch("/__payload")).json();

  const runtime = await resolveRuntime();
  res.releaseId = runtime.releaseId;
  res.texLiveYear = runtime.texLiveYear;

  const compiler = new SiglumCompiler({
    ...runtime,
    workerUrl: "/worker.js",
    enableLazyFS: true,
    enableDocCache: true,
    verbose: false,
    onLog: () => {},
    onProgress: () => {},
  });

  const netBeforeInit = networkStats();
  const tInit = performance.now();
  await compiler.init();
  const initMs = Math.round(performance.now() - tInit);
  const netAfterInit = networkStats();
  res.initMs = initMs;
  res.initTransferBytes = netAfterInit.transferBytes - netBeforeInit.transferBytes;
  res.initRequests = netAfterInit.requests - netBeforeInit.requests;

  if (prefetchLw35) {
    const tPf = performance.now();
    const lw35 = ["times", "symbol", "zapfding", "helvetic", "courier"];
    for (const pkg of lw35) {
      await compiler.ctanFetcher.fetchPackage(pkg, { tlYear: runtime.texLiveYear }).catch(() => {});
    }
    res.prefetchLw35Ms = Math.round(performance.now() - tPf);
  }

  async function runCompile(label, source, opts, category) {
    const net0 = networkStats();
    const t0 = performance.now();
    try {
      const r = await compiler.compile(source, { engine, ...opts });
      const ms = Math.round(performance.now() - t0);
      const net1 = networkStats();
      const logInfo = parseLog(r.log || "");
      const pages = logInfo.pages ?? (r.pdf ? countPdfPages(r.pdf) : null);
      const step = {
        label,
        category,
        ok: Boolean(r.success && r.pdf),
        ms,
        pages,
        pdfBytes: r.pdf ? r.pdf.byteLength : null,
        errors: logInfo.errors,
        transferBytes: net1.transferBytes - net0.transferBytes,
        requests: net1.requests - net0.requests,
        note: r.success ? "" : (r.error || logInfo.firstError || "failed").slice(0, 180),
      };
      res.steps.push(step);
      return step;
    } catch (err) {
      const step = {
        label,
        category,
        ok: false,
        ms: Math.round(performance.now() - t0),
        note: String(err && err.message ? err.message : err).slice(0, 180),
      };
      res.steps.push(step);
      return step;
    }
  }

  // Phase A: multi-file mode (real project layout with additionalFiles => format cache disabled)
  if (mode === "both" || mode === "multifile") {
    const multiOpts = {
      mainFile: payload.mainName,
      additionalFiles: payload.additionalFiles,
      useCache: false,
    };
    const cold = await runCompile("multi-file COLD (downloads packages)", payload.source, multiOpts, "cold");
    if (cold.ok) {
      await runCompile("multi-file WARM identical (worker alive)", payload.source, multiOpts, "warm");
      const editSamples = [];
      for (let i = 0; i < runs; i++) {
        const src = i % 2 === 0 ? payload.sourceEdited : payload.sourceEdited2;
        const s = await runCompile(\`multi-file WARM body edit #\${i + 1}\`, src, multiOpts, "warm-edit");
        if (s.ok) editSamples.push(s.ms);
      }
      if (editSamples.length) {
        const sorted = [...editSamples].sort((a, b) => a - b);
        res.multiEditMedianMs = sorted[Math.floor(sorted.length / 2)];
      }
    }
  }

  // Phase B: single-file mode (inlined local .sty, no additionalFiles => tests format cache!)
  if ((mode === "both" || mode === "singlefile") && payload.inlinedCount >= 0) {
    const singleSource = payload.inlinedCount > 0 ? payload.inlinedSource : payload.source;
    const singleEdited = payload.inlinedCount > 0 ? payload.inlinedSourceEdited : payload.sourceEdited;
    // Skip duplicate cold if no .sty was inlined and additionalFiles was already empty
    if (payload.additionalFileCount > 0 || mode === "singlefile") {
      const sCold = await runCompile("single-file inlined COLD (no additionalFiles)", singleSource, {
        mainFile: payload.mainName,
        useCache: false,
      }, "single-cold");

      if (sCold.ok) {
        const tFmt = performance.now();
        let fmtRes = null;
        let fmtErr = null;
        try {
          fmtRes = await compiler.generateFormat(singleSource, { engine });
        } catch (err) {
          fmtErr = String(err && err.message ? err.message : err);
        }
        const fmtMs = Math.round(performance.now() - tFmt);
        res.steps.push({
          label: "single-file generateFormat() (preamble cache)",
          category: "format-cache",
          ok: Boolean(fmtRes),
          ms: fmtMs,
          note: fmtErr ? fmtErr.slice(0, 180) : fmtRes ? "format generated" : "returned null",
        });

        await runCompile("single-file WARM body edit (post-format)", singleEdited, {
          mainFile: payload.mainName,
          useCache: true,
        }, "single-warm-edit");
      }
    }
  }

  try { compiler.terminate(); } catch {}
  return res;
};
`
  );

  await esbuild.build({
    entryPoints: [entry],
    bundle: true,
    format: "esm",
    outfile: join(outDir, "bundle.js"),
    platform: "browser",
    target: "es2022",
    external: ["blake3-wasm/browser.js"],
    logLevel: "silent",
  });

  writeFileSync(
    join(outDir, "index.html"),
    `<!doctype html><html><head><meta charset="utf-8"><title>Siglum Benchmark</title></head><body><script type="module" src="/bundle.js"></script></body></html>`
  );
}

function startStaticServer(outDir, payload) {
  const payloadJson = JSON.stringify(payload);
  return new Promise((resolvePromise) => {
    const server = http.createServer((req, res) => {
      const urlPath = (req.url || "/").split("?")[0];
      if (urlPath === "/__payload") {
        res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
        res.end(payloadJson);
        return;
      }
      if (urlPath === "/worker.js") {
        res.writeHead(200, { "content-type": "text/javascript; charset=utf-8" });
        res.end(readFileSync(SIGLUM_WORKER));
        return;
      }
      if (urlPath === "/bundle.js") {
        res.writeHead(200, { "content-type": "text/javascript; charset=utf-8" });
        res.end(readFileSync(join(outDir, "bundle.js")));
        return;
      }
      if (urlPath === "/" || urlPath === "/index.html") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(readFileSync(join(outDir, "index.html")));
        return;
      }
      res.writeHead(404);
      res.end("not found");
    });
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolvePromise({ server, url: `http://127.0.0.1:${addr.port}/` });
    });
  });
}

export async function runSiglumBench({
  texPath,
  label = "target-doc",
  engines = ["pdflatex", "xelatex"],
  mode = "both",
  runs = 2,
  prefetchLw35 = false,
  compatDsfont = false,
  timeoutMs = 240_000,
} = {}) {
  const browserPath = detectBrowser();
  if (!browserPath) {
    throw new Error("No Chromium-based browser found (set CHROME_PATH or install Chrome/Edge/Brave).");
  }

  const scratch = makeScratchDir("siglum-");
  const outDir = ensureDir(join(scratch, "dist"));
  const payload = preparePayload(texPath, scratch, { compatDsfont });
  await bundleBrowserHarness(outDir);
  const { server, url } = await startStaticServer(outDir, payload);

  const browser = await chromium.launch({
    executablePath: browserPath,
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });

  const engineResults = [];
  const browserName = basename(browserPath);
  const browserVersion = browser.version();

  try {
    for (const engine of engines) {
      const context = await browser.newContext();
      const page = await context.newPage();
      const cdp = await context.newCDPSession(page);
      let cdpTransferBytes = 0;
      const localReqIds = new Set();
      await cdp.send("Network.enable");
      cdp.on("Network.requestWillBeSent", (ev) => {
        if (ev.request?.url?.startsWith("http://127.0.0.1")) localReqIds.add(ev.requestId);
      });
      cdp.on("Network.loadingFinished", (ev) => {
        if (!localReqIds.has(ev.requestId)) cdpTransferBytes += ev.encodedDataLength || 0;
      });
      const consoleErrors = [];
      page.on("pageerror", (err) => consoleErrors.push(err.message));
      page.on("console", (msg) => {
        if (msg.type() === "error") consoleErrors.push(msg.text());
      });

      await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 });
      await page.waitForFunction(() => typeof window.__runSiglumBench === "function", { timeout: 15_000 });

      let timeoutId;
      let result;
      try {
        result = await Promise.race([
          page.evaluate((args) => window.__runSiglumBench(args), { engine, mode, runs, prefetchLw35 }),
          new Promise((_, reject) => {
            timeoutId = setTimeout(() => reject(new Error(`Siglum ${engine} timed out after ${timeoutMs}ms`)), timeoutMs);
          }),
        ]);
      } finally {
        clearTimeout(timeoutId);
      }
      result.cdpTransferBytes = cdpTransferBytes;
      if (consoleErrors.length) result.consoleErrorCount = consoleErrors.length;
      engineResults.push(result);
      await context.close();
    }
  } finally {
    await browser.close();
    server.closeAllConnections?.();
    server.close();
    safeRemove(scratch);
  }

  return {
    label,
    siglumVersion: SIGLUM_VERSION,
    browser: `${browserName} ${browserVersion}`,
    host: getHostInfo(),
    prefetchLw35,
    compatDsfont,
    additionalFileCount: payload.additionalFileCount,
    inlinedStyCount: payload.inlinedCount,
    engines: engineResults,
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const useSynth = hasFlag("--synthetic");
  const prefetchLw35 = hasFlag("--prefetch-lw35");
  const compatDsfont = hasFlag("--compat-dsfont");
  const outOverride = resolveArg("--out");
  const target = useSynth ? null : resolveTargetTex();
  const enginesArg = resolveArg("--engines");
  const engines = enginesArg ? enginesArg.split(",").map((s) => s.trim()).filter(Boolean) : ["pdflatex", "xelatex"];
  const mode = resolveArg("--mode") || "both";
  const runs = Number.parseInt(resolveArg("--runs") || "2", 10) || 2;

  let texPath = target;
  let label = compatDsfont ? "target-doc-compat" : "target-doc";
  let tempSynthDir = null;

  if (!texPath) {
    tempSynthDir = makeScratchDir("synth-siglum-");
    texPath = generateSyntheticLatex(tempSynthDir);
    label = "synthetic-36p";
    console.log("Running Siglum WASM benchmark on synthetic-36p LaTeX document.");
  } else {
    console.log(`Running Siglum WASM benchmark on ${label} (engines=${engines.join(",")}, mode=${mode}, prefetchLw35=${prefetchLw35}, compatDsfont=${compatDsfont})...`);
  }

  try {
    const out = await runSiglumBench({ texPath, label, engines, mode, runs, prefetchLw35, compatDsfont });
    console.log(`\n=== Siglum WASM Benchmark (${out.label}, @siglum/engine ${out.siglumVersion}, ${out.browser}) ===`);
    for (const eng of out.engines) {
      const cdpMb = ((eng.cdpTransferBytes || 0) / 1024 / 1024).toFixed(1);
      console.log(`\nEngine: ${eng.engine} (runtime ${eng.releaseId || "?"}, init ${fmtSec(eng.initMs)}, ${cdpMb} MB total CDP transfer)`);
      console.log("| Step | Time | Net | Status | Note |");
      console.log("|---|---:|---:|---|---|");
      for (const s of eng.steps) {
        const net = s.transferBytes ? `${(s.transferBytes / 1024 / 1024).toFixed(1)} MB` : "0 MB";
        const status = s.ok ? `ok${s.pages ? ` (${s.pages}p)` : ""}` : "fail";
        console.log(`| ${s.label} | ${fmtSec(s.ms)} | ${net} | ${status} | ${s.note || ""} |`);
      }
    }
    ensureDir(RESULTS_DIR);
    const outName = outOverride || (label === "synthetic-36p" ? "siglum-synthetic.json" : compatDsfont ? "siglum-compat.json" : "siglum.json");
    writeFileSync(join(RESULTS_DIR, outName), JSON.stringify(out, null, 2) + "\n");
    console.log(`\nSaved sanitized results to results/${outName}`);
  } finally {
    if (tempSynthDir) safeRemove(tempSynthDir);
  }
}
