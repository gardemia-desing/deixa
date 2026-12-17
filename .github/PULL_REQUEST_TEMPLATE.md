## Summary

<!-- Briefly describe what this PR changes and why. -->

Closes #

## Verification

- [ ] `npm test` passes locally
- [ ] `npm run release:check` passes locally
- [ ] `make build` succeeds (required if `capture/` or `macos/` changed)

## Core Invariants Checklist

- [ ] Audio capture and automatic AI toggles still start **OFF** by default
- [ ] Audio, transcripts, attachments, and visuals remain **RAM-only** by default
- [ ] `knowledge/confidencial/` isolation under remote providers is preserved
- [ ] Zero `innerHTML` / `insertAdjacentHTML` in `web/`
- [ ] `DESIGN.md` tokens, typography scale, and focus states are preserved
- [ ] Unit tests added in `test/` for any new or modified pure logic
