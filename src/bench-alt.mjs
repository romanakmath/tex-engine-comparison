import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import {
  ensureDir,
  fmtSec,
  getHostInfo,
  getTexEnv,
  makeScratchDir,
  parseTexLog,
  resolveRuns,
  safeRemove,
  stats,
  RESULTS_DIR,
} from "./config.mjs";
import {
  generateSyntheticContext,
  generateSyntheticLatex,
  generateSyntheticTypst,
} from "./generate-synthetic.mjs";

const env = getTexEnv();

function runCmd(cmd, args, cwd, { extraEnv = {}, timeoutMs = 180_000 } = {}) {
  const t0 = performance.now();
  const res = spawnSync(cmd, args, {
    cwd,
    env: { ...env, ...extraEnv },
    encoding: "utf8",
    timeout: timeoutMs,
    maxBuffer: 20 * 1024 * 1024,
  });
  return {
    ms: performance.now() - t0,
    status: res.status,
    stdout: res.stdout || "",
    stderr: res.stderr || "",
  };
}

function cmdExists(cmd) {
  return spawnSync("which", [cmd], { env, encoding: "utf8" }).status === 0;
}

function fileSize(p) {
  try {
    return statSync(p).size;
  } catch {
    return null;
  }
}

function countPdfPages(pdfPath) {
  try {
    const info = spawnSync("pdfinfo", [pdfPath], { env, encoding: "utf8", timeout: 10_000 });
    if (info.status === 0) {
      const pm = (info.stdout || "").match(/^Pages:\s+(\d+)/m);
      if (pm) return Number.parseInt(pm[1], 10);
    }
    const buf = readFileSync(pdfPath).toString("latin1");
    const m = buf.match(/\/Type\s*\/Page\b/g);
    return m ? m.length : null;
  } catch {
    return null;
  }
}

function measureWarm(label, runs, fn) {
  const samples = [];
  let last = null;
  for (let i = 0; i < runs; i++) {
    last = fn(i);
    samples.push(last.ms);
  }
  return { label, ...stats(samples), ...last.meta };
}

function getVersions() {
  const grab = (cmd, args) => {
    if (!cmdExists(cmd)) return null;
    const r = runCmd(cmd, args, process.cwd(), { timeoutMs: 10_000 });
    return (r.stdout || r.stderr).split("\n").find((l) => l.trim())?.trim() || null;
  };
  let contextVer = null;
  if (cmdExists("context")) {
    const tmp = makeScratchDir("ctx-ver-");
    const cacheDir = ensureDir(join(tmp, "cache"));
    runCmd("mtxrun", ["--generate"], tmp, { extraEnv: { TEXMFCACHE: cacheDir }, timeoutMs: 60_000 });
    const r = runCmd("context", ["--version"], tmp, { extraEnv: { TEXMFCACHE: cacheDir }, timeoutMs: 15_000 });
    const match = (r.stdout || "").match(/current version:\s*([^\n]+)/g);
    contextVer = match ? `ConTeXt MkXL (${match[match.length - 1].trim()})` : "ConTeXt";
    safeRemove(tmp);
  }
  return {
    pdflatex: grab("pdflatex", ["--version"]),
    xelatex: grab("xelatex", ["--version"]),
    lualatex: grab("lualatex", ["--version"]),
    tectonic: grab("tectonic", ["--version"]),
    context: contextVer,
    typst: grab("typst", ["--version"]),
  };
}

export function runAltBench({ runs = 3 } = {}) {
  const results = [];
  const scratch = makeScratchDir("alt-");

  try {
    const latexDir = ensureDir(join(scratch, "latex"));
    const texFile = generateSyntheticLatex(latexDir);

    // 1. pdfLaTeX
    if (cmdExists("pdflatex")) {
      const dir = ensureDir(join(scratch, "pdflatex"));
      writeFileSync(join(dir, "synthetic.tex"), readFileSync(texFile));
      const cold = runCmd("pdflatex", ["-interaction=nonstopmode", "synthetic.tex"], dir);
      runCmd("pdflatex", ["-interaction=nonstopmode", "synthetic.tex"], dir);
      const log = parseTexLog(existsSync(join(dir, "synthetic.log")) ? readFileSync(join(dir, "synthetic.log"), "utf8") : "");
      results.push({
        label: "pdflatex (1st pass, cold)",
        format: "LaTeX",
        engine: "pdfTeX",
        ok: cold.status === 0,
        medianMs: Math.round(cold.ms),
        pages: log.pages,
        pdfBytes: fileSize(join(dir, "synthetic.pdf")),
      });
      results.push(
        measureWarm("pdflatex (1 pass, warm .aux)", runs, () => {
          const r = runCmd("pdflatex", ["-interaction=nonstopmode", "synthetic.tex"], dir);
          const l = parseTexLog(readFileSync(join(dir, "synthetic.log"), "utf8"));
          return { ms: r.ms, meta: { format: "LaTeX", engine: "pdfTeX", ok: r.status === 0, pages: l.pages, pdfBytes: fileSize(join(dir, "synthetic.pdf")) } };
        })
      );
    }

    // 2. XeLaTeX
    if (cmdExists("xelatex")) {
      const dir = ensureDir(join(scratch, "xelatex"));
      writeFileSync(join(dir, "synthetic.tex"), readFileSync(texFile));
      runCmd("xelatex", ["-interaction=nonstopmode", "synthetic.tex"], dir);
      runCmd("xelatex", ["-interaction=nonstopmode", "synthetic.tex"], dir);
      results.push(
        measureWarm("xelatex (1 pass, warm .aux)", runs, () => {
          const r = runCmd("xelatex", ["-interaction=nonstopmode", "synthetic.tex"], dir);
          const l = parseTexLog(readFileSync(join(dir, "synthetic.log"), "utf8"));
          return { ms: r.ms, meta: { format: "LaTeX", engine: "XeTeX", ok: r.status === 0, pages: l.pages, pdfBytes: fileSize(join(dir, "synthetic.pdf")) } };
        })
      );
    }

    // 3. LuaLaTeX
    if (cmdExists("lualatex")) {
      const dir = ensureDir(join(scratch, "lualatex"));
      writeFileSync(join(dir, "synthetic.tex"), readFileSync(texFile));
      runCmd("lualatex", ["-interaction=nonstopmode", "synthetic.tex"], dir);
      runCmd("lualatex", ["-interaction=nonstopmode", "synthetic.tex"], dir);
      results.push(
        measureWarm("lualatex (1 pass, warm .aux)", runs, () => {
          const r = runCmd("lualatex", ["-interaction=nonstopmode", "synthetic.tex"], dir);
          const l = parseTexLog(readFileSync(join(dir, "synthetic.log"), "utf8"));
          return { ms: r.ms, meta: { format: "LaTeX", engine: "LuaHBTeX", ok: r.status === 0, pages: l.pages, pdfBytes: fileSize(join(dir, "synthetic.pdf")) } };
        })
      );
    }

    // 4. Tectonic
    if (cmdExists("tectonic")) {
      const dir = ensureDir(join(scratch, "tectonic"));
      writeFileSync(join(dir, "synthetic.tex"), readFileSync(texFile));
      const prime = runCmd("tectonic", ["--chatter", "minimal", "--keep-intermediates", "synthetic.tex"], dir, { timeoutMs: 240_000 });
      if (prime.status === 0) {
        results.push(
          measureWarm("tectonic --reruns 0 (1 pass)", runs, () => {
            const r = runCmd("tectonic", ["--only-cached", "--chatter", "minimal", "--keep-intermediates", "--reruns", "0", "synthetic.tex"], dir);
            return { ms: r.ms, meta: { format: "LaTeX", engine: "Tectonic (XeTeX)", ok: r.status === 0, pages: countPdfPages(join(dir, "synthetic.pdf")), pdfBytes: fileSize(join(dir, "synthetic.pdf")) } };
          })
        );
        results.push(
          measureWarm("tectonic (auto-multipass, warm)", runs, () => {
            const r = runCmd("tectonic", ["--only-cached", "--chatter", "minimal", "--keep-intermediates", "synthetic.tex"], dir);
            return { ms: r.ms, meta: { format: "LaTeX", engine: "Tectonic (XeTeX)", ok: r.status === 0, pages: countPdfPages(join(dir, "synthetic.pdf")), pdfBytes: fileSize(join(dir, "synthetic.pdf")) } };
          })
        );
      } else {
        results.push({
          label: "tectonic",
          format: "LaTeX",
          engine: "Tectonic (XeTeX)",
          ok: false,
          note: (prime.stderr || prime.stdout).slice(0, 180),
        });
      }
    }

    // 5. ConTeXt MkXL (LuaMetaTeX)
    if (cmdExists("context")) {
      const dir = ensureDir(join(scratch, "context"));
      generateSyntheticContext(dir);
      const cacheDir = ensureDir(join(scratch, "ctx-cache"));
      // Prime file db & format once (like TeX Live normally ships prebuilt)
      const genRes = runCmd("mtxrun", ["--generate"], dir, { extraEnv: { TEXMFCACHE: cacheDir }, timeoutMs: 120_000 });
      const ctxEnv = { TEXMFCACHE: cacheDir };
      const cold = runCmd("context", ["--batchmode", "--nonstopmode", "synthetic.tex"], dir, { extraEnv: ctxEnv, timeoutMs: 240_000 });
      const coldPdf = join(dir, "synthetic.pdf");
      const coldOk = cold.status === 0 && existsSync(coldPdf);
      const coldPages = coldOk ? countPdfPages(coldPdf) : null;

      results.push({
        label: "context MkXL (cold, incl. format build)",
        format: "ConTeXt",
        engine: "LuaMetaTeX",
        ok: coldOk,
        medianMs: Math.round(cold.ms),
        pages: coldPages,
        pdfBytes: fileSize(coldPdf),
        note: coldOk ? `mtxrun --generate took ${fmtSec(genRes.ms)}` : (cold.stdout + cold.stderr).slice(-200).replace(/\s+/g, " "),
      });

      if (coldOk) {
        results.push(
          measureWarm("context MkXL --once (1 pass, warm)", runs, () => {
            const r = runCmd("context", ["--batchmode", "--nonstopmode", "--once", "synthetic.tex"], dir, { extraEnv: ctxEnv });
            return { ms: r.ms, meta: { format: "ConTeXt", engine: "LuaMetaTeX", ok: r.status === 0, pages: countPdfPages(coldPdf), pdfBytes: fileSize(coldPdf) } };
          })
        );
        results.push(
          measureWarm("context MkXL (auto-multipass, warm)", runs, () => {
            const r = runCmd("context", ["--batchmode", "--nonstopmode", "synthetic.tex"], dir, { extraEnv: ctxEnv });
            return { ms: r.ms, meta: { format: "ConTeXt", engine: "LuaMetaTeX", ok: r.status === 0, pages: countPdfPages(coldPdf), pdfBytes: fileSize(coldPdf) } };
          })
        );
      }
    }

    // 6. Typst
    if (cmdExists("typst")) {
      const dir = ensureDir(join(scratch, "typst"));
      generateSyntheticTypst(dir);
      const cold = runCmd("typst", ["compile", "synthetic.typ", "synthetic.pdf"], dir);
      const pdfPath = join(dir, "synthetic.pdf");
      const ok = cold.status === 0 && existsSync(pdfPath);
      results.push({
        label: "typst compile (cold)",
        format: "Typst",
        engine: "Typst (Rust)",
        ok,
        medianMs: Math.round(cold.ms),
        pages: ok ? countPdfPages(pdfPath) : null,
        pdfBytes: fileSize(pdfPath),
        note: ok ? "" : cold.stderr.slice(0, 180).replace(/\s+/g, " "),
      });
      if (ok) {
        results.push(
          measureWarm("typst compile (warm, full rebuild)", runs, () => {
            const r = runCmd("typst", ["compile", "synthetic.typ", "synthetic.pdf"], dir);
            return { ms: r.ms, meta: { format: "Typst", engine: "Typst (Rust)", ok: r.status === 0, pages: countPdfPages(pdfPath), pdfBytes: fileSize(pdfPath) } };
          })
        );
      }
    }
  } finally {
    safeRemove(scratch);
  }

  return { label: "synthetic-38p", host: getHostInfo(), versions: getVersions(), results };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const runs = resolveRuns(3);
  const out = runAltBench({ runs });
  console.log(`\n=== Matched Synthetic ~38-Page Benchmark (LaTeX vs ConTeXt vs Typst) ===`);
  console.log("| System / Mode | Format | Engine | Median | Min–Max | Pages | PDF | Status |");
  console.log("|---|---|---|---:|---:|---:|---:|---|");
  for (const r of out.results) {
    const range = r.runs > 1 ? `${fmtSec(r.minMs)}–${fmtSec(r.maxMs)}` : "1 run";
    const pdf = r.pdfBytes ? `${Math.round(r.pdfBytes / 1024)} KB` : "—";
    console.log(`| ${r.label} | ${r.format} | ${r.engine} | ${fmtSec(r.medianMs)} | ${range} | ${r.pages ?? "—"} | ${pdf} | ${r.ok ? "ok" : "fail"} |`);
    if (!r.ok && r.note) console.log(`  note: ${r.note}`);
  }
  ensureDir(RESULTS_DIR);
  writeFileSync(join(RESULTS_DIR, "alt.json"), JSON.stringify(out, null, 2) + "\n");
  console.log(`\nSaved results to results/alt.json`);
}
