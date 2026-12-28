// PhiTeX (incremental TeX engine, https://phitex.org) — measured like the native engines in
// bench-native.mjs: same paper, same body edits, same medians, same results shape.
// Needs the `phitex` binary: --phitex PATH or PHITEX_BIN. Everything PhiTeX writes (cache, sessions,
// settings) goes to the scratch dir under work/, so ~/.cache/phitex is never touched.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import {
  appendBodyEdit,
  ensureDir,
  fmtSec,
  getHostInfo,
  getTexEnv,
  makeScratchDir,
  resolveArg,
  resolveRuns,
  resolveTargetTex,
  safeRemove,
  stageTexProject,
  stats,
  RESULTS_DIR,
} from "./config.mjs";

export function findPhitex() {
  const fromArg = resolveArg("--phitex");
  if (fromArg) return fromArg;
  if (process.env.PHITEX_BIN) return process.env.PHITEX_BIN;
  const res = spawnSync("which", ["phitex"], { env: getTexEnv(), encoding: "utf8" });
  return res.status === 0 ? res.stdout.trim() : null;
}

function runCmd(cmd, args, cwd, { env, timeoutMs = 300_000 } = {}) {
  const t0 = performance.now();
  const res = spawnSync(cmd, args, { cwd, env, encoding: "utf8", timeout: timeoutMs, maxBuffer: 20 * 1024 * 1024 });
  return { ms: performance.now() - t0, status: res.status, signal: res.signal, stdout: res.stdout || "", stderr: res.stderr || "" };
}

function firstLine(cmd, args, env) {
  const r = runCmd(cmd, args, process.cwd(), { env, timeoutMs: 10_000 });
  return (r.stdout || r.stderr).split("\n").find((l) => l.trim())?.trim() || null;
}

// Sum of RSS (MB) of a process and all its descendants: PhiTeX's `build` is a thin parent and the
// engine that does the work (and holds the memory) is a child, which `time -l` does not see.
function psTreeRssMb(rootPid) {
  const res = spawnSync("ps", ["-Ao", "pid,ppid,rss"], { encoding: "utf8" });
  if (res.status !== 0) return null;
  const rows = res.stdout
    .split("\n")
    .slice(1)
    .map((l) => l.trim().split(/\s+/).map(Number))
    .filter((r) => r.length === 3 && r[0] > 0);
  const parentOf = new Map(rows.map((r) => [r[0], r[1]]));
  let totalKb = 0;
  for (const [pid, , rss] of rows) {
    let p = pid;
    for (let hops = 0; p > 1 && hops < 16; hops++) {
      if (p === rootPid) {
        totalKb += rss;
        break;
      }
      p = parentOf.get(p);
      if (p == null) break;
    }
  }
  return Math.round(totalKb / 1024);
}

function runCmdRss(cmd, args, cwd, env, { timeoutMs = 300_000 } = {}) {
  return new Promise((resolve) => {
    const t0 = performance.now();
    const child = spawn(cmd, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let peakRssMb = 0;
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    const sampler = setInterval(() => {
      const mb = psTreeRssMb(child.pid);
      if (mb != null && mb > peakRssMb) peakRssMb = mb;
    }, 100);
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("close", (status, signal) => {
      clearTimeout(timer);
      clearInterval(sampler);
      resolve({ ms: performance.now() - t0, status, signal, stdout, stderr, peakRssMb });
    });
  });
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

// `build --json` prints JSON lines; the one with "event":"build" is the result of the build.
function lastBuildEvent(stdout) {
  let out = null;
  for (const line of stdout.split("\n")) {
    const i = line.indexOf("{");
    if (i < 0) continue;
    try {
      const obj = JSON.parse(line.slice(i));
      if (obj?.event === "build") out = obj;
    } catch {
      // not a JSON line
    }
  }
  return out;
}

const buildMeta = (r) => {
  const ev = lastBuildEvent(r.stdout);
  return {
    ok: r.status === 0 && ev?.ok === true,
    pages: ev?.pages ?? null,
    errors: ev?.errors?.length ?? null,
    engineMs: ev ? Math.round(ev.wall_ms) : null,
    nodesRun: ev?.nodes_run ?? null,
    rounds: ev?.rounds ?? null,
    why: ev?.why ?? null,
    note: ev?.why || (r.stderr || r.stdout).split("\n").filter((l) => l && !l.includes("jemalloc")).slice(-2).join(" | ").slice(0, 200),
  };
};

// Session output lines, e.g. "build 3 · ok · 38 pages · 24.3 ms · 4 warnings · waited 29.8 ms".
function parseBuildLine(text) {
  const m = text.match(/build (\d+) · (\S+) · (\d+) pages · ([\d.]+) (ms|s)(?:[^\n]*?waited ([\d.]+) (ms|s))?/);
  if (!m) return null;
  const toMs = (v, unit) => Math.round(unit === "s" ? Number(v) * 1000 : Number(v));
  return { build: Number(m[1]), state: m[2], pages: Number(m[3]), engineMs: toMs(m[4], m[5]), waitedMs: m[6] ? toMs(m[6], m[7]) : null };
}

function fileSize(p) {
  try {
    return statSync(p).size;
  } catch {
    return null;
  }
}

function dirSizeMb(dir) {
  let bytes = 0;
  const walk = (d) => {
    let entries;
    try {
      entries = readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.isDirectory()) walk(join(d, e.name));
      else if (e.isFile()) bytes += fileSize(join(d, e.name)) || 0;
    }
  };
  walk(dir);
  return Math.round((bytes / 1024 / 1024) * 10) / 10;
}

// Byte identity against pdfLaTeX. A PDF carries its creation time and an ID made from it, so also
// compare with those stripped: if that matches, only the time stamp differs.
function pdfIdentity(pdfA, pdfB) {
  const a = fileSize(pdfA) == null ? null : readFileSync(pdfA);
  const b = fileSize(pdfB) == null ? null : readFileSync(pdfB);
  if (!a || !b) return null;
  const strip = (buf) =>
    buf
      .toString("latin1")
      .replace(/\/(CreationDate|ModDate) \(D:\d{14}[^)]*\)/g, "")
      .replace(/\/ID\s*\[<[0-9A-Fa-f]+>\s*<[0-9A-Fa-f]+>\]/g, "");
  const sha = (s) => createHash("sha256").update(s, "latin1").digest("hex").slice(0, 16);
  const aS = strip(a);
  const bS = strip(b);
  let firstDifference = null;
  if (!a.equals(b)) {
    const n = Math.min(a.length, b.length);
    let i = 0;
    while (i < n && a[i] === b[i]) i++;
    const ctx = (buf) => buf.subarray(Math.max(0, i - 30), i + 30).toString("latin1").replace(/[^\x20-\x7e]/g, ".");
    firstDifference = { offset: i, a: ctx(a), b: ctx(b) };
  }
  return { bytesA: a.length, bytesB: b.length, identical: a.equals(b), identicalExceptTimeStamp: aS === bS, shaExceptTimeStamp: [sha(aS), sha(bS)], firstDifference };
}

function loadAvg() {
  return spawnSync("sysctl", ["-n", "vm.loadavg"], { encoding: "utf8" }).stdout.trim();
}

export async function runPhitexBench({ texPath, label = "target-doc", runs = 3, bin }) {
  const results = [];
  const diagnostics = { loadAvgStart: loadAvg() };
  const scratch = makeScratchDir("phitex-");
  const host = getHostInfo();
  const threads = Math.max(1, host.cores || 1);

  // Isolated PhiTeX "home": cache (incl. sessions) under XDG_CACHE_HOME, settings via PHITEX_CONFIG.
  const xdg = ensureDir(join(scratch, "xdg"));
  const cfg = join(scratch, "phitex.toml");
  writeFileSync(cfg, "update-check = false\n");
  const env = getTexEnv({ XDG_CACHE_HOME: xdg, PHITEX_CONFIG: cfg });
  const ptx = (args, cwd, e = env) => runCmd(bin, args, cwd, { env: e });

  const versionLines = ptx(["--version"], scratch).stdout.split("\n").map((l) => l.trim()).filter(Boolean);
  const tools = {
    phitex: versionLines[0] || null,
    phitexEngine: versionLines.find((l) => l.startsWith("engine ")) || null,
    pdflatex: firstLine("pdflatex", ["--version"], env),
  };

  try {
    const dir = ensureDir(join(scratch, "project"));
    stageTexProject(texPath, dir);
    const pdf = join(dir, "paper.pdf");

    // 1. COLD: empty cache, PhiTeX's own driver (bibtex + reruns, like latexmk -pdf / tectonic).
    {
      const r = await runCmdRss(bin, ["build", "--json", "paper.tex"], dir, env);
      const coldPdf = join(scratch, "phitex-cold.pdf");
      if (fileSize(pdf) != null) writeFileSync(coldPdf, readFileSync(pdf));
      results.push({
        label: "phitex build COLD (empty cache, auto-multipass)",
        category: "full-build",
        medianMs: Math.round(r.ms),
        peakRssMb: r.peakRssMb,
        pdfBytes: fileSize(pdf),
        ...buildMeta(r),
      });
      diagnostics.cacheMbAfterCold = dirSizeMb(join(xdg, "phitex"));

      // Threads: "the output is the same at any count". A cold build is where all nodes run in
      // parallel, so that is the build to compare against the 1-thread cold PDF (fresh cache).
      const jxdg = ensureDir(join(scratch, "xdg-threads"));
      const jenv = getTexEnv({ XDG_CACHE_HOME: jxdg, PHITEX_CONFIG: cfg });
      const jdir = ensureDir(join(scratch, "project-threads"));
      stageTexProject(texPath, jdir);
      const jr = await runCmdRss(bin, ["build", "--json", "-j", String(threads), "paper.tex"], jdir, jenv);
      diagnostics.threads = {
        threads,
        coldMs: Math.round(jr.ms),
        engineMs: buildMeta(jr).engineMs,
        peakRssMb: jr.peakRssMb,
        ok: buildMeta(jr).ok,
        samePdfAsOneThread: pdfIdentity(coldPdf, join(jdir, "paper.pdf")),
      };
    }

    // 2. No edit, warm cache: process start + graph load + "nothing to do".
    results.push(
      measureWarm("phitex build no-op (no edit, warm cache)", runs, () => {
        const r = ptx(["build", "--json", "paper.tex"], dir);
        return { ms: r.ms, meta: { category: "loop-overhead", ...buildMeta(r) } };
      })
    );

    // 3. The comparable row: same body edit as every other engine, one `phitex build`.
    results.push(
      measureWarm("phitex build WARM body edit (incremental)", runs, (i) => {
        writeFileSync(join(dir, "paper.tex"), appendBodyEdit(texPath, `ptx-${i}`));
        const r = ptx(["build", "--json", "paper.tex"], dir);
        return { ms: r.ms, meta: { category: "loop-overhead", ...buildMeta(r) } };
      })
    );

    // 4. Same edit with PhiTeX's threads on (experimental).
    results.push(
      measureWarm(`phitex build WARM body edit (-j${threads} threads)`, runs, (i) => {
        writeFileSync(join(dir, "paper.tex"), appendBodyEdit(texPath, `ptxj-${i}`));
        const r = ptx(["build", "--json", "-j", String(threads), "paper.tex"], dir);
        return { ms: r.ms, meta: { category: "loop-overhead", ...buildMeta(r) } };
      })
    );

    // 5. Live session (what a live preview actually uses): `session start` keeps a watch; each edit
    //    is rebuilt by the running engine; `session wait` returns when the page is current.
    {
      const sdir = ensureDir(join(scratch, "session"));
      stageTexProject(texPath, sdir);
      const start = ptx(["session", "start", "paper.tex", "--", "--no-open"], sdir);
      const pid = Number(start.stdout.match(/started pid (\d+)/)?.[1]);
      const first = parseBuildLine(start.stdout);
      const startRow = {
        label: "phitex session start (watch up, first build in)",
        category: "session-start",
        ok: Boolean(pid) && first?.state === "ok",
        medianMs: Math.round(start.ms),
        pages: first?.pages ?? null,
        engineMs: first?.engineMs ?? null,
        watchRssMb: pid ? psTreeRssMb(pid) : null,
        // The viewer URL carries a per-session token: keep host and port only.
        viewer: start.stdout.match(/viewer (\S+)/)?.[1].replace(/^(https?:\/\/[^/]+)\/.*$/, "$1/") || null,
        lsp: null,
      };
      results.push(startRow);
      try {
        results.push(
          measureWarm("phitex session WARM body edit (edit → session wait)", runs, (i) => {
            writeFileSync(join(sdir, "paper.tex"), appendBodyEdit(texPath, `ptx-s-${i}`));
            const r = ptx(["session", "wait"], sdir);
            const b = parseBuildLine(r.stdout);
            return {
              ms: r.ms,
              meta: {
                category: "live-session",
                ok: r.status === 0 && b?.state === "ok",
                pages: b?.pages ?? null,
                engineMs: b?.engineMs ?? null,
                waitedMs: b?.waitedMs ?? null,
                note: b ? `build ${b.build}` : (r.stderr || r.stdout).trim().slice(0, 120),
              },
            };
          })
        );
        diagnostics.watchRssMbIdle = pid ? psTreeRssMb(pid) : null;
        startRow.lsp = ptx(["session", "list"], sdir).stdout.match(/lsp (\S+)/)?.[1] || null;

        // The viewer's path: changed pages as a PNG, and a source line's box on the page.
        const png = ptx(["session", "png", "--changed", "--out", join(scratch, "changed.png")], sdir);
        diagnostics.sessionPngChangedMs = Math.round(png.ms);
        diagnostics.sessionPngChanged = png.stdout.replace(join(scratch, "changed.png"), "changed.png").trim().split("\n").slice(-2).join(" · ") || null;
        const where = ptx(["session", "where", "--at", "paper.tex:40"], sdir);
        diagnostics.sessionWhereMs = Math.round(where.ms);
        diagnostics.sessionWhere = where.stdout.trim().split("\n").pop() || null;
      } finally {
        ptx(["session", "stop"], sdir);
      }
    }

    // 6. Byte identity against pdfLaTeX on the same staged files (pdflatex → bibtex → pdflatex ×2).
    {
      const rdir = ensureDir(join(scratch, "pdflatex-ref"));
      stageTexProject(texPath, rdir);
      runCmd("pdflatex", ["-interaction=nonstopmode", "paper.tex"], rdir, { env });
      runCmd("bibtex", ["paper"], rdir, { env });
      runCmd("pdflatex", ["-interaction=nonstopmode", "paper.tex"], rdir, { env });
      runCmd("pdflatex", ["-interaction=nonstopmode", "paper.tex"], rdir, { env });
      diagnostics.pdfIdentityVsPdflatex = pdfIdentity(join(scratch, "phitex-cold.pdf"), join(rdir, "paper.pdf"));
    }

    diagnostics.loadAvgEnd = loadAvg();
  } finally {
    safeRemove(scratch);
  }

  return { label, host, tools, diagnostics, results };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const bin = findPhitex();
  if (!bin) {
    console.error("phitex not found: pass --phitex /path/to/phitex or set PHITEX_BIN (https://phitex.org).");
    process.exit(2);
  }
  const texPath = resolveTargetTex();
  if (!texPath) {
    console.error("No --tex / TEX_BENCH_FILE supplied: PhiTeX is measured on a real paper only.");
    process.exit(2);
  }
  const runs = resolveRuns(3);

  console.log(`Benchmarking PhiTeX (${bin}) on ${texPath} (runs=${runs})...`);
  const out = await runPhitexBench({ texPath, label: "target-doc", runs, bin });
  console.log(`\n=== PhiTeX: ${out.tools.phitex} · ${out.tools.phitexEngine} ===`);
  console.log(`Load avg start / end: ${out.diagnostics.loadAvgStart} / ${out.diagnostics.loadAvgEnd}`);
  console.log("");
  console.log("| Engine / Mode | Median | Min–Max | Status | Note |");
  console.log("|---|---:|---:|---|---|");
  for (const r of out.results) {
    const range = r.runs > 1 ? `${fmtSec(r.minMs)}–${fmtSec(r.maxMs)}` : "1 run";
    const status = r.ok ? `ok${r.pages ? ` (${r.pages}p)` : ""}` : "fail";
    const note = [r.note, r.engineMs != null ? `engine ${r.engineMs} ms` : null, r.peakRssMb ? `peak ${r.peakRssMb} MB` : null].filter(Boolean).join("; ");
    console.log(`| ${r.label} | ${fmtSec(r.medianMs)} | ${range} | ${status} | ${note} |`);
  }
  ensureDir(RESULTS_DIR);
  writeFileSync(join(RESULTS_DIR, "phitex.json"), JSON.stringify(out, null, 2) + "\n");
  console.log(`\nSaved results to results/phitex.json`);
}
