import { existsSync, mkdirSync, readdirSync, copyFileSync, readFileSync, rmSync } from "node:fs";
import { resolve, dirname, basename, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(HERE, "..");
export const WORK_DIR = resolve(REPO_ROOT, "work");
export const RESULTS_DIR = resolve(REPO_ROOT, "results");

const SIBLING_EXTS = new Set([".sty", ".cls", ".bib", ".bst", ".def", ".clo"]);

export function getTexEnv(extra = {}) {
  const pathParts = (process.env.PATH || "").split(":");
  for (const dir of ["/Library/TeX/texbin", "/opt/homebrew/bin", "/usr/local/bin"]) {
    if (existsSync(dir) && !pathParts.includes(dir)) pathParts.unshift(dir);
  }
  return {
    ...process.env,
    PATH: pathParts.join(":"),
    ...extra,
  };
}

export function resolveArg(flag) {
  const idx = process.argv.indexOf(flag);
  if (idx >= 0 && idx + 1 < process.argv.length) return process.argv[idx + 1];
  return null;
}

export function hasFlag(flag) {
  return process.argv.includes(flag);
}

export function resolveTargetTex() {
  const fromArg = resolveArg("--tex");
  if (fromArg) return resolve(fromArg);
  if (process.env.TEX_BENCH_FILE) return resolve(process.env.TEX_BENCH_FILE);
  const localCfgPath = resolve(REPO_ROOT, "local.config.json");
  if (existsSync(localCfgPath)) {
    const cfg = JSON.parse(readFileSync(localCfgPath, "utf8"));
    if (cfg.texFile) return resolve(cfg.texFile);
  }
  return null;
}

export function resolveRuns(defaultRuns = 3) {
  const raw = resolveArg("--runs") || process.env.TEX_BENCH_RUNS;
  if (!raw) return defaultRuns;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : defaultRuns;
}

export function ensureDir(dir) {
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function makeScratchDir(prefix = "tex-bench-") {
  ensureDir(WORK_DIR);
  const name = `${prefix}${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  const dir = join(WORK_DIR, name);
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function stageTexProject(texPath, destDir, { mainName = "paper.tex", includeBbl = false } = {}) {
  const srcDir = dirname(texPath);
  const srcBase = basename(texPath, extname(texPath));
  ensureDir(destDir);
  copyFileSync(texPath, join(destDir, mainName));

  const siblings = [];
  for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const ext = extname(entry.name).toLowerCase();
    if (SIBLING_EXTS.has(ext)) {
      copyFileSync(join(srcDir, entry.name), join(destDir, entry.name));
      siblings.push(entry.name);
    } else if (includeBbl && entry.name === `${srcBase}.bbl`) {
      const targetBbl = `${basename(mainName, extname(mainName))}.bbl`;
      copyFileSync(join(srcDir, entry.name), join(destDir, targetBbl));
      siblings.push(targetBbl);
    }
  }
  return { mainPath: join(destDir, mainName), mainName, siblings };
}

export function buildInlinedTex(texPath, { mainName = "paper.tex" } = {}) {
  const srcDir = dirname(texPath);
  let source = readFileSync(texPath, "utf8");
  const inlined = [];
  source = source.replace(/\\usepackage(?:\[[^\]]*\])?\{([^}]+)\}/g, (full, pkgList) => {
    const pkgs = pkgList.split(",").map((s) => s.trim()).filter(Boolean);
    if (pkgs.length !== 1) return full;
    const styPath = join(srcDir, `${pkgs[0]}.sty`);
    if (!existsSync(styPath)) return full;
    inlined.push(`${pkgs[0]}.sty`);
    const styBody = readFileSync(styPath, "utf8");
    return `% --- inlined ${pkgs[0]}.sty ---\n\\makeatletter\n${styBody}\n\\makeatother\n% --- end ${pkgs[0]}.sty ---`;
  });
  return { mainName, source, inlined };
}

export function appendBodyEdit(texPath, marker) {
  const src = readFileSync(texPath, "utf8");
  const idx = src.lastIndexOf("\\end{document}");
  if (idx < 0) throw new Error(`Missing \\end{document} in ${basename(texPath)}`);
  return `${src.slice(0, idx)}\n% bench-edit-${marker}\nBenchmark edit probe ${marker}.\n${src.slice(idx)}`;
}

export function parseTexLog(logText) {
  const pageMatch = logText.match(/Output written on [^\n(]+\((\d+)\s+page/);
  const pages = pageMatch ? Number.parseInt(pageMatch[1], 10) : null;
  const errors = (logText.match(/^!/gm) || []).length;
  const firstError = (logText.match(/^!.*$/m) || [null])[0];
  const undefCitations = (logText.match(/Citation .* undefined/g) || []).length;
  const undefRefs = (logText.match(/(?:Reference|LaTeX Warning: Reference) .* undefined/g) || []).length;
  const warnings = (logText.match(/Warning:/g) || []).length;
  return { pages, errors, firstError, undefCitations, undefRefs, warnings };
}

export function stats(samplesMs) {
  if (!samplesMs.length) return null;
  const sorted = [...samplesMs].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  const mean = sorted.reduce((a, b) => a + b, 0) / sorted.length;
  return {
    runs: sorted.length,
    minMs: Math.round(sorted[0]),
    medianMs: Math.round(median),
    maxMs: Math.round(sorted[sorted.length - 1]),
    meanMs: Math.round(mean),
  };
}

export function detectBrowser() {
  const candidates = [
    process.env.CHROME_PATH,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].filter(Boolean);
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return null;
}

export function getHostInfo() {
  const info = {
    platform: process.platform,
    arch: process.arch,
    node: process.version,
  };
  try {
    if (process.platform === "darwin") {
      info.cpu = execFileSync("sysctl", ["-n", "machdep.cpu.brand_string"], { encoding: "utf8" }).trim();
      info.cores = Number.parseInt(execFileSync("sysctl", ["-n", "hw.ncpu"], { encoding: "utf8" }).trim(), 10);
      info.ramGB = Math.round(Number(execFileSync("sysctl", ["-n", "hw.memsize"], { encoding: "utf8" }).trim()) / 1024 ** 3);
      info.os = `macOS ${execFileSync("sw_vers", ["-productVersion"], { encoding: "utf8" }).trim()}`;
    }
  } catch {
    // ignore
  }
  return info;
}

export function safeRemove(dir) {
  try {
    if (dir && (dir.startsWith(WORK_DIR) || dir.startsWith(tmpdir()))) {
      rmSync(dir, { recursive: true, force: true });
    }
  } catch {
    // ignore cleanup failures
  }
}

export function fmtSec(ms) {
  if (ms == null) return "—";
  return `${(ms / 1000).toFixed(2)} s`;
}
