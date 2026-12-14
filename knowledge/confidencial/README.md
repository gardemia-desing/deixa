# Confidential Notes (`knowledge/confidencial/`)

Everything in this folder is **strictly local-only** by default, enforced in code inside `src/kb.js` and `src/runtime.js`:

| Engine Mode | Indexed? |
| --- | --- |
| Local Ollama (`127.0.0.1`, default) | **Yes** — audio, notes, and prompts never leave your Mac |
| Remote DeepSeek (opt-in public session) | **No** — isolated out of the public index automatically |
| `MEETLY_ALLOW_CONFIDENTIAL=1` | Manual override only |

Place client-specific notes, internal runbooks, pricing rules, or private architecture docs here. Never store raw API keys or credentials.
