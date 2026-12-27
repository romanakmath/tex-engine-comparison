import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { ensureDir } from "./config.mjs";

const SECTIONS = 36; // ~1 page per section + title/TOC => ~38 pages across all 3 formats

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
    `This synthetic document provides a reproducible, domain-neutral benchmark for comparing `,
    `LaTeX engines (pdfTeX, XeTeX, LuaTeX, Tectonic, Siglum WASM) against alternative `,
    `typesetting systems (ConTeXt MkXL on LuaMetaTeX, Typst). Each section contains prose, `,
    `display equations, matrices, and a structured table.`,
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

export function generateSyntheticContext(outDir) {
  ensureDir(outDir);
  const parts = [
    String.raw`\setuppapersize[A4]`,
    String.raw`\setuplayout[backspace=2.2cm, width=middle, topspace=2.2cm, height=middle, header=0pt, headerdistance=0pt, footer=18pt, footerdistance=12pt]`,
    String.raw`\setupwhitespace[small]`,
    String.raw`\setuphead[section][after={\blank[small]}]`,
    String.raw`\setuphead[subsection][before={\blank[small]}, after={\blank[none]}]`,
    String.raw`\setupformulas[spacebefore=small, spaceafter=small]`,
    String.raw`\setupbodyfont[modern,10pt]`,
    String.raw`\setupinteraction[state=start]`,
    String.raw`\starttext`,
    String.raw`\startalignment[middle]`,
    String.raw`{\tfd Synthetic Typesetting Benchmark (36-Page Math \& Tables)}\blank[medium]`,
    String.raw`{\tfa Benchmark Harness --- Synthetic Fixture}`,
    String.raw`\stopalignment`,
    String.raw`\blank[big]`,
    `This synthetic document provides a reproducible, domain-neutral benchmark for comparing `,
    `ConTeXt MkXL (LuaMetaTeX) against LaTeX engines and Typst. Each section contains prose, `,
    `display equations, matrices, and a structured table.`,
    String.raw`\completecontent`,
    String.raw`\page`,
  ];

  for (let i = 1; i <= SECTIONS; i++) {
    parts.push(`\\startsection[reference=sec:b${i},title={Analysis Block ${i}}]`);
    for (let j = 1; j <= 3; j++) {
      parts.push(`\\startsubsection[title={Sub-model ${i}.${j}}]`);
      parts.push(loremPara(i, j).replace(/Table~/g, "Table "));
      parts.push(
        `\\placeformula\\startformula\n  m_{${i},${j}}(t) = \\int_0^t e^{-\\lambda_${j}(t-s)} \\langle a_s, w \\rangle\\,ds + \\sum_{k=1}^{${j + 2}} \\alpha_k \\,{\\Bbb E}[\\Delta X_{t_k}].\n\\stopformula`
      );
      parts.push(
        `\\startformula\n  \\Sigma_${i} = \\startmatrix[left={\\left(\\,},right={\\,\\right)}] \\NC 1 \\NC \\rho_${j} \\NC 0 \\NR \\NC \\rho_${j} \\NC \\sigma^2_${j} \\NC \\eta \\NR \\NC 0 \\NC \\eta \\NC \\tau_${i} \\NR \\stopmatrix, \\quad \\lambda_{\\max}(\\Sigma_${i}) \\le ${i + j}.\n\\stopformula`
      );
      parts.push(`\\stopsubsection`);
    }
    parts.push(`\\placetable[here][tab:b${i}]{Diagnostics for block ${i} (reference run).}{`);
    parts.push(`\\bTABLE[frame=off,option=stretch]`);
    parts.push(`\\bTR[topframe=on,bottomframe=on] \\bTH Configuration \\eTH \\bTH Drift \\eTH \\bTH Volatility \\eTH \\bTH Error \\eTH \\bTH Score \\eTH \\eTR`);
    for (let r = 1; r <= 6; r++) {
      const bf = r === 6 ? "[bottomframe=on]" : "";
      parts.push(
        `\\bTR${bf} \\bTD Run ${i}.${r} \\eTD \\bTD ${(0.1 * r + 0.01 * i).toFixed(3)} \\eTD \\bTD ${(0.05 * r).toFixed(3)} \\eTD \\bTD ${(0.002 * (i + r)).toFixed(4)} \\eTD \\bTD ${(90 + r - 0.1 * i).toFixed(2)} \\eTD \\eTR`
      );
    }
    parts.push(`\\eTABLE}`);
    parts.push(`Cross-reference back to Section \\in[sec:b${Math.max(1, i - 1)}] and forward to Section \\in[sec:b${Math.min(SECTIONS, i + 1)}].`);
    parts.push(`\\stopsection`);
    parts.push(`\\page`);
  }
  parts.push(String.raw`\stoptext`);
  const filePath = join(outDir, "synthetic.tex");
  writeFileSync(filePath, parts.join("\n\n") + "\n", "utf8");
  return filePath;
}

export function generateSyntheticTypst(outDir) {
  ensureDir(outDir);
  const parts = [
    `#set page(paper: "a4", margin: 2.2cm)`,
    `#set text(size: 10pt)`,
    `#set math.equation(numbering: "(1)")`,
    `#set heading(numbering: "1.1")`,
    `#align(center)[`,
    `  #text(size: 17pt, weight: "bold")[Synthetic Typesetting Benchmark (36-Page Math & Tables)]`,
    `  #v(0.4em)`,
    `  Benchmark Harness — Synthetic Fixture`,
    `]`,
    `This synthetic document provides a reproducible, domain-neutral benchmark for comparing Typst against LaTeX engines and ConTeXt MkXL (LuaMetaTeX). Each section contains prose, display equations, matrices, and a structured table.`,
    `#outline()`,
    `#pagebreak()`,
  ];

  for (let i = 1; i <= SECTIONS; i++) {
    parts.push(`= Analysis Block ${i} <sec-b${i}>`);
    for (let j = 1; j <= 3; j++) {
      parts.push(`== Sub-model ${i}.${j}`);
      parts.push(loremPara(i, j).replace(/~/g, " "));
      parts.push(
        `$ m_(${i},${j})(t) = integral_0^t e^(-lambda_${j}(t - s)) chevron.l a_s, w chevron.r dif s + sum_(k=1)^${j + 2} alpha_k EE[Delta X_(t_k)]. $`
      );
      parts.push(
        `$ Sigma_${i} = mat(1, rho_${j}, 0; rho_${j}, sigma^2_${j}, eta; 0, eta, tau_${i}), quad lambda_max(Sigma_${i}) <= ${i + j}. $`
      );
    }
    parts.push(`#figure(`);
    parts.push(`  table(columns: 5, stroke: none, table.hline(),`);
    parts.push(`    [*Configuration*], [*Drift*], [*Volatility*], [*Error*], [*Score*], table.hline(),`);
    for (let r = 1; r <= 6; r++) {
      parts.push(
        `    [Run ${i}.${r}], [${(0.1 * r + 0.01 * i).toFixed(3)}], [${(0.05 * r).toFixed(3)}], [${(0.002 * (i + r)).toFixed(4)}], [${(90 + r - 0.1 * i).toFixed(2)}],`
      );
    }
    parts.push(`    table.hline()),`);
    parts.push(`  caption: [Diagnostics for block ${i} (reference run).],`);
    parts.push(`)`);
    parts.push(`Cross-reference back to @sec-b${Math.max(1, i - 1)} and forward to @sec-b${Math.min(SECTIONS, i + 1)}.`);
    parts.push(`#pagebreak()`);
  }
  const filePath = join(outDir, "synthetic.typ");
  writeFileSync(filePath, parts.join("\n\n") + "\n", "utf8");
  return filePath;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const out = process.argv[2] || join(process.cwd(), "work", "synthetic");
  const tex = generateSyntheticLatex(join(out, "latex"));
  const ctx = generateSyntheticContext(join(out, "context"));
  const typ = generateSyntheticTypst(join(out, "typst"));
  console.log({ tex, ctx, typ });
}
