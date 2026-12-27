import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import {
  appendBodyEdit,
  ensureDir,
  fmtSec,
  getHostInfo,
  getTexEnv,
  makeScratchDir,
  parseTexLog,
  resolveRuns,
  resolveTargetTex,
  safeRemove,
  stageTexProject,
  stats,
  RESULTS_DIR,
} from "./config.mjs";
import { generateSyntheticLatex } from "./generate-synthetic.mjs";

const env = getTexEnv();

function runCmd(cmd, args, cwd, { extraEnv = {}, timeoutMs = 120_000 } = {}) {
  const t0 = performance.now();
  const res = spawnSync(cmd, args, {
    cwd,
    env: { ...env, ...extraEnv },
    encoding: "utf8",
    timeout: timeoutMs,
    maxBuffer: 20 * 1024 * 1024,
  });
  const ms = performance.now() - t0;
  return {
    ms,
    status: res.status,
    signal: res.signal,
    error: res.error ? res.error.message : null,
    stdout: res.stdout || "",
    stderr: res.stderr || "",
  };
}

function cmdExists(cmd) {
  const res = spawnSync("which", [cmd], { env, encoding: "utf8" });
  return res.status === 0;
}

function fileSize(p) {
  try {
    return statSync(p).size;
  } catch {
    return null;
  }
}

function readLog(dir, name = "paper.log") {
  const p = join(dir, name);
  return existsSync(p) ? readFileSync(p, "utf8") : "";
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

function getToolVersions() {
  const grab = (cmd, args) => {
    if (!cmdExists(cmd)) return null;
    const r = runCmd(cmd, args, process.cwd(), { timeoutMs: 10_000 });
    return (r.stdout || r.stderr).split("\n").find((l) => l.trim())?.trim() || null;
  };
  return {
    pdflatex: grab("pdflatex", ["--version"]),
    xelatex: grab("xelatex", ["--version"]),
    lualatex: grab("lualatex", ["--version"]),
    latexmk: grab("latexmk", ["--version"]),
    tectonic: grab("tectonic", ["--version"]),
    hilatex: grab("hilatex", ["--version"]),
  };
}

export function runNativeBench({ texPath, label = "target-doc", runs = 3 } = {}) {
  const results = [];
  const diagnostics = {};
  const scratch = makeScratchDir("native-");

  try {
    // 0. Diagnostic: preamble-only cost (pdflatex)
    {
      const dir = ensureDir(join(scratch, "preamble"));
      stageTexProject(texPath, dir);
      const src = readFileSync(join(dir, "paper.tex"), "utf8");
      const bdIdx = src.indexOf("\\begin{document}");
      if (bdIdx >= 0) {
        writeFileSync(join(dir, "tiny.tex"), `${src.slice(0, bdIdx)}\n\\begin{document}\nHello.\n\\end{document}\n`);
        runCmd("pdflatex", ["-interaction=nonstopmode", "tiny.tex"], dir);
        const r = runCmd("pdflatex", ["-interaction=nonstopmode", "tiny.tex"], dir);
        diagnostics.preambleOnlyMs = Math.round(r.ms);
        diagnostics.preambleExit = r.status;
      }
    }

    // 1. pdfTeX (pdflatex): warm 1-pass, synctex=1, draftmode, out-of-tree -output-directory
    {
      const dir = ensureDir(join(scratch, "pdflatex"));
      stageTexProject(texPath, dir);
      runCmd("pdflatex", ["-interaction=nonstopmode", "paper.tex"], dir);
      runCmd("bibtex", ["paper"], dir);
      runCmd("pdflatex", ["-interaction=nonstopmode", "paper.tex"], dir);
      runCmd("pdflatex", ["-interaction=nonstopmode", "paper.tex"], dir);
      const pdfBytes = fileSize(join(dir, "paper.pdf"));
      const logInfo = parseTexLog(readLog(dir));
      diagnostics.docStats = {
        pages: logInfo.pages,
        pdfBytes,
        undefCitationsAfterBibtex: logInfo.undefCitations,
      };

      results.push(
        measureWarm("pdflatex (1 pass, warm .aux)", runs, () => {
          const r = runCmd("pdflatex", ["-interaction=nonstopmode", "paper.tex"], dir);
          const l = parseTexLog(readLog(dir));
          return { ms: r.ms, meta: { category: "native-1pass", ok: r.status === 0, pages: l.pages, errors: l.errors, pdfBytes: fileSize(join(dir, "paper.pdf")) } };
        })
      );

      results.push(
        measureWarm("pdflatex -synctex=1 (1 pass, hot path)", runs, () => {
          const r = runCmd("pdflatex", ["-synctex=1", "-interaction=nonstopmode", "paper.tex"], dir);
          const l = parseTexLog(readLog(dir));
          return {
            ms: r.ms,
            meta: {
              category: "native-1pass",
              ok: r.status === 0,
              pages: l.pages,
              errors: l.errors,
              synctexBytes: fileSize(join(dir, "paper.synctex.gz")),
            },
          };
        })
      );

      results.push(
        measureWarm("pdflatex -draftmode (no PDF write)", runs, () => {
          const r = runCmd("pdflatex", ["-draftmode", "-interaction=nonstopmode", "paper.tex"], dir);
          const l = parseTexLog(readLog(dir));
          return { ms: r.ms, meta: { category: "diagnostic", ok: r.status === 0, pages: l.pages, errors: l.errors } };
        })
      );

      const outDir = ensureDir(join(scratch, "pdflatex-out"));
      runCmd("pdflatex", [`-output-directory=${outDir}`, "-interaction=nonstopmode", "paper.tex"], dir);
      results.push(
        measureWarm("pdflatex -output-directory (clean src dir)", runs, () => {
          const r = runCmd("pdflatex", [`-output-directory=${outDir}`, "-synctex=1", "-interaction=nonstopmode", "paper.tex"], dir);
          const l = parseTexLog(readLog(outDir));
          return { ms: r.ms, meta: { category: "native-1pass", ok: r.status === 0, pages: l.pages, errors: l.errors } };
        })
      );
    }

    // 2. Optimization probe: pdflatex with \tikzexternaldisable stripped + -shell-escape
    {
      const dir = ensureDir(join(scratch, "pdflatex-ext"));
      stageTexProject(texPath, dir);
      mkdirSync(join(dir, "tikz"), { recursive: true });
      const src = readFileSync(join(dir, "paper.tex"), "utf8");
      if (src.includes("\\tikzexternaldisable")) {
        const patched = src.replace(/\\tikzexternaldisable/g, "% disabled-for-bench");
        writeFileSync(join(dir, "paper.tex"), patched);
        const coldExt = runCmd("pdflatex", ["-shell-escape", "-interaction=nonstopmode", "paper.tex"], dir, { timeoutMs: 180_000 });
        runCmd("bibtex", ["paper"], dir);
        runCmd("pdflatex", ["-shell-escape", "-interaction=nonstopmode", "paper.tex"], dir, { timeoutMs: 180_000 });
        runCmd("pdflatex", ["-shell-escape", "-interaction=nonstopmode", "paper.tex"], dir, { timeoutMs: 180_000 });
        const extLog = parseTexLog(readLog(dir));
        const cachedPdfs = existsSync(join(dir, "tikz"))
          ? readdirSync(join(dir, "tikz")).filter((f) => f.endsWith(".pdf")).length
          : 0;
        diagnostics.tikzExternalize = {
          coldMs: Math.round(coldExt.ms),
          coldExit: coldExt.status,
          coldErrors: extLog.errors,
          cachedPdfs,
        };
        if (coldExt.status === 0) {
          results.push(
            measureWarm(`pdflatex + \\tikzexternalize (${cachedPdfs} cached PDFs)`, runs, () => {
              const r = runCmd("pdflatex", ["-shell-escape", "-synctex=1", "-interaction=nonstopmode", "paper.tex"], dir);
              const l = parseTexLog(readLog(dir));
              return { ms: r.ms, meta: { category: "optimization", ok: r.status === 0, pages: l.pages, errors: l.errors } };
            })
          );
        } else {
          results.push({
            label: "pdflatex + \\tikzexternalize (probe)",
            category: "optimization",
            ok: false,
            medianMs: Math.round(coldExt.ms),
            errors: extLog.errors,
            note: extLog.firstError || `exit ${coldExt.status} (${cachedPdfs} PDFs created)`,
          });
        }
      }
    }

    // 3. Precompiled preamble format (mylatexformat) + combined with \tikzexternalize
    {
      const dir = ensureDir(join(scratch, "fmt"));
      stageTexProject(texPath, dir);
      const fmtBuild = runCmd("pdflatex", ["-ini", "-interaction=nonstopmode", "-jobname=pfmt", "&pdflatex", "mylatexformat.ltx", "paper.tex"], dir, { timeoutMs: 120_000 });
      const fmtOk = fmtBuild.status === 0 && existsSync(join(dir, "pfmt.fmt"));
      if (fmtOk) {
        runCmd("pdflatex", ["-interaction=nonstopmode", "&pfmt", "paper.tex"], dir);
        runCmd("bibtex", ["paper"], dir);
        runCmd("pdflatex", ["-interaction=nonstopmode", "&pfmt", "paper.tex"], dir);
        runCmd("pdflatex", ["-interaction=nonstopmode", "&pfmt", "paper.tex"], dir);
        const fmtSizeMb = Math.round(((fileSize(join(dir, "pfmt.fmt")) || 0) / 1024 / 1024) * 10) / 10;
        diagnostics.mylatexformat = { buildMs: Math.round(fmtBuild.ms), sizeMb: fmtSizeMb };
        results.push(
          measureWarm(`pdflatex + mylatexformat (precompiled preamble)`, runs, () => {
            const r = runCmd("pdflatex", ["-synctex=1", "-interaction=nonstopmode", "&pfmt", "paper.tex"], dir);
            const l = parseTexLog(readLog(dir));
            return {
              ms: r.ms,
              meta: {
                category: "optimization",
                ok: r.status === 0 && l.errors === 0,
                pages: l.pages,
                errors: l.errors,
                note: `fmt built in ${fmtSec(fmtBuild.ms)} (${fmtSizeMb} MB)`,
              },
            };
          })
        );
      } else {
        results.push({
          label: "pdflatex + mylatexformat",
          category: "optimization",
          ok: false,
          medianMs: null,
          note: `fmt build failed (exit ${fmtBuild.status})`,
        });
      }

      const src = readFileSync(join(dir, "paper.tex"), "utf8");
      if (fmtOk && src.includes("\\tikzexternaldisable")) {
        const cDir = ensureDir(join(scratch, "fmt-ext"));
        stageTexProject(texPath, cDir);
        mkdirSync(join(cDir, "tikz"), { recursive: true });
        writeFileSync(join(cDir, "paper.tex"), src.replace(/\\tikzexternaldisable/g, "% disabled-for-bench"));
        const cFmt = runCmd("pdflatex", ["-ini", "-shell-escape", "-interaction=nonstopmode", "-jobname=paper", "&pdflatex", "mylatexformat.ltx", "paper.tex"], cDir, { timeoutMs: 120_000 });
        if (cFmt.status === 0 && existsSync(join(cDir, "paper.fmt"))) {
          runCmd("pdflatex", ["-shell-escape", "-interaction=nonstopmode", "&paper", "paper.tex"], cDir, { timeoutMs: 180_000 });
          runCmd("bibtex", ["paper"], cDir);
          runCmd("pdflatex", ["-shell-escape", "-interaction=nonstopmode", "&paper", "paper.tex"], cDir, { timeoutMs: 180_000 });
          runCmd("pdflatex", ["-shell-escape", "-interaction=nonstopmode", "&paper", "paper.tex"], cDir, { timeoutMs: 180_000 });
          const cachedPdfs = existsSync(join(cDir, "tikz"))
            ? readdirSync(join(cDir, "tikz")).filter((f) => f.endsWith(".pdf")).length
            : 0;
          results.push(
            measureWarm(`pdflatex + mylatexformat + \\tikzexternalize`, runs, () => {
              const r = runCmd("pdflatex", ["-shell-escape", "-synctex=1", "-interaction=nonstopmode", "&paper", "paper.tex"], cDir);
              const l = parseTexLog(readLog(cDir));
              return {
                ms: r.ms,
                meta: {
                  category: "optimization",
                  ok: r.status === 0 && l.errors === 0,
                  pages: l.pages,
                  errors: l.errors,
                  note: `${cachedPdfs} cached TikZ PDFs`,
                },
              };
            })
          );
        }
      }
    }

    // 4. XeTeX (xelatex) + split xelatex -no-pdf / xdvipdfmx
    if (cmdExists("xelatex")) {
      const dir = ensureDir(join(scratch, "xelatex"));
      stageTexProject(texPath, dir);
      runCmd("xelatex", ["-interaction=nonstopmode", "paper.tex"], dir);
      runCmd("bibtex", ["paper"], dir);
      runCmd("xelatex", ["-interaction=nonstopmode", "paper.tex"], dir);
      results.push(
        measureWarm("xelatex (1 pass, warm .aux)", runs, () => {
          const r = runCmd("xelatex", ["-interaction=nonstopmode", "paper.tex"], dir);
          const l = parseTexLog(readLog(dir));
          return { ms: r.ms, meta: { category: "native-1pass", ok: r.status === 0, pages: l.pages, errors: l.errors, pdfBytes: fileSize(join(dir, "paper.pdf")) } };
        })
      );
      results.push(
        measureWarm("xelatex -no-pdf (typeset only, .xdv)", runs, () => {
          const r = runCmd("xelatex", ["-no-pdf", "-interaction=nonstopmode", "paper.tex"], dir);
          const l = parseTexLog(readLog(dir));
          return { ms: r.ms, meta: { category: "diagnostic", ok: r.status === 0, pages: l.pages, errors: l.errors } };
        })
      );
      if (cmdExists("xdvipdfmx") && existsSync(join(dir, "paper.xdv"))) {
        results.push(
          measureWarm("xdvipdfmx (.xdv -> .pdf only)", runs, () => {
            const r = runCmd("xdvipdfmx", ["-q", "paper.xdv"], dir);
            return { ms: r.ms, meta: { category: "diagnostic", ok: r.status === 0, pdfBytes: fileSize(join(dir, "paper.pdf")) } };
          })
        );
      }
    }

    // 5. LuaTeX (lualatex)
    if (cmdExists("lualatex")) {
      const dir = ensureDir(join(scratch, "lualatex"));
      stageTexProject(texPath, dir);
      runCmd("lualatex", ["-interaction=nonstopmode", "paper.tex"], dir);
      runCmd("bibtex", ["paper"], dir);
      runCmd("lualatex", ["-interaction=nonstopmode", "paper.tex"], dir);
      results.push(
        measureWarm("lualatex (1 pass, warm .aux)", runs, () => {
          const r = runCmd("lualatex", ["-interaction=nonstopmode", "paper.tex"], dir);
          const l = parseTexLog(readLog(dir));
          return { ms: r.ms, meta: { category: "native-1pass", ok: r.status === 0, pages: l.pages, errors: l.errors, pdfBytes: fileSize(join(dir, "paper.pdf")) } };
        })
      );
    }

    // 6. latex + dvipdfmx (DVI pipeline check)
    if (cmdExists("latex") && cmdExists("dvipdfmx")) {
      const dir = ensureDir(join(scratch, "latex-dvi"));
      stageTexProject(texPath, dir);
      const r1 = runCmd("latex", ["-interaction=nonstopmode", "paper.tex"], dir);
      const r2 = r1.status === 0 && existsSync(join(dir, "paper.dvi")) ? runCmd("dvipdfmx", ["-q", "paper.dvi"], dir) : null;
      const l = parseTexLog(readLog(dir));
      results.push({
        label: "latex + dvipdfmx (DVI pipeline, 1 pass)",
        category: "native-1pass",
        ok: Boolean(r1.status === 0 && r2?.status === 0 && l.errors === 0),
        medianMs: Math.round(r1.ms + (r2?.ms || 0)),
        pages: l.pages,
        errors: l.errors,
        note: l.errors ? l.firstError : r2?.status !== 0 ? "dvipdfmx failed" : "ok",
      });
    }

    // 7. latexmk loops (pdflatex cold / no-op / warm body edit; xelatex; lualatex)
    if (cmdExists("latexmk")) {
      const dir = ensureDir(join(scratch, "latexmk-pdf"));
      stageTexProject(texPath, dir);
      const cold = runCmd("latexmk", ["-pdf", "-interaction=nonstopmode", "paper.tex"], dir, { timeoutMs: 240_000 });
      const coldLog = parseTexLog(readLog(dir));
      results.push({
        label: "latexmk -pdf COLD (full bibtex + reruns)",
        category: "full-build",
        ok: cold.status === 0,
        medianMs: Math.round(cold.ms),
        pages: coldLog.pages,
        errors: coldLog.errors,
        undefCitations: coldLog.undefCitations,
      });

      const noop = runCmd("latexmk", ["-pdf", "-interaction=nonstopmode", "paper.tex"], dir);
      results.push({
        label: "latexmk -pdf no-op (no edit)",
        category: "loop-overhead",
        ok: noop.status === 0,
        medianMs: Math.round(noop.ms),
      });

      results.push(
        measureWarm("latexmk -pdf WARM body edit (1 pass + perl)", runs, (i) => {
          writeFileSync(join(dir, "paper.tex"), appendBodyEdit(texPath, `lmk-${i}`));
          const r = runCmd("latexmk", ["-pdf", "-interaction=nonstopmode", "paper.tex"], dir);
          const l = parseTexLog(readLog(dir));
          return { ms: r.ms, meta: { category: "loop-overhead", ok: r.status === 0, pages: l.pages, errors: l.errors } };
        })
      );

      results.push(
        measureWarm("latexmk -xelatex WARM body edit", Math.min(runs, 2), (i) => {
          const xDir = ensureDir(join(scratch, "latexmk-xe"));
          if (i === 0) {
            stageTexProject(texPath, xDir);
            runCmd("latexmk", ["-xelatex", "-interaction=nonstopmode", "paper.tex"], xDir, { timeoutMs: 240_000 });
          }
          writeFileSync(join(xDir, "paper.tex"), appendBodyEdit(texPath, `lmkxe-${i}`));
          const r = runCmd("latexmk", ["-xelatex", "-interaction=nonstopmode", "paper.tex"], xDir);
          const l = parseTexLog(readLog(xDir));
          return { ms: r.ms, meta: { category: "loop-overhead", ok: r.status === 0, pages: l.pages, errors: l.errors } };
        })
      );

      results.push(
        measureWarm("latexmk -lualatex WARM body edit", Math.min(runs, 2), (i) => {
          const lDir = ensureDir(join(scratch, "latexmk-lua"));
          if (i === 0) {
            stageTexProject(texPath, lDir);
            runCmd("latexmk", ["-lualatex", "-interaction=nonstopmode", "paper.tex"], lDir, { timeoutMs: 240_000 });
          }
          writeFileSync(join(lDir, "paper.tex"), appendBodyEdit(texPath, `lmklua-${i}`));
          const r = runCmd("latexmk", ["-lualatex", "-interaction=nonstopmode", "paper.tex"], lDir);
          const l = parseTexLog(readLog(lDir));
          return { ms: r.ms, meta: { category: "loop-overhead", ok: r.status === 0, pages: l.pages, errors: l.errors } };
        })
      );
    }

    // 8. Tectonic (XeTeX + custom bundle + built-in driver)
    if (cmdExists("tectonic")) {
      const dir = ensureDir(join(scratch, "tectonic"));
      stageTexProject(texPath, dir);
      const prime = runCmd("tectonic", ["--chatter", "minimal", "--keep-intermediates", "paper.tex"], dir, {
        timeoutMs: 300_000,
      });
      const primeOk = prime.status === 0 && existsSync(join(dir, "paper.pdf"));
      diagnostics.tectonicPrimeMs = Math.round(prime.ms);
      if (primeOk) {
        const coldDir = ensureDir(join(scratch, "tectonic-cold"));
        stageTexProject(texPath, coldDir);
        const cold = runCmd(
          "tectonic",
          ["--only-cached", "--chatter", "minimal", "--keep-intermediates", "--keep-logs", "paper.tex"],
          coldDir,
          { timeoutMs: 240_000 }
        );
        const coldLog = parseTexLog(readLog(coldDir));
        results.push({
          label: "tectonic COLD (cached bundle, auto-multipass)",
          category: "full-build",
          ok: cold.status === 0 && existsSync(join(coldDir, "paper.pdf")),
          medianMs: Math.round(cold.ms),
          pages: coldLog.pages,
          errors: coldLog.errors,
          pdfBytes: fileSize(join(coldDir, "paper.pdf")),
        });

        results.push(
          measureWarm("tectonic --reruns 0 (1 pass, hot path)", runs, (i) => {
            writeFileSync(join(dir, "paper.tex"), appendBodyEdit(texPath, `tec1-${i}`));
            const r = runCmd(
              "tectonic",
              ["--only-cached", "--chatter", "minimal", "--keep-intermediates", "--keep-logs", "--reruns", "0", "paper.tex"],
              dir
            );
            const l = parseTexLog(readLog(dir));
            return { ms: r.ms, meta: { category: "native-1pass", ok: r.status === 0, pages: l.pages, errors: l.errors } };
          })
        );

        results.push(
          measureWarm("tectonic WARM body edit (auto-multipass)", runs, (i) => {
            writeFileSync(join(dir, "paper.tex"), appendBodyEdit(texPath, `tecw-${i}`));
            const r = runCmd(
              "tectonic",
              ["--only-cached", "--chatter", "minimal", "--keep-intermediates", "--keep-logs", "paper.tex"],
              dir
            );
            const l = parseTexLog(readLog(dir));
            return { ms: r.ms, meta: { category: "loop-overhead", ok: r.status === 0, pages: l.pages, errors: l.errors } };
          })
        );
      } else {
        results.push({
          label: "tectonic (prime compile)",
          category: "full-build",
          ok: false,
          medianMs: Math.round(prime.ms),
          note: (prime.stderr || prime.stdout).split("\n").filter(Boolean).slice(-3).join(" | ").slice(0, 220),
        });

        // Compatibility probe: if the project uses bitmap `bbm` fonts (\mathbbm), substitute `dsfont` (\mathds) in scratch copy.
        const compatDir = ensureDir(join(scratch, "tectonic-dsfont"));
        stageTexProject(texPath, compatDir);
        let patchedBbm = false;
        for (const f of readdirSync(compatDir)) {
          if (!/\.(tex|sty)$/i.test(f)) continue;
          const p = join(compatDir, f);
          const text = readFileSync(p, "utf8");
          if (/\\usepackage(?:\[[^\]]*\])?\{[^}]*\bbbm\b[^}]*\}|\\mathbbm\{/.test(text)) {
            const next = text
              .replace(/\\usepackage(\[[^\]]*\])?\{bbm\}/g, "\\usepackage{dsfont}")
              .replace(/\\usepackage(\[[^\]]*\])?\{bbm,\s*/g, "\\usepackage$1{")
              .replace(/,\s*bbm(\s*[},])/g, "$1")
              .replace(/\\mathbbm\{/g, "\\mathds{");
            if (next !== text) {
              writeFileSync(p, next);
              patchedBbm = true;
            }
          }
        }
        if (patchedBbm) {
          const compatPrime = runCmd(
            "tectonic",
            ["--chatter", "minimal", "--keep-intermediates", "--keep-logs", "paper.tex"],
            compatDir,
            { timeoutMs: 240_000 }
          );
          if (compatPrime.status === 0 && existsSync(join(compatDir, "paper.pdf"))) {
            const cColdDir = ensureDir(join(scratch, "tectonic-dsfont-cold"));
            stageTexProject(texPath, cColdDir);
            for (const f of readdirSync(cColdDir)) {
              if (!/\.(tex|sty)$/i.test(f)) continue;
              const p = join(cColdDir, f);
              const text = readFileSync(p, "utf8");
              const next = text
                .replace(/\\usepackage(\[[^\]]*\])?\{bbm\}/g, "\\usepackage{dsfont}")
                .replace(/\\usepackage(\[[^\]]*\])?\{bbm,\s*/g, "\\usepackage$1{")
                .replace(/,\s*bbm(\s*[},])/g, "$1")
                .replace(/\\mathbbm\{/g, "\\mathds{");
              if (next !== text) writeFileSync(p, next);
            }
            const cCold = runCmd(
              "tectonic",
              ["--only-cached", "--chatter", "minimal", "--keep-intermediates", "--keep-logs", "paper.tex"],
              cColdDir,
              { timeoutMs: 240_000 }
            );
            const cColdLog = parseTexLog(readLog(cColdDir));
            results.push({
              label: "tectonic COLD (no-bbm compat, cached bundle)",
              category: "full-build",
              ok: cCold.status === 0 && existsSync(join(cColdDir, "paper.pdf")),
              medianMs: Math.round(cCold.ms),
              pages: cColdLog.pages,
              errors: cColdLog.errors,
              pdfBytes: fileSize(join(cColdDir, "paper.pdf")),
              note: "bbm -> dsfont (\\mathbbm -> \\mathds) in scratch copy",
            });

            const origCompat = readFileSync(join(compatDir, "paper.tex"), "utf8");
            const editCompat = (marker) => {
              const idx = origCompat.lastIndexOf("\\end{document}");
              return idx < 0 ? origCompat + `\n% ${marker}\n` : `${origCompat.slice(0, idx)}\n% ${marker}\n\\end{document}${origCompat.slice(idx + 14)}`;
            };
            results.push(
              measureWarm("tectonic --reruns 0 (no-bbm compat, 1 pass)", runs, (i) => {
                writeFileSync(join(compatDir, "paper.tex"), editCompat(`tec1-${i}`));
                const r = runCmd(
                  "tectonic",
                  ["--only-cached", "--chatter", "minimal", "--keep-intermediates", "--keep-logs", "--reruns", "0", "paper.tex"],
                  compatDir
                );
                const l = parseTexLog(readLog(compatDir));
                return {
                  ms: r.ms,
                  meta: {
                    category: "native-1pass",
                    ok: r.status === 0,
                    pages: l.pages,
                    errors: l.errors,
                    note: "bbm -> dsfont",
                  },
                };
              })
            );
            results.push(
              measureWarm("tectonic WARM body edit (no-bbm compat, auto)", runs, (i) => {
                writeFileSync(join(compatDir, "paper.tex"), editCompat(`tecw-${i}`));
                const r = runCmd(
                  "tectonic",
                  ["--only-cached", "--chatter", "minimal", "--keep-intermediates", "--keep-logs", "paper.tex"],
                  compatDir
                );
                const l = parseTexLog(readLog(compatDir));
                return {
                  ms: r.ms,
                  meta: {
                    category: "loop-overhead",
                    ok: r.status === 0,
                    pages: l.pages,
                    errors: l.errors,
                    note: "bbm -> dsfont",
                  },
                };
              })
            );
          } else {
            results.push({
              label: "tectonic (no-bbm compat)",
              category: "full-build",
              ok: false,
              medianMs: Math.round(compatPrime.ms),
              note: (compatPrime.stderr || compatPrime.stdout).split("\n").filter(Boolean).slice(-3).join(" | ").slice(0, 220),
            });
          }
        }
    }
    }

    // 9. HiTeX (hilatex) compatibility probe
    if (cmdExists("hilatex")) {
      const dir = ensureDir(join(scratch, "hilatex"));
      stageTexProject(texPath, dir);
      const r = runCmd("hilatex", ["-interaction=nonstopmode", "paper.tex"], dir, { timeoutMs: 60_000 });
      const l = parseTexLog(readLog(dir));
      results.push({
        label: "hilatex (HiTeX / HINT output)",
        category: "compat-probe",
        ok: r.status === 0 && existsSync(join(dir, "paper.hnt")),
        medianMs: Math.round(r.ms),
        errors: l.errors,
        note: l.firstError || (existsSync(join(dir, "paper.hnt")) ? "generated .hnt" : "no .hnt"),
      });
    }

    // 10. ConTeXt (LuaMetaTeX) compatibility probe on raw LaTeX source
    if (cmdExists("context")) {
      const dir = ensureDir(join(scratch, "context-probe"));
      stageTexProject(texPath, dir);
      const cacheDir = ensureDir(join(scratch, "ctx-cache"));
      runCmd("mtxrun", ["--generate"], dir, { extraEnv: { TEXMFCACHE: cacheDir }, timeoutMs: 60_000 });
      const r = runCmd("context", ["--batchmode", "--nonstopmode", "--once", "paper.tex"], dir, {
        extraEnv: { TEXMFCACHE: cacheDir },
        timeoutMs: 30_000,
      });
      const tail = (r.stdout + "\n" + r.stderr).split("\n").find((ln) => /error|undefined|unknown/i.test(ln)) || "failed";
      results.push({
        label: "context MkXL / LuaMetaTeX (on raw .tex)",
        category: "compat-probe",
        ok: false,
        medianMs: Math.round(r.ms),
        note: `Different macro format (not LaTeX) — ${tail.trim().slice(0, 120)}`,
      });
    }
  } finally {
    safeRemove(scratch);
  }

  return { label, host: getHostInfo(), tools: getToolVersions(), diagnostics, results };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const target = resolveTargetTex();
  const runs = resolveRuns(3);
  let texPath = target;
  let label = "target-doc";
  let tempSynthDir = null;

  if (!texPath) {
    tempSynthDir = makeScratchDir("synth-native-");
    texPath = generateSyntheticLatex(tempSynthDir);
    label = "synthetic-36p";
    console.log("No --tex / TEX_BENCH_FILE supplied; running on generated synthetic-36p LaTeX document.");
  } else {
    console.log(`Benchmarking target document (${label}, runs=${runs})...`);
  }

  try {
    const out = runNativeBench({ texPath, label, runs });
    console.log(`\n=== Native TeX Engine Benchmark (${out.label}) ===`);
    if (out.diagnostics.preambleOnlyMs != null) {
      console.log(`Preamble-only (pdflatex): ${fmtSec(out.diagnostics.preambleOnlyMs)}`);
    }
    if (out.diagnostics.docStats) {
      const s = out.diagnostics.docStats;
      console.log(`Doc: ${s.pages} pp, ${s.pdfBytes ? (s.pdfBytes / 1024).toFixed(0) + " KB" : "?"} PDF, ${s.undefCitationsAfterBibtex} undef cites after bibtex`);
    }
    console.log("");
    console.log("| Engine / Mode | Median | Min–Max | Status | Note |");
    console.log("|---|---:|---:|---|---|");
    for (const r of out.results) {
      const range = r.runs > 1 ? `${fmtSec(r.minMs)}–${fmtSec(r.maxMs)}` : "1 run";
      const status = r.ok ? `ok${r.pages ? ` (${r.pages}p)` : ""}` : "fail";
      console.log(`| ${r.label} | ${fmtSec(r.medianMs)} | ${range} | ${status} | ${r.note || ""} |`);
    }
    ensureDir(RESULTS_DIR);
    writeFileSync(join(RESULTS_DIR, "native.json"), JSON.stringify(out, null, 2) + "\n");
    console.log(`\nSaved sanitized results to results/native.json`);
  } finally {
    if (tempSynthDir) safeRemove(tempSynthDir);
  }
}
