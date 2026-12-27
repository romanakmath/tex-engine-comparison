import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { ensureDir } from "./config.mjs";

const SECTIONS = 36; // ~1 page per section + title/TOC => ~40 pages

function loremPara(i, j) {
  return (
    `In section ${i}, subsection ${j}, we analyze the asymptotic stability of a coupled stochastic ` +
    `evolution equation over a separable Hilbert space under bounded jump perturbations. ` +
    `The estimator separates predictable drift from exogenous shocks, keeping variance finite ` +
    `while preserving temporal correlation across discrete observation epochs. ` +
    `Table~${i} summarizes the numerical diagnostics obtained from the reference discretization.`
  );
}

export function generateSyntheticLatex(outDir) {
  ensureDir(outDir);
  const parts = [
    String.raw`\documentclass[10pt]{article}`,
    String.raw`\usepackage[a4paper, margin=2.2cm]{geometry}`,
    String.raw`\usepackage{amsmath,amssymb,amsthm}`,
    String.raw`\usepackage{booktabs}`,
    String.raw`\usepackage{hyperref}`,
    String.raw`\title{Synthetic Typesetting Benchmark (36-Page Math \& Tables)}`,
    String.raw`\author{Benchmark Harness}`,
    String.raw`\date{Synthetic Fixture}`,
    String.raw`\begin{document}`,
    String.raw`\maketitle`,
    String.raw`\begin{abstract}`,
    `This generated document is a demo fixture so the harness runs end-to-end without a real paper. `,
    `It exercises prose, display equations, matrices, cross-references, and a structured table per section.`,
    String.raw`\end{abstract}`,
    String.raw`\tableofcontents`,
    String.raw`\newpage`,
  ];

  for (let i = 1; i <= SECTIONS; i++) {
    parts.push(`\\section{Analysis Block ${i}}\\label{sec:b${i}}`);
    for (let j = 1; j <= 3; j++) {
      parts.push(`\\subsection{Sub-model ${i}.${j}}`);
      parts.push(loremPara(i, j));
      parts.push(
        String.raw`\begin{equation}` +
          `\n  m_{${i},${j}}(t) = \\int_0^t e^{-\\lambda_${j}(t-s)} \\langle a_s, w \\rangle\\,ds + \\sum_{k=1}^{${j + 2}} \\alpha_k \\,\\mathbb{E}[\\Delta X_{t_k}].\n` +
          String.raw`\end{equation}`
      );
      parts.push(
        String.raw`\begin{equation*}` +
          `\n  \\Sigma_${i} = \\begin{pmatrix} 1 & \\rho_${j} & 0 \\\\ \\rho_${j} & \\sigma^2_${j} & \\eta \\\\ 0 & \\eta & \\tau_${i} \\end{pmatrix}, \\quad \\lambda_{\\max}(\\Sigma_${i}) \\le ${i + j}.\n` +
          String.raw`\end{equation*}`
      );
    }
    parts.push(String.raw`\begin{table}[h]`);
    parts.push(String.raw`\centering`);
    parts.push(`\\caption{Diagnostics for block ${i} (reference run).}`);
    parts.push(String.raw`\begin{tabular}{lrrrr}`);
    parts.push(String.raw`\toprule`);
    parts.push(String.raw`Configuration & Drift & Volatility & Error & Score \\`);
    parts.push(String.raw`\midrule`);
    for (let r = 1; r <= 6; r++) {
      parts.push(
        `Run ${i}.${r} & ${(0.1 * r + 0.01 * i).toFixed(3)} & ${(0.05 * r).toFixed(3)} & ${(0.002 * (i + r)).toFixed(4)} & ${(90 + r - 0.1 * i).toFixed(2)} \\\\`
      );
    }
    parts.push(String.raw`\bottomrule`);
    parts.push(String.raw`\end{tabular}`);
    parts.push(String.raw`\end{table}`);
    parts.push(`Cross-reference back to Section~\\ref{sec:b${Math.max(1, i - 1)}} and forward to Section~\\ref{sec:b${Math.min(SECTIONS, i + 1)}}.`);
    parts.push(String.raw`\newpage`);
  }
  parts.push(String.raw`\end{document}`);
  const filePath = join(outDir, "synthetic.tex");
  writeFileSync(filePath, parts.join("\n\n") + "\n", "utf8");
  return filePath;
}

// Demo fixture only: used when no paper is supplied via --tex / TEX_BENCH_FILE,
// so the harness runs end-to-end on a fresh clone. It is NOT a comparison basis.
if (import.meta.url === `file://${process.argv[1]}`) {
  const out = process.argv[2] || join(process.cwd(), "work", "synthetic");
  console.log(generateSyntheticLatex(join(out, "latex")));
}
