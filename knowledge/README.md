# Knowledge Base (`knowledge/`)

Drop any `.md` or `.txt` files here (subfolders supported) to ground Deixa's live answers and Radar topic cards in your own notes. Retrieval runs locally using zero-dependency BM25 chunked by Markdown headings.

## Writing Effective Notes
- Use headings that match how questions are actually asked (`## Deployment SLA` rather than `## Notes v3`).
- Keep answers concise, factual, and speakable out loud.
- Split notes by topic (`product-pricing.md`, `architecture-limits.md`) — filenames are shown as source citations.

## Confidential Folder (`knowledge/confidencial/`)
Files placed inside `knowledge/confidencial/` are **only indexed when using a trusted local provider** (e.g. Ollama on `127.0.0.1`). When DeepSeek remote mode is enabled for a public meeting, Deixa automatically uses a separate public-only index that excludes `confidencial/`.

## Syncing Obsidian or External Folders
Point `MEETLY_KNOWLEDGE_PATHS` to one or more colon-separated directories:

```bash
export MEETLY_KNOWLEDGE_PATHS="$HOME/Documents/MyVault/Product"
```

Or configure automatic read-only sync in `~/Library/Application Support/Meetly/knowledge-sources.json` using `docs/knowledge-sources.example.json` as a template.

## Security
Never store raw passwords, API keys, private keys, or secrets in your knowledge base. Deixa automatically skips files containing secret-like tokens during sync and redacts credentials before any remote prompt.
