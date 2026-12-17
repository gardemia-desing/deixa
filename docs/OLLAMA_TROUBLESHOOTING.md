# Ollama troubleshooting on Apple Silicon

First-time setup on macOS 15+ (Apple Silicon): install [Ollama](https://ollama.com), pull the local model once, then start Deixa. Deixa's native app runs its own Ollama "lane" on `127.0.0.1:11435` during capture, with `gemma4:12b-it-qat` as the default model. When running from source without the lane, the Ollama preset talks to the regular Ollama app on `127.0.0.1:11434` and defaults to `llama3.1:8b` unless `MEETLY_MODEL` is set.

Quick check at any point:

```bash
ollama list          # which models are downloaded?
npm run doctor       # local prerequisites; never captures audio
```

## 1. Ollama is installed, but the model was never pulled

Symptom: Deixa starts, but the first local answer fails with a "model not found" style error from Ollama (HTTP 404 naming the model), because installing the Ollama app does not download any model.

Fix — pull the model once, then restart Deixa:

```bash
ollama pull gemma4:12b-it-qat
ollama list          # gemma4:12b-it-qat should now be listed
```

## 2. Port 11434 is already busy

`11434` is the regular Ollama app's port. The native Deixa app does not need it free: during capture it starts a dedicated Ollama lane on `127.0.0.1:11435` and stops it when capture ends, so `11435` not answering while Deixa is idle is expected.

To see what is listening where:

```bash
lsof -nP -iTCP:11434 -sTCP:LISTEN
lsof -nP -iTCP:11435 -sTCP:LISTEN
curl -s http://127.0.0.1:11434/api/version
```

- If `11434` is held by the Ollama app itself, that is normal and not a conflict.
- If you run Deixa from source (no dedicated lane), it uses `11434`, so the Ollama app must be running there.
- If `11435` is held by a leftover process while Deixa is not capturing, quit that process (check the `COMMAND`/`PID` columns from `lsof` first) and start Deixa again.

## 3. Lower-RAM Macs (8 GB / 16 GB): use a lighter model

The default `gemma4:12b-it-qat` needs roughly 7.7 GB while loaded, which is tight on an 8 GB machine alongside Whisper and the meeting app. A lighter local model keeps everything on your Mac — the provider is still Ollama on loopback, so the 100% local privacy model does not change:

```bash
ollama pull llama3.1:8b
MEETLY_MODEL=llama3.1:8b npm start
```

`MEETLY_MODEL` applies when running from source. Expect faster, somewhat weaker answers than Gemma 4; if answers feel too weak on a 16 GB machine, go back to the default by unsetting `MEETLY_MODEL` and pulling `gemma4:12b-it-qat` as in step 1.

## 4. Ollama is not running: what still works?

Only the LLM answers need Ollama. These parts run locally without it:

- **Whisper transcription** — the bundled/local `whisper-server` transcribes on-device. `npm run doctor` reports whether it is installed and responding (it also starts on its own when capture starts).
- **Apple Vision OCR** — screenshots are read with Apple's on-device Vision framework.
- **BM25 knowledge search** — `⌘K` search over your local notes is an in-process BM25 index; `npm run doctor` reports how many chunks were indexed.

To confirm: quit Ollama, start Deixa, begin capture and say a sentence — the transcript should appear, `⌘K` search should still find your notes, and only asking the local model a question should fail until Ollama (and the model from step 1) is back.
