# Contributing to Deixa

Contributions, bug reports, and architecture discussions are welcome!

## Development Setup

```bash
git clone https://github.com/paulopierrondi/deixa.git
cd deixa
./setup.sh
```

## Quality Gates Before Opening a PR

1. **All tests green:**
   ```bash
   npm test
   ```
2. **Release & public-content check green:**
   ```bash
   npm run release:check
   ```
3. **Preserve core invariants:**
   - Audio capture never starts automatically.
   - Audio, transcripts, attachments, and visuals remain RAM-only by default.
   - `knowledge/confidencial/` must remain inaccessible to remote LLM providers (`test/egress-guard.test.js` & `test/failover.test.js`).
   - Zero `innerHTML` / `insertAdjacentHTML` in `web/`.
   - Strict adherence to `DESIGN.md` tokens (verified automatically by `test/acabamento.test.js`).
4. **Tests alongside logic:** any change to VAD, framing, BM25, grounding, egress guard, steering, attachments, visuals, or pure UI helpers must ship with unit tests in `test/`.

## Project Layout

See [`CLAUDE.md`](CLAUDE.md) for the complete architecture map and [`DESIGN.md`](DESIGN.md) for visual tokens and accessibility rules.
