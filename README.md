# tex-engine-comparison

Benchmark of every engine that can compile a real LaTeX paper, answering one practical question:
how fast can an edit → compile → preview loop be, and which shortcuts are safe to use?

## Benchmark target

- **Paper:** a 38-page working draft of the paper in
  [`romanakmath/philosophical-movements`](https://github.com/romanakmath/philosophical-movements)
  (main file `Arxiv-main-scripts/phil_movements_draft5.tex`, ~1,500 lines). The paper itself is not
  part of this repository; it is passed in at runtime with `TEX_BENCH_FILE`.
- **What makes it a realistic load:** 3 TikZ/pgfplots figures (5 axes), ~30 lines with citations and
  a BibTeX bibliography, two local `.sty` files, and the `bbm` + Times fonts.
- **Which version:** the 38-page draft is a local working copy that was 3 commits ahead of the
  published `main` branch (plus uncommitted edits) when the benchmark ran (Dec 2026). The published
  `main` at that time (`c8b3323`) is a shorter 16-page draft; it takes 2.0 s for the same single
  `pdflatex` run, because the preamble, not the page count, dominates the run time.
- **Pages per engine (38-page draft):** 38 with `pdflatex`, `xelatex`, `tectonic` and Siglum; 39 with
  `lualatex`; 35 through the DVI pipeline.

## Findings in plain words

**1. The engine hardly matters.** Every stock LaTeX engine needs about 2 seconds for one run
through the paper. Nothing else is worth switching to: browser LaTeX (Siglum) is 2–4× slower and
needs font workarounds, Tectonic is fast but needs a font change in the paper and its timings swing
widely, and ConTeXt, Typst and HiTeX cannot process the file at all.

| What you do | Command | Time |
|---|---|---|
| Save the file | `pdflatex -synctex=1` (one run) | ~2.3 s |
| Full build (bibliography, cross-references) | `latexmk -pdf` | ~10 s cold |

**2. The 1-second numbers are real, but not recommended.** `mylatexformat` (precompiled preamble)
plus `\tikzexternalize` (figures rendered once to PDF) bring one run down to 1.0 s. They were
measured on a copy of the paper with six lines removed, and both can make a preview show **old**
content without any error. That is called *silent staleness* below, and it means:

- `mylatexformat` freezes everything above `\begin{document}` and skips it on later runs. Change the
  date, save, compile: no error, and the PDF still shows the old date.
- `\tikzexternalize` pastes in the figure PDFs from the last render. Change a plot without
  `-shell-escape`: no error, and the PDF still shows the old plot.

Details and measurements are in the *Catches* section. `mylatexformat` is the one shortcut worth
adding later, and only with an automatic rebuild whenever the preamble changes (~1.5 s per run).

**3. One engine gets under 2 s with the paper untouched — at a price.** PhiTeX, an incremental
pdfTeX, rebuilds an edit in 1.0 s from a fresh process and in ~30 ms while its watch is running,
and its output is pdfTeX's. The watch holds ~700 MB of RAM and the project is three months old.
Details in the *PhiTeX* section; the decision for a live-preview tool is still open.

## Scope: engines that compile LaTeX `.tex`

| Included | Why |
|---|---|
| `pdflatex` (pdfTeX), `xelatex` (XeTeX), `lualatex` (LuaHBTeX) | The three stock LaTeX engines (TeX Live 2025) |
| `latex` + `dvipdfmx` | DVI pipeline of pdfTeX |
| `latexmk` | Build driver around the engines (bibtex + reruns) |
| `tectonic` | XeTeX-based, self-contained bundle, auto-multipass |
| `@siglum/engine` (WASM pdfTeX/XeTeX) | Browser-only compilation (TeX Live 2026 build) |
| `phitex` (PhiTeX 1.0.5) | Incremental TeX engine in Rust with an embedded pdfTeX (TeX Live 2026): rebuilds only what an edit affects |
| `hilatex` (HiTeX) | Probed and **excluded** — see below |

| Excluded | Why |
|---|---|
| **ConTeXt MkXL** (LuaMetaTeX) | Not a LaTeX engine. ConTeXt is an independent TeX macro package with its own syntax; it cannot read a LaTeX document (the paper fails with `unknown label set 'tags'` after 4.9 s). Same math mode, different everything else. |
| **Typst** | Not TeX at all; would require rewriting the paper. |
| **HiTeX** (`hilatex`) | Two reasons: (1) it outputs HINT (for the `hint` viewer), not PDF, so it cannot drive a PDF preview; (2) it cannot even load this paper's preamble: TeX-in-C has a **fixed 45,000-entry hash table** for multi-letter control-sequence names, which overflows while loading the TikZ `arrows` library (`pgfcorearrows.code.tex` l.1167, `\pgfdeclarearrow`), before `\begin{document}`. The limit is compile-time: `hash_extra`, `hash_size` and `main_memory` environment overrides were tested and have no effect. pdfTeX avoids this with `hash_extra = 600000` from `texmf.cnf`; XeTeX/LuaTeX grow the hash dynamically. |

A small generated LaTeX document remains in the repo only as a **demo fixture** so the harness runs
end-to-end on a fresh clone without a private paper. It is not a comparison basis and no synthetic
results are published.

## Test environment

- **Machine:** Apple M4 Pro (14 cores, 24 GB RAM), macOS 27.0.1, arm64, Node v24.19.0
- **Native tools (TeX Live 2025):** `pdflatex` pdfTeX 3.141592653-2.6-1.40.27 · `xelatex` XeTeX
  3.141592653-2.6-0.999997 · `lualatex` LuaHBTeX 1.21.0 · `latexmk` 4.86a · `hilatex` 2.1 ·
  `tectonic` 0.17.0 (Homebrew)
- **WASM:** `@siglum/engine` 0.2.2 (runtime `tl2026-0cc2592f50103429`), headless Microsoft Edge
  159.0.4402.72
- **PhiTeX:** 1.0.5 (engine `fa150f114d89af08`, release tl2026.9, AGPL-3.0), run from a scratch
  binary, not installed. Its rows were measured while a macOS update was downloading in the
  background (load average 4–6), so they are upper bounds.
- Multi-run native timings: median and min–max across 3 warm runs after a body edit; cold runs 1 run.

## Results: 38-page real-world math paper

Raw JSON: [`results/native.json`](results/native.json), [`results/siglum.json`](results/siglum.json),
[`results/siglum-compat.json`](results/siglum-compat.json), [`results/phitex.json`](results/phitex.json).

Diagnostics (`pdflatex`): the preamble alone costs **1.74 s** of the 2.3 s pass; `mylatexformat`
dump builds in 1.06 s (8.4 MB); first `\tikzexternalize` pass takes 7.08 s for 3 figures.

### Native engines

| Engine / Mode | Median | Min–Max | Pages | Status | Note |
|---|---:|---:|---:|---|---|
| `pdflatex` + `mylatexformat` + `\tikzexternalize` | **1.02 s** | 1.00–1.14 s | 38 | ok | 3 cached TikZ PDFs; see *Catches* below |
| `tectonic --reruns 0` (`bbm -> dsfont`, 1 pass) | 1.28 s | 1.26–1.31 s | 38 | ok | Fastest option with an unmodified preamble workflow |
| `pdflatex` + `mylatexformat` | 1.49 s | 1.47–1.51 s | 38 | ok | Precompiled preamble (8.4 MB `.fmt`) |
| `pdflatex` + `\tikzexternalize` | 1.69 s | 1.64–1.70 s | 38 | ok | 3 cached TikZ PDFs |
| `xelatex` (1 pass, warm `.aux`) | 1.87 s | 1.74–2.12 s | 38 | ok | `-no-pdf` 1.65 s + `xdvipdfmx` 0.29 s |
| `pdflatex -draftmode` (no PDF write) | 2.25 s | 2.05–2.28 s | — | ok | Writing the PDF is free |
| `pdflatex -synctex=1` (1 pass, hot path) | 2.31 s | 2.22–2.56 s | 38 | ok | Plain `pdflatex`: 2.39 s (2.18–2.52 s), 654 KB PDF |
| `lualatex` (1 pass, warm `.aux`) | 2.34 s | 2.18–2.41 s | 39 | ok | |
| `pdflatex -output-directory` | 2.49 s | 2.41–2.71 s | — | ok | Keeps the source directory clean |
| `latexmk -pdf` WARM body edit | 2.46 s | 2.46–2.69 s | 38 | ok | 1 pass + Perl overhead; no-op: 0.07 s |
| `latex` + `dvipdfmx` (DVI, 1 pass) | 2.65 s | 1 run | 35 | ok | Layout differs in DVI mode |
| `latexmk -lualatex` WARM body edit | 2.89 s | 2.84–2.94 s | 39 | ok | |
| `tectonic` WARM body edit (`bbm -> dsfont`, auto) | 3.12 s | 2.41–12.55 s | 38 | ok | Auto-multipass; high variance |
| `latexmk -xelatex` WARM body edit | 3.16 s | 2.38–3.94 s | 38 | ok | |
| `tectonic` COLD (`bbm -> dsfont`, cached bundle) | 4.65 s | 1 run | 38 | ok | |
| `tectonic` (unmodified source) | 7.73 s | 1 run | — | fail | `xdvipdfmx`: no `.vf`/physical font for `bbm10` |
| `latexmk -pdf` COLD (full bibtex + reruns) | 10.21 s | 1 run | 38 | ok | Explicit full build only |
| `hilatex` (HiTeX / HINT) | 0.48 s | 1 run | — | fail | `TeX capacity exceeded [hash size=45000]` |

### Siglum WASM (`@siglum/engine` 0.2.2)

Per-step transfer bytes read `0 MB` because `packages.siglum.org` omits `Timing-Allow-Origin`; total
download is measured via CDP.

| Document | Engine / Step | Time | Pages | Requests | Status |
|---|---|---:|---:|---:|---|
| unmodified paper | `pdflatex`, COLD | 30.06 s | — | 41 | fail: `T1/ptm/m/n/10=ptmr8t not loadable` (LW35 Times metrics not in default runtime) |
| unmodified paper | `xelatex`, COLD | 20.93 s | — | 35 | fail: exit code 3 |
| compat (`--prefetch-lw35 --compat-dsfont`) | `pdflatex`, COLD multi-file | 30.31 s | 38 | 40 | ok (init 6.49 s, 31.9 MB CDP) |
| compat | `pdflatex`, WARM identical | 9.55 s | 38 | 6 | ok |
| compat | `pdflatex`, WARM body edit | 9.08 s / 8.98 s | 38 | 6 | ok (73 console errors) |
| compat | `pdflatex`, single-file inlined COLD | 6.22 s | 38 | 6 | ok |
| compat | `pdflatex`, `generateFormat()` | 1.44 s | — | — | ok |
| compat | `pdflatex`, WARM body edit after format | 5.55 s | 38 | 6 | ok |

Even warm Siglum runs on this paper keep issuing network requests (6 per compile), i.e. the WASM
package layer does not fully settle on a document with this preamble.

### PhiTeX (incremental engine, 1.0.5)

Same paper, same body edit, unmodified source. `build` is one process per run; a *session* keeps a
watch process that holds the document graph in memory and rebuilds as files change.

| Engine / Mode | Median | Min–Max | Pages | Status | Note |
|---|---:|---:|---:|---|---|
| `phitex session` WARM body edit (edit → `session wait`) | **0.02 s** | 0.02–0.05 s | 38 | ok | Engine itself: 6 ms; watch process: 739 MB resident |
| `phitex build WARM body edit (`-j14`) | 0.80 s | 0.80–0.85 s | 38 | ok | Threads on (experimental); engine 495 ms |
| `phitex build` no-op (no edit, warm cache) | 0.47 s | 0.46–0.97 s | 38 | ok | Engine: 410 ms to load the 76 MB graph, 0 nodes run |
| `phitex build` WARM body edit (incremental) | 1.04 s | 1.03–1.04 s | 38 | ok | Engine: 737 ms, 77 of 1,252 nodes |
| `phitex session start` (first build in) | 6.40 s | 1 run | 38 | ok | Fresh path: loads graph + 1 pass |
| `phitex build COLD` (empty cache, auto-multipass) | 9.75 s | 1 run | 38 | ok | 4 rounds (like `latexmk -pdf`: 10.21 s); cache 104 MB; peak 681 MB |
| `phitex build COLD` (`-j14`) | 9.59 s | 1 run | 38 | ok | Peak 1,504 MB; threads barely help here |

- **The 2-second floor is broken without touching the paper:** 1.0 s per `build` on an edit (vs
  2.3 s `pdflatex`, 2.5 s `latexmk`), no format, no `\tikzexternalize`, no source changes.
- **In a live session an edit is on the page in ~30 ms.** That is the number a live preview would
  use. The price is memory: the watch holds **~700 MB** (a `pdflatex` run peaks at 70 MB), and the
  cold build peaks at 680 MB (1.5 GB with threads).
- **Threads are not worth it on this paper:** 9.8 → 9.6 s cold, 1.04 → 0.80 s warm, at twice the
  memory. The output is identical at 1 and 14 threads (time stamp aside), as promised.
- **Output is pdfTeX's.** PhiTeX embeds pdfTeX 1.40.29 (TeX Live 2026); this Mac has 1.40.27 (TeX
  Live 2025). All 121 content streams decompress to the same bytes as the local `pdflatex` output;
  only the time stamp/ID and the metadata banner with the engine version differ (670,312 vs
  670,317 bytes on the Dec 28 working copy; 38 pages; same 4 warnings).
- **Limits:** needs a TeX Live on the machine (or `--shelf` to fetch packages), never runs
  `\write18` (`shell-escape` is off by default), no LuaLaTeX, AGPL-3.0. Project started Oct 2026,
  one author, 38 open issues, nightly builds; v1.0.5 is the release measured here.
- **What else it ships** (relevant for an editor, not benchmarked): `phitex watch` serves a viewer on
  `127.0.0.1` (click-to-source, diff/blame on the pages, notes); every session opens an **LSP** port
  for editors (buffers, problems, cursor); `session png --changed / --at FILE:LINE / --label` renders
  a page, a source line's output or a labelled figure as PNG (61 ms for one changed page at 150 dpi);
  `session where` maps a source line to its box on the page (27 ms); a review mode (`propose`,
  `notes`, `changes`) for agent edits.

## The fastest setup and its catches: `pdflatex` + `mylatexformat` + `\tikzexternalize`

Everything below was verified directly on the paper (scratch copies, TeX Live 2025, this Mac).

### Methodology note on the `\tikzexternalize` rows

The paper itself opts **out** of externalization: `auxiliary.sty` loads
`\usetikzlibrary{external}` and `\tikzexternalize[prefix=tikz/]`, but all three `tikzpicture`s
(5 pgfplots axes) are wrapped in `\tikzexternaldisable … \tikzexternalenable`. The benchmark rows
were therefore measured on a copy with those wrappers removed, `-shell-escape` enabled, a `tikz/`
directory present and `/Library/TeX/texbin` on `PATH`. The gains do **not** apply to the file as it
stands today.

### `\tikzexternalize` catches

1. **A changed figure is silently stale without `-shell-escape`.** TeX Live's default is
   *restricted* shell escape; TikZ then logs the system call as `disabled (restricted)`, raises no
   error, and includes the **old** PDF (verified: edited axis title, 1.42 s, 0 errors, output still
   showed the previous title). For a live preview this is the worst failure mode: you edit a plot and
   nothing changes.
2. **The sub-job needs a working `PATH`.** TikZ shells out to a bare `pdflatex`; if
   `/Library/TeX/texbin` is not on `PATH` of the compiling process, every figure errors with
   `system call … did NOT result in a usable output file` and is typeset inline instead.
3. **Cost distribution flips.** With cached figures a text edit costs **1.47 s**; a figure edit costs
   **2.97 s** (one sub-job of ~1.5 s + the main pass); the first run costs **5.78 s** (3 sub-jobs).
   Unchanged figures need no shell escape at all (1.47 s, 0 errors).
4. **File churn.** 4 files per figure in `tikz/` (`.pdf`, `.log`, `.md5`, `.dpth` → 12 files here), and
   the `tikz/` directory must exist. arXiv compiles without shell escape, so the figure PDFs have to be
   uploaded (or the `\tikzexternaldisable` wrappers kept for the submission copy).
5. **Format interaction.** `\tikzexternalize` + `mylatexformat` only works when the format is dumped
   with `-jobname=<main file name>`; TikZ's sub-jobs run `\def\tikzexternalrealjob{<job>}\input{<job>}`.
   Dumping under a different jobname fails with `! Emergency stop` and produces 0 cached figures.

### `mylatexformat` catches

1. **The whole preamble is skipped on format load — silently.** With `&paper` loaded, the log says
   `(mylatexformat) Info: start reading document … on input line 31 (\begin{document})` and everything
   before `\begin{document}` is ignored. Verified with a stale format: an edited macro in
   `auxiliary.sty` kept its **old** value, a newly added `\usepackage{multirow}` was **not loaded**, and
   an edited `\date{…}` did **not** appear in the PDF — all with **0 errors**. In this paper
   `\title`, `\author`, `\date` and `geometry` live in the preamble, so any of those edits is
   invisible until the format is rebuilt.
2. **Rebuild is cheap but must be triggered.** `pdflatex -ini -jobname=paper '&pdflatex' mylatexformat.ltx paper.tex`
   takes 0.98 s; afterwards all pending preamble edits apply at once. A compile wrapper has to detect
   preamble changes (hash of everything up to `\begin{document}` plus the `.sty`/`.cls` files) and
   rebuild automatically — and also after any TeX Live update, since a `.fmt` is tied to the engine
   binary (standard TeX behaviour, not re-tested here).
3. **Numbers with the format:** body-only edit with `-synctex=1` 1.45 s (vs 2.3 s without).

### Practical consequences for a live-preview loop

- Simplest robust hot path: `pdflatex -synctex=1` (1 pass) on save/debounce (**2.3 s**), `latexmk -pdf`
  (**10.2 s** cold) only on explicit request. No source changes, no staleness.
- The 1.0 s setup is real but buys its speed with two silent-staleness hazards; it needs (a) the
  `\tikzexternaldisable` wrappers removed from the paper, (b) `-shell-escape` on every compile with
  `PATH` including `texbin`, (c) an automatic format rebuild on preamble change, and (d) a separate
  submission story for arXiv.
- `tectonic --reruns 0` (1.28 s) is nearly as fast with no format and no externalization, but needs
  `bbm -> dsfont` (its `xdvipdfmx` pipeline has no `.vf` for the bitmap `bbm10`) and its automatic
  multipass varies from 2.4 s to 12.5 s on a body edit.
- PhiTeX is the one engine here that gets under 2 s with the paper untouched: 1.0 s per `build`,
  ~30 ms in a live session, pdfTeX output — for ~700 MB of resident memory and a young engine.
  Decision for the live-preview tool: **pending** (see the PhiTeX section).

## Usage

```bash
npm install

# Get the paper (it is not part of this repo)
git clone https://github.com/romanakmath/philosophical-movements.git ../philosophical-movements

# Native engines + optimizations (the harness stages a scratch copy; the clone stays untouched).
# Without TEX_BENCH_FILE it runs on the demo fixture.
TEX_BENCH_FILE=../philosophical-movements/Arxiv-main-scripts/phil_movements_draft5.tex npm run bench:native -- --runs 3

# Siglum WASM (needs a local Chrome/Edge/Brave; override with CHROME_PATH)
TEX_BENCH_FILE=../philosophical-movements/Arxiv-main-scripts/phil_movements_draft5.tex npm run bench:siglum -- --engines pdflatex --mode both --runs 2 --prefetch-lw35 --compat-dsfont

# PhiTeX (binary via --phitex or PHITEX_BIN; cache and sessions go to work/, never ~/.cache)
PHITEX_BIN=/path/to/phitex TEX_BENCH_FILE=../philosophical-movements/Arxiv-main-scripts/phil_movements_draft5.tex npm run bench:phitex -- --runs 3

# Everything (PhiTeX only when its binary is found), writes results/latest.json
TEX_BENCH_FILE=../philosophical-movements/Arxiv-main-scripts/phil_movements_draft5.tex npm run bench:all
```

Only the harness scripts and sanitized JSON results are committed; scratch directories, PDFs and
LaTeX intermediates are gitignored.
