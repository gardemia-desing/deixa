# Deixa

**Local-first macOS meeting copilot: no bot joins your call, zero cloud recording — grounded live answers from your own notes, Apple Vision OCR screenshots, tactical follow-up questions, and clean SVG diagrams you can screen-share mid-call.**

[![CI](https://github.com/paulopierrondi/deixa/actions/workflows/ci.yml/badge.svg)](https://github.com/paulopierrondi/deixa/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![macOS 15+ Apple Silicon](https://img.shields.io/badge/macOS-15%2B%20Apple%20Silicon-black.svg)](#installation)
[![Node 22+](https://img.shields.io/badge/Node.js-22%2B-339933.svg)](#option-c--build--run-from-source)

> *Português:* A **Deixa** transcreve sua call localmente (Whisper Large v3 Turbo), consulta suas notas/Obsidian sem mandar dados privados para a nuvem, lê prints por OCR offline e gera insights, perguntas táticas e diagramas SVG limpos para mostrar durante a reunião.

![Deixa 0.3.0 — 14-second walkthrough: local Whisper + Gemma 4 call overlay, offline Apple Vision OCR, secure dual-engine, and pure-SVG clean stage window](docs/media/deixa-demo.gif)

---

## Why Deixa?

Most AI meeting tools send an awkward bot into your Zoom/Meet/Teams call, upload your client conversations to third-party servers, and charge \$20–\$30/month for post-call summaries you only read after the meeting is already over.

**Deixa flips the model:**

| Capability | Cloud Meeting Bots | **Deixa (Open Source)** |
| --- | --- | --- |
| Joins your call as a visible bot | Yes | **Never** (macOS ScreenCaptureKit + mic) |
| Audio & transcript storage | Uploaded to vendor cloud | **RAM-only & ephemeral** (deleted when closed) |
| Local transcription | Cloud API | **Whisper Large v3 Turbo** on Apple Silicon |
| Confidential notes (`knowledge/confidencial/`) | Sent to SaaS | **Strictly local-only** (isolated index in code) |
| Help *during* the call | Mostly post-call summaries | **Live grounded answers, Radar, Conduzir & SVG visuals** |
| Mid-call screenshots & PDFs | Not supported | **Paste `⌘V` / drag-drop + offline Apple Vision OCR** |
| Shareable diagrams mid-call | Not supported | **Pure-SVG diagrams + dedicated clean macOS window** |
| Pricing | \$20–\$30 / user / month | **Free & MIT open source** |

---

## What Ships in v0.3.1

> **Maintenance highlights (`v0.3.1`):** explicit disk-persistence & retention disclosure for agent handoffs (`README.md`, `SECURITY.md`, and live preview UI), mod-11 CPF/CNPJ redaction in `src/egress-guard.js`, `deepseek-flash` low-latency preset (`reasoningEffort: 'none'`), Node 22 LTS + 26 test parity, and native macOS **About / GitHub / Report Issue** menu actions.

### 1. Secure Dual-Engine (`Local Gemma 4` default + `DeepSeek` opt-in for public calls)
- Every session starts **100% local** using `gemma4:12b-it-qat` on a dedicated Ollama lane (`127.0.0.1:11435`) with full access to your local notes and `knowledge/confidencial/`.
- Need faster/deeper strategic synthesis on a **non-sensitive public call**? Click **Motor: Local** to opt into **DeepSeek (`deepseek-flash`)** for that single session:
  - `knowledge/confidencial/` is automatically isolated in a separate index (zero confidential snippets ever leave your Mac).
  - Spoken or pasted credentials are redacted automatically (`src/egress-guard.js`).
  - Custom local blocklist (`sensitive-guard.txt`) or any API timeout/401/429 fails over transparently to Local with honest badges (`Local (protegido)` / `Local (reserva)`).
  - Auto-resets to **Local** the moment capture stops.
  - Optional DeepSeek API key lives in **macOS Keychain** (`Deixa → Chave DeepSeek (Keychain)…`), never plaintext config.

### 2. Editable, Calibrated Radar + Live Steering (`Conduzir`)
- Set meeting **Theme**, **Goal**, and **Mode** (`Reunião` / `Cliente` / `Estudo`) directly inside the Radar.
- **Cold-start calibration:** instead of emitting shallow generic insights when context is sparse, the readiness pill (`Sem contexto` → `Parcial` → `Calibrado`) asks a non-blocking 1-click question to sharpen focus.
- **Full Radar control:** add, pin (`★`), resolve (`✓`), or dismiss (`×`) topics, decisions, commitments, open questions, risks, and live signals — dismissed items never reappear in future cycles.
- **Conduzir (Steering):** live tactical pulse, one surgical deepening question, one blind-spot question, and a bridge line anchored to the other side's own words.

### 3. Anchored Screenshots & Files with Offline Apple Vision OCR
- Paste a screenshot with `⌘V`, drag-and-drop onto the transcript (or onto a specific utterance), or click **+ Anexar** (`PNG`, `JPEG`, `WebP`, `PDF`, `MD`, `TXT`, `CSV`, `JSON`).
- Kept strictly in RAM (40 MB / 24 items cap) and extracted offline via Apple's native **Vision OCR** (PT-BR/EN) and **PDFKit** (`macos/ExtractTool.swift`).

### 4. Interactive Transcript Selection, 1-Click Actions & `⌘K` Search
- Click (`Shift+Click` for ranges) utterances and attachments, or highlight any phrase to trigger **Insight**, **Responder**, **Rebater objeção**, **Diagrama**, **Cartão**, **Pedir…**, or **Mandar para Agente** (Claude Code, Codex, or Antigravity with explicit egress preview).
- Unified `⌘K` search across Transcript, Answers, and Radar, speaker/attachment filter pills, and `+mm:ss` jump links.

### 5. Instant Pure-SVG Visuals & Clean Screen-Share Window
- Generate **Flowcharts**, **Sequence Diagrams**, **Comparison Tables**, **2×2 Matrices**, and **Phase Timelines** in zero-dependency pure SVG (strict XML escaping, dark & light themes from `DESIGN.md`).
- Open **Apresentar** for a clean stage modal, **Janela limpa** for a dedicated scriptless macOS window you can screen-share without leaking transcript or Radar notes, **Copiar PNG** (2×), **Baixar SVG**, or refine inline.

---

## Architecture

```mermaid
flowchart LR
  Audio["System Audio + Mic (ScreenCaptureKit)"] --> VAD["VAD + Echo Suppression"]
  VAD --> ASR["whisper-server (127.0.0.1)"]
  Attachments["Prints ⌘V / PDFs"] --> OCR["ExtractTool (Apple Vision + PDFKit)"]
  KB["Markdown / Obsidian Vault"] --> BM25["BM25 Local Index + Confidential Gate"]
  ASR --> Runtime["Deixa Local Runtime (RAM-only)"]
  OCR --> Runtime
  BM25 --> Runtime
  Runtime --> Local["Ollama Dedicated Lane (Default, 100% Local)"]
  Runtime -. "Per-session opt-in + Egress Guard" .-> Remote["DeepSeek API (Public calls only)"]
  Runtime --> UI["WKWebView / Browser UI (127.0.0.1) + Clean SVG Stage Window"]
```

---

## Installation

### Option A — Homebrew Cask (Fastest, Apple Silicon, macOS 15+)

```bash
brew install --cask paulopierrondi/tap/deixa
```

Installs the Apple-notarized `Deixa.app` verified against `SHA256SUMS` from [GitHub Releases](https://github.com/paulopierrondi/deixa/releases).

### Option B — Signed & Notarized macOS DMG

Download directly from:
- **[GitHub Releases](https://github.com/paulopierrondi/deixa/releases)**
- **[pierrondi.dev/downloads/deixa](https://pierrondi.dev/downloads/deixa)**

Drag **Deixa.app** to `/Applications`, open it, and grant Microphone + Screen/Audio Recording only when you press **Iniciar captura**.

> **Local LLM setup (recommended):** install [Ollama](https://ollama.com) and pull Gemma 4 once:
> ```bash
> ollama pull gemma4:12b-it-qat
> ```
>
> First time on Apple Silicon, or the local model is not answering? See [Ollama troubleshooting](docs/OLLAMA_TROUBLESHOOTING.md).

### Option C — Build & Run from Source

Requires **macOS 15+ (Apple Silicon)**, **Node.js 22 LTS or 26+**, **Xcode Command Line Tools**, and **`whisper.cpp`** (`brew install whisper-cpp` or your own compiled `whisper-server`).

```bash
git clone https://github.com/paulopierrondi/deixa.git
cd deixa
./setup.sh        # Installs deps, builds Swift helpers, runs the full test suite
make model        # Downloads verified Whisper Large v3 Turbo (~1.6 GB)
make doctor       # Verifies local prerequisites (never captures audio)
make start        # Starts Deixa at http://127.0.0.1:5273
```

Optional DeepSeek Keychain setup (for public calls only):
```bash
DEEPSEEK_API_KEY="your-key" ./scripts/set-keychain-deepseek.sh
```

---

## Keyboard Shortcuts

| Shortcut | Action |
| --- | --- |
| `⌘↵` / `Ctrl+↵` | Answer the last remote utterance (or selected context) |
| `⌘K` / `Ctrl+K` | Unified search across Transcript, Answers, and Radar |
| `⌘V` | Paste screenshot or file directly into the live conversation |
| `Shift+Click` | Multi-select a range of transcript utterances |
| `⌘⇧A` | Open **Mandar para agente** (Claude Code / Codex / Antigravity) |

---

## Privacy & Security Model

- **Manual capture only:** audio capture and automatic AI toggles start **OFF** on every launch.
- **Local-only default (zero egress):** by default (`provider: ollama` on `127.0.0.1`), audio, Whisper transcription, Apple Vision OCR, BM25 knowledge retrieval, and LLM answers stay strictly on your Mac — **no meeting content leaves loopback**.
- **Ephemeral RAM-only meeting state — and every explicit disk write:** audio, transcripts, pasted screenshots, and visuals stay in memory and vanish when you reset the session or close the app. The **only** paths that write meeting-derived text to disk are explicit user actions:
  1. **Manual exports:** `Copy/Download minutes` (downloads Markdown via browser/WKWebView) and `Save decisions to KB` (writes structured Markdown into your configured knowledge folder).
  2. **Explicit Agent Handoff (`⌘⇧A` / `Mandar para agente`, `src/agents.js`):** after you inspect the preview and explicitly approve sending meeting content, Deixa creates a `0700` folder (`agentes/<slug>` or `<workspace>/.deixa/<slug>` with `.gitignore` `*`) and writes `PEDIDO.md`, `PROMPT.txt`, optional `CONTEXTO.md` (only the sections you checked — `knowledge/confidencial/` items are omitted), and `abrir-agente.command`. **Retention:** these handoff files are **not deleted automatically** when the meeting session ends or the app closes; they stay on disk until you delete the folder.
- **Automatic redaction boundaries (`src/egress-guard.js`):** when you opt into remote mode (`DeepSeek`) or agent handoff, Deixa applies best-effort redaction for common credential patterns, spoken passwords, and valid mod-11 CPF/CNPJ numbers plus your local `sensitive-guard.txt` blocklist. Automatic redaction is a **defense-in-depth safety net, not a guarantee** — never enable remote mode or cloud agents on regulated or confidential meetings.
- **Strict loopback HTTP/SSE:** local server binds strictly to `127.0.0.1` with `HttpOnly` per-session token cookies, same-origin enforcement, and strict CSP (`script-src 'self'`).
- **Confidential boundary enforced in code:** see [SECURITY.md](SECURITY.md) and [knowledge/confidencial/README.md](knowledge/confidencial/README.md).

---

## Verification & Development

```bash
npm test              # 481 unit & integration tests (node:test, Node 22 LTS & 26+)
npm run release:check # Validates manifest alignment and public-content rules
```

See [CONTRIBUTING.md](CONTRIBUTING.md), [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md), [DESIGN.md](DESIGN.md), and [CLAUDE.md](CLAUDE.md) before opening a pull request.

---

## Author & License

Built by **[Paulo Pierrondi](https://pierrondi.dev)** — applied AI systems & local-first developer tools.

Licensed under the **[MIT License](LICENSE)**. Third-party native notices live in [`licenses/`](licenses/) and [`models/WHISPER-LICENSE.txt`](models/WHISPER-LICENSE.txt).
