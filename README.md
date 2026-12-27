# tex-engine-comparison

Reproducible benchmark harness comparing native TeX/LaTeX engines, browser-hosted WASM TeX (`@siglum/engine`), **ConTeXt MkXL**, and **Typst** across:

1. A real-world **38-page math paper** (local `.sty` files, BibTeX bibliography, 3 TikZ/pgfplots figures, `bbm`, Times/LW35 fonts) — passed in at runtime via `TEX_BENCH_FILE` (not committed here).
2. A **matched 40-page synthetic document** (prose, display equations, matrices, tables, cross-references) generated in native **LaTeX**, **ConTeXt MkXL**, and **Typst** syntax so all systems compile equivalent content to the exact same page count (40 pp).

## Test environment

- **Machine:** Apple M4 Pro (14 cores, 24 GB RAM), macOS 27.0.1, arm64, Node v24.19.0
- **Native tools:**
  - `pdflatex`: pdfTeX 3.141592653-2.6-1.40.27 (TeX Live 2025)
  - `xelatex`: XeTeX 3.141592653-2.6-0.999997 (TeX Live 2025)
  - `lualatex`: LuaHBTeX 1.21.0 (TeX Live 2025)
  - `latexmk`: 4.86a
  - `tectonic`: 0.17.0
  - `hilatex`: HiTeX 3.141592653-2.6-2.1 (TeX Live 2025)
  - `context`: ConTeXt MkXL `2025.02.28 18:12` (LuaMetaTeX)
  - `typst`: 0.15.1
- **WASM:** `@siglum/engine` 0.2.2 (runtime `tl2026-0cc2592f50103429`), headless Microsoft Edge 159.0.4402.72

All multi-run native timings report median and min–max across 3 warm runs (after a body edit where applicable).

## Results: 38-page real-world math paper

Raw JSON: [`results/native.json`](results/native.json), [`results/siglum.json`](results/siglum.json), [`results/siglum-compat.json`](results/siglum-compat.json).

Diagnostics (native `pdflatex`): preamble-only load takes **1.74 s**; `mylatexformat` dump builds in **1.06 s** (8.4 MB); `\tikzexternalize` cold pass takes **7.08 s** (3 cached PDFs); Tectonic prime compile fails on `bbm` (details below).

### Native engines & optimizations

| Engine / Mode | Median | Min–Max | Pages | Status | Note |
|---|---:|---:|---:|---|---|
| `pdflatex` (1 pass, warm `.aux`) | 2.39 s | 2.18–2.52 s | 38 | ok | 654 KB PDF |
| `pdflatex -synctex=1` (1 pass, hot path) | 2.31 s | 2.22–2.56 s | 38 | ok | Recommended simple hot path |
| `pdflatex -draftmode` (no PDF write) | 2.25 s | 2.05–2.28 s | — | ok | PDF output barely affects runtime |
| `pdflatex -output-directory` | 2.49 s | 2.41–2.71 s | — | ok | Keeps source directory clean |
| `pdflatex` + `\tikzexternalize` | 1.69 s | 1.64–1.70 s | 38 | ok | 3 cached TikZ PDFs |
| `pdflatex` + `mylatexformat` | 1.49 s | 1.47–1.51 s | 38 | ok | Precompiled preamble (8.4 MB `.fmt`) |
| `pdflatex` + `mylatexformat` + `\tikzexternalize` | **1.02 s** | 1.00–1.14 s | 38 | ok | **2.3x faster** than plain `pdflatex` |
| `xelatex` (1 pass, warm `.aux`) | 1.87 s | 1.74–2.12 s | 38 | ok | 355 KB PDF |
| `xelatex -no-pdf` (`.xdv` only) | 1.65 s | 1.64–1.69 s | 38 | ok | |
| `xdvipdfmx` (`.xdv` -> `.pdf`) | 0.29 s | 0.29–0.29 s | — | ok | |
| `lualatex` (1 pass, warm `.aux`) | 2.34 s | 2.18–2.41 s | 39 | ok | 676 KB PDF |
| `latex` + `dvipdfmx` (DVI, 1 pass) | 2.65 s | 1 run | 35 | ok | Layout differs in DVI mode |
| `latexmk -pdf` COLD (full bibtex + reruns) | 10.21 s | 1 run | 38 | ok | Explicit full build |
| `latexmk -pdf` no-op (no edit) | 0.07 s | 1 run | — | ok | |
| `latexmk -pdf` WARM body edit | 2.46 s | 2.46–2.69 s | 38 | ok | 1 pass + Perl overhead |
| `latexmk -xelatex` WARM body edit | 3.16 s | 2.38–3.94 s | 38 | ok | |
| `latexmk -lualatex` WARM body edit | 2.89 s | 2.84–2.94 s | 39 | ok | |
| `tectonic` (unmodified source) | 7.73 s | 1 run | — | fail | `xdvipdfmx`: no `.vf`/physical font for `bbm` |
| `tectonic` COLD (`bbm -> dsfont` compat) | 4.65 s | 1 run | 38 | ok | Cached bundle, Type 1 `\mathds` |
| `tectonic --reruns 0` (`bbm -> dsfont`, 1 pass) | **1.28 s** | 1.26–1.31 s | 38 | ok | Fastest unmodified-preamble 1-pass LaTeX |
| `tectonic` WARM body edit (`bbm -> dsfont`, auto) | 3.12 s | 2.41–12.55 s | 38 | ok | Auto-multipass |
| `hilatex` (HiTeX / HINT) | 0.48 s | 1 run | — | fail | `TeX capacity exceeded [hash size=45000]` |
| `context` MkXL (on raw `.tex`) | 4.94 s | 1 run | — | fail | Different macro format (not LaTeX) |

### Siglum WASM (`@siglum/engine` 0.2.2)

Per-step transfer bytes show `0 MB` in the browser Resource Timing API because `packages.siglum.org` responses omit `Timing-Allow-Origin`; total cross-origin download size is measured via CDP (`Network.loadingFinished`).

- **Unmodified paper** (`results/siglum.json`):
  - `pdflatex` (init 4.40 s): fails with `Font T1/ptm/m/n/10=ptmr8t at 10.0pt not loadable` (LW35 Times metrics not preloaded in default runtime).
  - `xelatex` (init 3.94 s): fails with `exit code 3`.
- **Compat paper** (`--prefetch-lw35 --compat-dsfont`, `results/siglum-compat.json`, `pdflatex`, init **6.49 s**, LW35 prefetch **1.69 s**, **31.9 MB** total CDP transfer):

| Step | Time | Pages | Requests | Status |
|---|---:|---:|---:|---|
| multi-file COLD (downloads packages) | 30.31 s | 38 | 40 | ok |
| multi-file WARM identical (worker alive) | 9.55 s | 38 | 6 | ok |
| multi-file WARM body edit #1 | 9.08 s | 38 | 6 | ok |
| multi-file WARM body edit #2 | 8.98 s | 38 | 6 | ok |
| single-file inlined COLD (no `additionalFiles`) | 6.22 s | 38 | 6 | ok |
| single-file `generateFormat()` (preamble cache) | 1.44 s | — | — | ok |
| single-file WARM body edit (post-format) | **5.55 s** | 38 | 6 | ok |

> Note: even warm runs on the real paper issued 6 network requests (`consoleErrorCount: 73`), likely retrying unresolved assets/fonts in the WASM package layer, whereas the clean synthetic document made 0 requests on warm runs.

## Results: matched 40-page synthetic benchmark

Raw JSON: [`results/alt.json`](results/alt.json), [`results/siglum-synthetic.json`](results/siglum-synthetic.json).

Every engine renders the equivalent 36-section math-and-tables document to **40 pages** (41 pp on Siglum edit probes where an extra line is appended after `\newpage`).

| System / Mode | Format | Engine | Median | Min–Max | Pages | PDF | Status |
|---|---|---|---:|---:|---:|---:|---|
| `typst compile` (warm, full rebuild) | Typst | Typst (Rust) | **0.24 s** | 0.18–0.55 s | 40 | 898 KB | ok |
| `typst compile` (cold) | Typst | Typst (Rust) | 1.62 s | 1 run | 40 | 898 KB | ok |
| `tectonic --reruns 0` (1 pass) | LaTeX | Tectonic (XeTeX) | **0.36 s** | 0.36–0.70 s | 40 | 146 KB | ok |
| `tectonic` (auto-multipass, warm) | LaTeX | Tectonic (XeTeX) | 0.68 s | 0.36–0.81 s | 40 | 146 KB | ok |
| `pdflatex` (1 pass, warm `.aux`) | LaTeX | pdfTeX | 0.51 s | 0.50–0.51 s | 40 | 264 KB | ok |
| `pdflatex` (1st pass, cold) | LaTeX | pdfTeX | 0.77 s | 1 run | 40 | 264 KB | ok |
| `xelatex` (1 pass, warm `.aux`) | LaTeX | XeTeX | 0.69 s | 0.64–0.86 s | 40 | 142 KB | ok |
| `lualatex` (1 pass, warm `.aux`) | LaTeX | LuaHBTeX | 1.24 s | 0.93–1.55 s | 40 | 237 KB | ok |
| `context` MkXL `--once` (1 pass, warm) | ConTeXt | LuaMetaTeX | 1.24 s | 1.22–1.31 s | 40 | 172 KB | ok |
| `context` MkXL (auto-multipass, warm) | ConTeXt | LuaMetaTeX | 1.32 s | 1.27–1.34 s | 40 | 172 KB | ok |
| `context` MkXL (cold, incl. format build) | ConTeXt | LuaMetaTeX | 8.33 s | 1 run | 40 | 172 KB | ok |
| Siglum `pdflatex` multi-file COLD | LaTeX | pdfTeX (WASM) | 3.79 s | 1 run | 40 | — | ok (init 3.78 s, 28.7 MB CDP) |
| Siglum `pdflatex` multi-file WARM identical | LaTeX | pdfTeX (WASM) | 1.05 s | 1 run | 40 | — | ok (0 req) |
| Siglum `pdflatex` multi-file WARM edit #1 | LaTeX | pdfTeX (WASM) | 2.22 s | 1 run | 41 | — | ok (0 req) |
| Siglum `pdflatex` multi-file WARM edit #2 | LaTeX | pdfTeX (WASM) | **0.43 s** | 1 run | 41 | — | ok (0 req) |
| Siglum `xelatex` multi-file COLD | LaTeX | XeTeX (WASM) | 11.18 s | 1 run | — | — | fail (`exit code 3`, 85.5 MB CDP) |

## Which engine does ConTeXt use?

ConTeXt does **not** use a LaTeX engine — it is an independent TeX macro package (sibling to LaTeX, not built on top of it), so existing `.tex` LaTeX documents do not compile under ConTeXt directly:

- **ConTeXt MkXL / LMTX** (current; tested here via TeX Live 2025) runs on **LuaMetaTeX**, a smaller, faster C successor to LuaTeX.
- Older **MkIV** ran on **LuaTeX**; legacy **MkII** ran on **pdfTeX** / **XeTeX**.

## Key takeaways

- **Best pragmatic LaTeX hot path:** raw `pdflatex -synctex=1` (1 pass) on save/debounce (~**2.3 s** on the 38-page paper; **0.51 s** on the synthetic doc), with full `latexmk -pdf` (**10.2 s** cold) only on explicit request.
- **Fastest native LaTeX edits without leaving pdfTeX:** precompiling the preamble with `mylatexformat` (**1.49 s**) and enabling `\tikzexternalize` (**1.69 s**) combine to **1.02 s** on the 38-page paper.
- **Tectonic** is fast (**1.28 s** 1-pass on the paper, **0.36 s** synthetic) once bitmap fonts (`bbm` -> `dsfont`) are replaced, since Tectonic's `xdvipdfmx` pipeline does not run `mktexpk`.
- **Siglum WASM** works impressively well on clean single/multi-file LaTeX (**0.43–1.05 s** warm on 40–41 pp synthetic after **3.8 s** init / **28.7 MB** download), and can compile the real 38-page paper (**5.55 s** post-`generateFormat()`), though complex preambles/fonts require extra setup (LW35 prefetch + `bbm -> dsfont`) and `xelatex` WASM failed in both tests (`exit code 3`, **85.5 MB** transfer).
- **Typst** is by far the fastest cold-to-warm full rebuild (**0.24 s** warm on 40 pp), followed by Tectonic and `pdflatex`; **ConTeXt MkXL** is comparable to `lualatex` (**1.24 s** warm 1-pass, **1.32 s** auto-multipass) with a clean single-distribution design, at the cost of leaving LaTeX compatibility behind.

## Usage

```bash
npm install

# Matched 40-page synthetic benchmark (LaTeX, Tectonic, ConTeXt MkXL, Typst)
npm run bench:alt

# Native engines + optimizations against your own .tex document (or synthetic if omitted)
TEX_BENCH_FILE=/path/to/paper.tex npm run bench:native -- --runs 3

# Siglum WASM benchmark (requires local Chrome, Edge, or Brave; override with CHROME_PATH)
npm run bench:siglum -- --synthetic --engines pdflatex,xelatex --mode both --runs 2
TEX_BENCH_FILE=/path/to/paper.tex npm run bench:siglum -- --engines pdflatex --mode both --runs 2 --prefetch-lw35 --compat-dsfont

# Run the full suite
TEX_BENCH_FILE=/path/to/paper.tex npm run bench:all
```

Generated build directories (`work/`), LaTeX intermediates, PDFs, and `node_modules/` are gitignored; only the harness scripts and sanitized JSON results are committed.
