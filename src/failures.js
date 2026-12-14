// Falhas internas viram texto do app empacotado: sem caminho de arquivo, sem
// "brew install" e sem sigla técnica. O erro original nunca chega à tela.

const REINSTALL = 'Reinstale a Deixa.';

const START_FAILURES = {
  model_missing: `O modelo de transcrição não foi encontrado. ${REINSTALL}`,
  binary_missing: `O componente de transcrição não foi encontrado. ${REINSTALL}`,
  capture_missing: `O componente de captura de áudio não foi encontrado. ${REINSTALL}`,
  timeout: 'A transcrição local demorou demais para iniciar. Tente de novo.',
  asr_exited: 'A transcrição local fechou ao iniciar. Outro programa pode estar usando a porta dela; feche-o e tente de novo.',
  spawn_failed: `Não foi possível abrir o componente de transcrição. ${REINSTALL}`,
  autostart_off: 'A transcrição local não está em execução.',
  cancelled: 'Preparação cancelada.',
};

/** @returns {{code: string, message: string}} */
export function startFailure(error) {
  const code = Object.hasOwn(START_FAILURES, error?.code) ? error.code : 'start_failed';
  return { code, message: START_FAILURES[code] ?? 'Não foi possível iniciar a transcrição local. Tente de novo.' };
}

const AFTER = 'Depois de liberar, reabra a Deixa.';

/**
 * Códigos de saída do helper de captura (capture/MeetlyCapture.swift):
 * 4 = Gravação de Tela negada, 7 = Microfone negado.
 * @returns {{code: string, message: string, pane?: 'screen'|'microphone', detail?: string}}
 */
export function captureExitFailure(exitCode, detail = '') {
  if (exitCode === 4) {
    return { code: 'screen_permission', pane: 'screen',
      message: `Sem permissão de Gravação de Tela. Libere em Ajustes do Sistema › Privacidade e Segurança. ${AFTER}` };
  }
  if (exitCode === 7) {
    return { code: 'microphone_permission', pane: 'microphone',
      message: `Sem permissão de Microfone. Libere em Ajustes do Sistema › Privacidade e Segurança. ${AFTER}` };
  }
  return { code: 'capture_failed', message: 'A captura de áudio parou. Inicie de novo; se repetir, reabra a Deixa.',
    detail: String(detail ?? '').slice(0, 200) };
}
