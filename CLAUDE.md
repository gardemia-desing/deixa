# CLAUDE.md — Architecture & Contributor Guide

This file helps coding agents and human contributors navigate **Deixa** safely and preserve its core privacy and engineering invariants.

## Commands

```bash
./setup.sh            # Install deps, build macOS Swift helpers, run tests
npm test              # Full Node.js unit & integration suite (node:test)
npm run release:check # Verify version alignment & zero private paths in release inputs
make build            # Compile Swift helpers (ScreenCaptureKit capture, Vision OCR, call probe)
make doctor           # Check local runtime prerequisites (never starts audio capture)
make start            # Run local server on http://127.0.0.1:5273
```

## Architecture

| Layer | Files | Invariant |
| --- | --- | --- |
| Native macOS shell & Keychain | `macos/MeetlyApp.swift`, `macos/ExtractTool.swift`, `macos/CallProbe.swift` | WKWebView shell, macOS Keychain for optional remote key, scriptless clean Visual Stage window, offline Apple Vision OCR & PDFKit |
| Audio capture & framing | `capture/MeetlyCapture.swift`, `src/capture.js`, `src/vad.js`, `src/echo.js` | ScreenCaptureKit (never starts automatically); `FrameDecoder` & VAD are pure and unit-tested |
| Local transcription | `src/asr.js`, `src/asr-vocabulary.js` | Local `whisper-server` on loopback (`127.0.0.1`); audio never leaves the machine |
| Knowledge base & Obsidian sync | `src/kb.js`, `src/knowledge-sync.js`, `src/live-context.js` | Zero-dependency BM25; `knowledge/confidencial/` is ONLY indexed with trusted local providers |
| Dual-engine & Egress Guard | `src/providers/`, `src/egress-guard.js`, `src/policy.js` | Local-only by default; remote DeepSeek requires per-session explicit confirmation, isolates confidential notes, redacts secrets, and fails over cleanly to Local |
| Live Copilot, Radar & Steering | `src/copilot.js`, `src/insights.js`, `src/session-context.js`, `src/classifier.js`, `src/steering.js` | Prompt caching (stable prefix first, anchored transcript window, dynamic delta last); never fabricates numbers or claims |
| Attachments & Pure-SVG Visuals | `src/attachments.js`, `src/visuals.js` | RAM-only (40 MB / 24 items cap); pure SVG with strict XML escaping and zero third-party browser bundles |
| Local HTTP/SSE & UI | `src/http-app.js`, `src/runtime.js`, `web/` | Loopback `127.0.0.1` only, `HttpOnly` ephemeral cookie auth, zero `innerHTML`, strict `DESIGN.md` tokens (verified by `test/acabamento.test.js`) |

## Core Invariants (Do Not Break)

1. **Audio and transcript stay in RAM by default.** Only explicit user export (`Copy/Download minutes` or `Save to KB`) persists structured outputs.
2. **Audio capture never starts automatically.** Meetings involve third parties; start is always an explicit human action.
3. **Never relax the `knowledge/confidencial/` isolation gate.** Confidential notes must return zero snippets under any remote provider.
4. **Never use `innerHTML` or `insertAdjacentHTML` in `web/`.** Use DOM APIs (`textContent`, `DOMParser` + `importNode` for trusted local SVG).
5. **Respect `DESIGN.md` tokens.** Zero hardcoded colors outside `:root` and the light media block; font sizes strictly from `{12, 14, 16, 20, 24}px`; never `outline: none`.
6. **Every pure-logic change ships with tests in `test/`.** Keep `npm test` and `npm run release:check` green before opening a PR.
