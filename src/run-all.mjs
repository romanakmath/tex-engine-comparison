import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  ensureDir,
  getHostInfo,
  makeScratchDir,
  resolveRuns,
  resolveTargetTex,
  safeRemove,
  RESULTS_DIR,
} from "./config.mjs";
import { generateSyntheticLatex } from "./generate-synthetic.mjs";
import { runNativeBench } from "./bench-native.mjs";
import { runSiglumBench } from "./bench-siglum.mjs";
import { findPhitex, runPhitexBench } from "./bench-phitex.mjs";

const target = resolveTargetTex();
const runs = resolveRuns(3);
let texPath = target;
let label = "target-doc";
let tempSynthDir = null;

if (!texPath) {
  tempSynthDir = makeScratchDir("synth-all-");
  texPath = generateSyntheticLatex(tempSynthDir);
  label = "synthetic-36p";
}

try {
  console.log(`Running full benchmark suite (label=${label}, runs=${runs})...`);
  const native = runNativeBench({ texPath, label, runs });
  let siglum = null;
  try {
    siglum = await runSiglumBench({ texPath, label, engines: ["pdflatex", "xelatex"], mode: "both", runs: 2 });
  } catch (err) {
    siglum = { error: String(err.message || err) };
  }

  // PhiTeX only when the binary is around (--phitex / PHITEX_BIN); it is not a system install here.
  let phitex = null;
  const phitexBin = findPhitex();
  if (phitexBin) {
    try {
      phitex = await runPhitexBench({ texPath, label, runs, bin: phitexBin });
    } catch (err) {
      phitex = { error: String(err.message || err) };
    }
  }

  const combined = {
    generatedAt: new Date().toISOString().slice(0, 10),
    host: getHostInfo(),
    native,
    siglum,
    phitex,
  };
  ensureDir(RESULTS_DIR);
  writeFileSync(join(RESULTS_DIR, "latest.json"), JSON.stringify(combined, null, 2) + "\n");
  console.log("Wrote sanitized summary to results/latest.json");
} finally {
  if (tempSynthDir) safeRemove(tempSynthDir);
}
