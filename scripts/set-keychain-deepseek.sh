#!/usr/bin/env bash
# Importa DEEPSEEK_API_KEY do ambiente para o Keychain do macOS
# usado pela Deixa, sem jamais imprimir o valor da chave.
set -euo pipefail

SERVICE="com.pierrondi.meetly.local"
ACCOUNT="deepseek-api-key"

if [[ "${1:-}" == "--remove" ]]; then
  security delete-generic-password -s "$SERVICE" -a "$ACCOUNT" >/dev/null 2>&1 || true
  echo "Chave DeepSeek removida do Keychain ($SERVICE)."
  exit 0
fi

if [[ -z "${DEEPSEEK_API_KEY:-}" ]]; then
  echo "DEEPSEEK_API_KEY nao definida no ambiente. Exemplo: DEEPSEEK_API_KEY=... $0" >&2
  exit 1
fi

security add-generic-password -U -s "$SERVICE" -a "$ACCOUNT" -w "$DEEPSEEK_API_KEY" >/dev/null
echo "Chave DeepSeek salva no Keychain do macOS ($SERVICE / $ACCOUNT)."
