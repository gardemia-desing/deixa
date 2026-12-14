# Security Policy

## Threat Model & Guarantees

Deixa is designed as a **local-first, fail-closed** macOS meeting assistant:

1. **Loopback-only API:** The local HTTP/SSE server binds strictly to `127.0.0.1`, verifies `Host`/`Origin`/`Sec-Fetch-Site`, enforces `HttpOnly; SameSite=Strict` ephemeral per-launch tokens, and sends strict CSP headers (`default-src 'self'; script-src 'self'; object-src 'none'; frame-ancestors 'none'`).
2. **Confidential isolation:** Notes inside `knowledge/confidencial/` are excluded from remote LLM providers in code (`src/kb.js`, `src/runtime.js`, `src/egress-guard.js`).
3. **Egress protection:** Remote mode (`DeepSeek`) requires explicit per-session user confirmation, auto-resets to Local on capture stop, redacts credential-like patterns from prompts/OCR, and fails over to Local on configurable sensitive terms (`sensitive-guard.txt`) or API errors.
4. **Key storage:** Optional remote API keys are stored in the macOS Keychain (`Security.framework`) and passed to the local Node process in memory only — never logged, printed, or written to disk.
5. **No XSS in generated diagrams or UI:** `web/` prohibits `innerHTML` / `insertAdjacentHTML`, SVG diagrams escape all text XML entities, and the dedicated macOS visual stage window runs with JavaScript disabled.

## Reporting a Vulnerability

If you discover a security issue (especially around egress isolation, credential handling, loopback auth, or XSS), please **do not open a public issue**.

Report it privately via GitHub Security Advisories on [`paulopierrondi/deixa`](https://github.com/paulopierrondi/deixa/security/advisories/new). Please include steps to reproduce and affected versions.
