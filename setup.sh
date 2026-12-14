#!/usr/bin/env bash
# One-command local development bootstrap for Deixa (macOS Apple Silicon).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"

echo "==> Checking prerequisites..."
if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "Warning: Deixa's native audio capture (ScreenCaptureKit) and Apple Vision OCR require macOS 15+ (Apple Silicon)."
  echo "Continuing with Node.js core setup & tests only."
fi

if ! command -v node >/dev/null 2>&1; then
  echo "Error: Node.js 26+ is required. Install via Homebrew or nvm." >&2
  exit 1
fi
echo "Node: $(node -v)"

echo "==> Installing Node dependencies..."
npm ci --ignore-scripts

if [[ "$(uname -s)" == "Darwin" ]] && command -v swiftc >/dev/null 2>&1; then
  echo "==> Building native macOS Swift helpers (capture, Vision OCR/PDF, call-probe)..."
  make build
else
  echo "==> Skipping Swift helper build (requires macOS + Xcode Command Line Tools)."
fi

if [[ ! -f .env ]]; then
  cp .env.example .env
  echo "==> Created .env from .env.example (100% local Ollama defaults)."
fi

echo "==> Running test suite..."
npm test

echo ""
echo "Deixa is ready!"
echo "Next steps:"
echo "  1. Download Whisper Large v3 Turbo (~1.6 GB):  make model"
echo "  2. Install Ollama + pull Gemma 4 (local LLM):  ollama pull gemma4:12b-it-qat"
echo "  3. Verify prerequisites:                       make doctor"
echo "  4. Start Deixa locally:                        make start  (opens http://127.0.0.1:5273)"
