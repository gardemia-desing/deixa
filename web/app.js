import {
  ASK_SHORTCUT_HINT, AGENT_INCLUDE_KEYS, AGENT_STORAGE_KEY, CONTEXT_VISIBLE, actionTagLabel, agentButtonView, agentChoices, agentChoicesSignature, dropRetractedContext, engineTagLabel, formatClock, isPreviewCurrent, agentErrorView, agentFormKey, agentIncludeView, agentPayload, agentPreviewButtonView, agentPreviewNotes, agentPrimaryView, agentSuccessText, clampMinutes, egressWarning, instructionCounter, isAgentShortcut, NEW_MEETING_CONFIRM, RADAR_NOTE_MS, addToast, anchoredScrollTop, answerOutcome, asrStalledAlert, collapseLabel, connectionAlert, contextItemView, contextMoreLabel, contextSectionView, mergeContextItems,
  createBridge, copyText, answerPlaceholder, answerWaitLabel, briefFormView, errorMessage, exportMark, exportView, featureView, footerLine, reloadMessage,
  ignoreToggle, insightsSummary, isNearEnd, isReview, kbEmptyView, nativeState, needsStartConfirm, previousAnswer, pruneToasts, radarMetaLine,
  radarPlaceholders, resumeLabel, saveBaseView, saveErrorMessage, savedMessage, shortcutAction, showNewCardNotice, splitAnswer, statusLine, stripCitations, toggleView, transcriptEmptyText, answerDoneLabel,
} from './meeting-ui.js';
import { initDeixaFeatures } from './features-ui.js';

const bridge = createBridge();

const elements = {
  toggle: document.getElementById('toggle'),
  cancelPrepare: document.getElementById('cancel-prepare'),
  alerts: document.getElementById('alerts'),
  toastsInfo: document.getElementById('toasts-info'),
  toastsError: document.getElementById('toasts-error'),
  kbEmpty: document.getElementById('kb-empty'),
  kbEmptyTitle: document.getElementById('kb-empty-title'),
  kbEmptyText: document.getElementById('kb-empty-text'),
  kbOpen: document.getElementById('kb-open'),
  kbReload: document.getElementById('kb-reload'),
  radarNote: document.getElementById('radar-note'),
  autopilot: document.getElementById('autopilot'),
  copyTranscript: document.getElementById('copy-transcript'),
  copyAnswer: document.getElementById('copy-answer'),
  copyMinutes: document.getElementById('copy-minutes'),
  downloadMinutes: document.getElementById('download-minutes'),
  exportAnswers: document.getElementById('export-answers'),
  radarBody: document.getElementById('radar-body'),
  newCard: document.getElementById('new-card'),
  insightsSummary: document.getElementById('insights-summary'),
  insightsSection: document.getElementById('insights-section'),
  collapseCards: document.getElementById('collapse-cards'),
  transcriptEmpty: document.getElementById('transcript-empty'),
  resumeFollow: document.getElementById('resume-follow'),
  reviewBanner: document.getElementById('review-banner'),
  reviewCopy: document.getElementById('review-copy'),
  reviewDownload: document.getElementById('review-download'),
  reviewNew: document.getElementById('review-new'),
  reviewSave: document.getElementById('review-save'),
  status: document.getElementById('status'),
  liveDot: document.getElementById('live-dot'),
  transcript: document.getElementById('transcript'),
  autoscroll: document.getElementById('autoscroll'),
  answer: document.getElementById('answer'),
  answerMeta: document.getElementById('answer-meta'),
  askForm: document.getElementById('ask-form'),
  askInput: document.getElementById('ask-input'),
  askSubmit: document.getElementById('ask-submit'),
  toggleAutoAnswer: document.getElementById('toggle-auto-answer'),
  toggleRadar: document.getElementById('toggle-radar'),
  toggleContext: document.getElementById('toggle-context'),
  contextText: document.getElementById('context-text'),
  contextList: document.getElementById('context-list'),
  contextMore: document.getElementById('context-more'),
  briefSubmit: document.getElementById('brief-submit'),
  briefStatus: document.getElementById('brief-status'),
  configLine: document.getElementById('config-line'),
  briefings: document.getElementById('briefings'),
  insights: document.getElementById('insights'),
  radarMeta: document.getElementById('radar-meta'),
  briefForm: document.getElementById('brief-form'),
  briefInput: document.getElementById('brief-input'),
};

let briefingCount = 0;
// Falas que chegaram enquanto o acompanhamento estava pausado (aparece em "Ir para recentes").
let unread = 0;

let capturing = false;
let autopilotEnabled = false;
let activeAnswerId = null;
let answerBody = null;
let answerRaw = '';
const TOGGLE_SETTLE_MS = 4000;
let startedAt = 0;
let lastState = null;
let stoppedAt = -Infinity;
// Marca da última exportação (cópia ou download): o app nativo só avisa ao fechar o que não foi salvo.
let exported = null;
// "Salvar na base": pedido em andamento e a reunião (id) já salva, para o rótulo voltar sozinho numa reunião nova.
let savePending = false;
let savedSession = null;
let lastNativeState = '';
let lastPilotMessage = '';
let lastQuestion = '';
let asrRestarting = false;
let answerTimer = null;
let previousBox = null;
let briefPending = false;
let briefError = '';
let askPending = false;
let featuresPending = false;
let features = null;
let answerBadges = null;
let radarText = radarPlaceholders({});
// "Contexto agora": só na memória da janela; sai com a reunião (reset) e nunca vai para ata ou disco.
let contextItems = [];
let contextExpanded = false;
const contextOpen = new Set();
const contextNodes = new Map();

function post(path, payload) {
  return fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload ?? {}),
  }).catch((error) => { throw new Error(errorMessage(error)); }).then(async (response) => {
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new Error(data.error || `HTTP ${response.status}`), { code: data.code });
    return data;
  });
}

/** Informa ao app nativo se fechar a janela perderia uma reunião (sem efeito no navegador). */
function syncNative(state) {
  const payload = nativeState(state, exported);
  const key = JSON.stringify(payload);
  if (key === lastNativeState) return;
  lastNativeState = key;
  bridge.send('state', payload);
}

function markExported() {
  if (!lastState) return;
  exported = exportMark(lastState);
  syncNative(lastState);
}

/** Botão principal e [Cancelar] seguem a fase do servidor (preparando, capturando, parado). */
function renderControls(state) {
  const view = toggleView(state);
  elements.toggle.textContent = view.label;
  elements.toggle.disabled = view.disabled;
  elements.toggle.classList.toggle('active', view.active);
  elements.cancelPrepare.hidden = !view.cancel;
}

/** Avisos que dependem só do estado do servidor: somem sozinhos quando a causa some. */
function syncStateAlerts(state) {
  if (state.phase === 'preparing') clearAlert('capture');
  const stalled = asrStalledAlert(state);
  if (!stalled) { clearAlert('asr'); return; }
  setAlert('asr', { message: stalled, tone: 'error', actions: [{ label: asrRestarting ? 'Reiniciando…' : 'Reiniciar transcrição',
    disabled: asrRestarting, run: restartAsr }] });
}

/** Uma resposta que ficou "gerando" sem o servidor responder mais não pode travar a tela. */
function closeStaleAnswer(state) {
  if (state.answering || !activeAnswerId || !elements.answer.classList.contains('streaming')) return;
  elements.answer.classList.remove('streaming');
  elements.answerMeta.textContent = 'interrompida';
  stopAnswerTimer();
  activeAnswerId = null;
}

function renderFeatures(state) {
  const view = featureView(state);
  // Durante o pedido a caixa fica como o usuário a deixou; depois volta a refletir o servidor.
  if (!featuresPending) {
    elements.toggleAutoAnswer.checked = view.autoAnswer;
    elements.toggleRadar.checked = view.insights;
    elements.toggleContext.checked = view.liveContext;
  }
  elements.toggleAutoAnswer.disabled = featuresPending;
  elements.toggleRadar.disabled = featuresPending;
  elements.toggleContext.disabled = featuresPending;
}

/** Espaço de resposta vazio: diz a verdade sobre a resposta automática (ligada ou não). */
function answerPlaceholderNode(state) {
  const note = document.createElement('p');
  note.className = 'placeholder';
  note.dataset.mode = featureView(state).autoAnswer ? 'on' : 'off';
  const keys = [document.createElement('kbd'), document.createElement('kbd')];
  [keys[0].textContent, keys[1].textContent] = ['⌘', '↵'];
  note.append(`${answerPlaceholder(state)} `, ...keys, ` ${ASK_SHORTCUT_HINT}`);
  return note;
}

function renderAnswerPlaceholder(state) {
  if (activeAnswerId || elements.answer.querySelector('.body')) return;
  const mode = featureView(state).autoAnswer ? 'on' : 'off';
  if (elements.answer.querySelector('.placeholder')?.dataset.mode === mode) return;
  elements.answer.replaceChildren(answerPlaceholderNode(state));
}

function briefingsPlaceholder() {
  const note = document.createElement('p');
  note.className = 'placeholder';
  note.textContent = radarText.briefings;
  return note;
}

/** Textos vazios do radar seguem o interruptor: ligado promete cartões, desligado diz como ligar. */
function renderRadarPlaceholders(state) {
  radarText = radarPlaceholders(state);
  if (briefingCount === 0) elements.briefings.querySelector('.placeholder')?.replaceChildren(radarText.briefings);
  elements.insights.querySelector(':scope > .placeholder')?.replaceChildren(radarText.insights);
}

function renderKbEmpty(state) {
  const empty = kbEmptyView(state, { native: bridge.available });
  elements.kbEmpty.hidden = !empty;
  if (!empty) return;
  elements.kbEmptyTitle.textContent = empty.title;
  elements.kbEmptyText.textContent = empty.text;
  elements.kbEmpty.setAttribute('aria-busy', String(Boolean(empty.syncing)));
  elements.kbOpen.hidden = !bridge.available;
}

function renderStatus(state) {
  if (capturing && !state.capturing) stoppedAt = performance.now();
  lastState = state;
  capturing = state.capturing;
  elements.reviewBanner.hidden = !isReview(state);
  syncNative(state);
  autopilotEnabled = Boolean(state.autopilot?.enabled);
  elements.autopilot.textContent = `Piloto automático: ${autopilotEnabled ? 'ligado' : 'desligado'}`;
  elements.autopilot.setAttribute('aria-pressed', String(autopilotEnabled));
  const pilotMessage = state.autopilot?.message ?? '';
  if (pilotMessage && pilotMessage !== lastPilotMessage) notify({ level: 'error', message: pilotMessage });
  lastPilotMessage = pilotMessage;
  syncTranscriptEmpty();
  renderControls(state);
  elements.liveDot.classList.toggle('live', capturing);
  elements.status.textContent = statusLine(state);
  elements.status.title = elements.status.textContent;
  syncStateAlerts(state);
  closeStaleAnswer(state);
  elements.radarMeta.textContent = radarMetaLine(state);
  renderKbEmpty(state);
  syncExports();
  renderFeatures(state);
  renderContext();
  renderAgentChrome();
  renderAnswerPlaceholder(state);
  renderRadarPlaceholders(state);
  elements.configLine.textContent = footerLine(state);
  renderSave();
  features?.onStatus(state);
}

/** Rótulo e estado do "Salvar na base" saem do estado do servidor; aria-disabled mantém o foco no botão. */
function renderSave() {
  const view = saveBaseView(lastState, { pending: savePending, savedSession });
  elements.reviewSave.textContent = view.label;
  elements.reviewSave.setAttribute('aria-busy', String(view.busy));
  if (view.busy) elements.reviewSave.setAttribute('aria-disabled', 'true');
  else elements.reviewSave.removeAttribute('aria-disabled');
}

elements.reviewSave.addEventListener('click', async () => {
  if (savePending || !lastState) return;
  const sessionId = lastState.sessionId;
  savePending = true;
  renderSave();
  try {
    const result = await post('/api/knowledge/save-meeting', { sessionId });
    savedSession = sessionId;
    // Reunião preservada na base conta como exportada: fechar a janela não pede confirmação.
    if (lastState?.sessionId === sessionId) markExported();
    notify({ level: 'info', message: savedMessage(result) });
  } catch (error) { notify({ level: 'error', message: saveErrorMessage(error) }); }
  finally { savePending = false; renderSave(); }
});

// "Vault atualizado há X min" envelhece sozinho entre um status e outro.
setInterval(() => { if (lastState) elements.configLine.textContent = footerLine(lastState); }, 30000);

const transcriptIds = new Set();
// Texto parcial por canal: rascunho visual, fora de copiar/limite/ata.
const drafts = new Map();
function clearDrafts() {
  for (const draft of drafts.values()) draft.remove();
  drafts.clear();
}
function keepDraftsLast() {
  for (const draft of drafts.values()) elements.transcript.append(draft);
}
function showPartial(partial) {
  if (!partial.text) {
    drafts.get(partial.speaker)?.remove();
    drafts.delete(partial.speaker);
    return;
  }
  let draft = drafts.get(partial.speaker);
  if (!draft) {
    draft = document.createElement('div');
    draft.className = `line draft ${partial.speaker}`;
    draft.setAttribute('aria-hidden', 'true');
    const who = document.createElement('span');
    who.className = 'who';
    who.textContent = partial.speaker === 'me' ? 'eu' : 'eles';
    const text = document.createElement('span');
    text.className = 'text';
    draft.append(who, text);
    drafts.set(partial.speaker, draft);
  }
  draft.querySelector('.text').textContent = `${partial.text} …`;
  elements.transcriptEmpty.hidden = true;
  elements.transcript.append(draft);
  if (elements.autoscroll.checked) elements.transcript.scrollTop = elements.transcript.scrollHeight;
}

/** O texto vazio fica fora do log (nunca é movido para dentro dele) e some quando há qualquer fala. */
function syncTranscriptEmpty() {
  const hasLines = elements.transcript.querySelector('.line') !== null;
  elements.transcriptEmpty.hidden = hasLines;
  if (!hasLines && lastState) elements.transcriptEmpty.textContent = transcriptEmptyText(lastState);
}

/** Estado único do acompanhamento: caixa, botão [Ir para recentes (N)] e contador andam juntos. */
function setFollow(on, { scroll = on } = {}) {
  elements.autoscroll.checked = on;
  elements.resumeFollow.hidden = on;
  if (on) {
    unread = 0;
    for (const line of elements.transcript.querySelectorAll('[data-unread]')) delete line.dataset.unread;
    if (scroll) elements.transcript.scrollTop = elements.transcript.scrollHeight;
  }
  elements.resumeFollow.textContent = resumeLabel(unread);
}
function retractLines(ids) {
  for (const id of ids) {
    for (const line of elements.transcript.querySelectorAll('.line')) {
      if (line.dataset.id !== id) continue;
      // Fala retratada que ainda contava como "nova" sai também do contador de [Ir para recentes].
      if (line.dataset.unread && unread > 0) unread -= 1;
      line.remove();
    }
    transcriptIds.delete(id);
  }
  if (!elements.autoscroll.checked) elements.resumeFollow.textContent = resumeLabel(unread);
  syncTranscriptEmpty();
}
function addTranscript(entry) {
  if (transcriptIds.has(entry.id)) return;
  transcriptIds.add(entry.id);
  drafts.get(entry.speaker)?.remove();
  drafts.delete(entry.speaker);
  elements.transcriptEmpty.hidden = true;
  const line = document.createElement('div');
  line.className = `line ${entry.speaker} fresh`;
  line.dataset.id = entry.id;
  const who = document.createElement('span');
  who.className = 'who';
  who.textContent = entry.speaker === 'me' ? 'eu' : 'eles';
  const text = document.createElement('span');
  text.className = 'text';
  text.textContent = entry.text;
  line.append(who, text);
  elements.transcript.append(line);
  keepDraftsLast();
  features?.enhanceTranscriptLine(line, entry);
  const lines = elements.transcript.querySelectorAll('.line:not(.draft)');
  if (lines.length > 2000) {
    lines[0].remove();
    transcriptIds.delete(transcriptIds.values().next().value);
  }
  if (elements.autoscroll.checked) {
    elements.transcript.scrollTop = elements.transcript.scrollHeight;
  } else {
    unread += 1;
    line.dataset.unread = '1';
    elements.resumeFollow.textContent = resumeLabel(unread);
  }
}

elements.autopilot.addEventListener('click', async () => {
  if (!autopilotEnabled && !window.confirm('O piloto usa o microfone ativo como indício de chamada. Ele pode iniciar em outras atividades de áudio e captura o som do sistema. Ative somente quando for apropriado.')) return;
  elements.autopilot.disabled = true;
  try { await post('/api/autopilot', { enabled: !autopilotEnabled }); }
  catch (error) { notify({ level: 'error', message: error.message }); }
  finally { elements.autopilot.disabled = false; }
});

elements.copyTranscript.addEventListener('click', async () => {
  const text = [...elements.transcript.querySelectorAll('.line:not(.draft)')]
    .map((line) => `${line.querySelector('.who').textContent}: ${line.querySelector('.text').textContent}`).join('\n');
  if (!text) { notify({ level: 'info', message: 'Ainda não há transcrição para copiar.' }); return; }
  try {
    await copyText(text, { bridge, clipboard: navigator.clipboard });
    markExported();
    notify({ level: 'info', message: 'Transcrição copiada.' });
  } catch { notify({ level: 'error', message: 'Não foi possível copiar. Selecione o texto e use ⌘C.' }); }
});

/** Copia sem o enfeite: o texto que ele FALA, nao o selo nem o rotulo da tela. */
async function copiar(texto, botao, rotulo) {
  let copiado = false;
  try {
    await copyText(texto, { bridge, clipboard: navigator.clipboard });
    botao.setAttribute('aria-live', 'polite');
    botao.textContent = '✓ copiado';
    copiado = true;
  } catch {
    notify({ level: 'error', message: 'Não foi possível copiar.' });
  }
  setTimeout(() => { botao.textContent = rotulo; }, 1400);
  return copiado;
}

elements.copyAnswer.addEventListener('click', () => {
  const body = elements.answer.querySelector('.body');
  // Copia o que ele FALA: sem as marcas [arquivo.md], que continuam na ata.
  const texto = stripCitations(body?.dataset.full || body?.textContent || '');
  if (!texto) { notify({ level: 'info', message: 'Ainda não há resposta para copiar.' }); return; }
  void copiar(texto, elements.copyAnswer, 'copiar');
});

// A ata e montada pelo servidor em memoria e so sai por pedido explicito aqui.
async function copiarAta(botao, rotulo) {
  if (botao.getAttribute('aria-disabled') === 'true') { notify({ level: 'info', message: EXPORT_HINTS.minutes }); return; }
  try {
    const response = await fetch('/api/ata', { cache: 'no-store' });
    if (!response.ok) throw new Error('falha');
    if (await copiar(await response.text(), botao, rotulo)) markExported();
  } catch { notify({ level: 'error', message: 'Não foi possível gerar a ata.' }); }
}
elements.copyMinutes.addEventListener('click', () => copiarAta(elements.copyMinutes, 'copiar ata'));
elements.reviewCopy.addEventListener('click', () => copiarAta(elements.reviewCopy, 'Copiar ata'));

// No app nativo o "Salvar como" avisa quando o arquivo foi gravado; no navegador o clique já basta.
for (const link of [elements.downloadMinutes, elements.reviewDownload, elements.exportAnswers]) {
  link.addEventListener('click', (event) => {
    if (link.getAttribute('aria-disabled') === 'true') {
      event.preventDefault();
      notify({ level: 'info', message: link === elements.exportAnswers ? EXPORT_HINTS.answers : EXPORT_HINTS.minutes });
      return;
    }
    if (!bridge.available && link !== elements.exportAnswers) markExported();
  });
}
window.addEventListener('deixa:saved', (event) => {
  markExported();
  notify({ level: 'info', message: `Salvo: ${event.detail?.name ?? 'arquivo'}` });
});

const cards = () => [...elements.briefings.querySelectorAll('.card')];

/** Recolher é estado do cartão e do seu botão de cabeçalho (aria-expanded) ao mesmo tempo. */
function setCollapsed(article, collapsed) {
  article.classList.toggle('encolhido', collapsed);
  article.querySelector('.topic-toggle')?.setAttribute('aria-expanded', String(!collapsed));
}

/** O rótulo de "encolher tudo" sempre sai do estado real dos cartões. */
function syncCollapse() {
  const list = cards();
  elements.collapseCards.textContent = collapseLabel(list.map((card) => card.classList.contains('encolhido')));
  elements.collapseCards.disabled = list.length === 0;
}

/** Encolher deixa só o tópico e a primeira linha; o cabeçalho de cada cartão alterna um só. */
elements.collapseCards.addEventListener('click', () => {
  const list = cards();
  if (list.length === 0) return;
  const collapse = list.some((card) => !card.classList.contains('encolhido'));
  for (const card of list) setCollapsed(card, collapse);
  syncCollapse();
});

// Acompanhar o fim da transcrição vale só perto do fim: rolar para cima pausa, voltar ao fim retoma.
elements.transcript.addEventListener('scroll', () => {
  const near = isNearEnd(elements.transcript);
  if (near && !elements.autoscroll.checked) setFollow(true, { scroll: false });
  else if (!near && elements.autoscroll.checked) setFollow(false);
});
elements.autoscroll.addEventListener('change', () => setFollow(elements.autoscroll.checked));
elements.resumeFollow.addEventListener('click', () => setFollow(true));

// Exportar ou copiar sem nada para exportar fica desabilitado (aria-disabled) com a razão no title.
const EXPORT_HINTS = {
  transcript: 'Ainda não há transcrição para copiar.',
  answers: 'Ainda não há respostas para exportar.',
  answer: 'Ainda não há resposta para copiar.',
  minutes: 'Ainda não há o que salvar: a reunião não tem falas, respostas nem cartões.',
};
function setAvailable(node, available, hint) {
  node.dataset.title ??= node.title;
  node.title = available ? node.dataset.title : hint;
  if (available) node.removeAttribute('aria-disabled');
  else node.setAttribute('aria-disabled', 'true');
}
function syncExports() {
  const view = exportView(lastState);
  const hasAnswer = Boolean(elements.answer.querySelector('.body')?.textContent.trim());
  setAvailable(elements.copyTranscript, view.transcript, EXPORT_HINTS.transcript);
  setAvailable(elements.copyAnswer, view.answers || hasAnswer, EXPORT_HINTS.answer);
  setAvailable(elements.exportAnswers, view.answers, EXPORT_HINTS.answers);
  for (const node of [elements.copyMinutes, elements.downloadMinutes, elements.reviewCopy, elements.reviewDownload]) {
    setAvailable(node, view.minutes, EXPORT_HINTS.minutes);
  }
}

/** Trecho da base na tela antes do modelo responder (busca local, instantanea). */
function previewBlock(preview) {
  const box = document.createElement('div');
  box.className = 'preview';
  const label = document.createElement('div');
  label.className = 'preview-label';
  label.textContent = 'da sua base, agora:';
  box.append(label);
  for (const trecho of preview) {
    const item = document.createElement('div');
    item.className = 'preview-item';
    const origem = document.createElement('span');
    origem.className = 'preview-source';
    origem.textContent = trecho.heading ? `${trecho.heading} · ${trecho.source}` : trecho.source;
    const texto = document.createElement('div');
    texto.textContent = trecho.text;
    item.append(origem, texto);
    box.append(item);
  }
  return box;
}

function stopAnswerTimer() {
  clearInterval(answerTimer);
  answerTimer = null;
}

/** A resposta anterior some da frente, mas não da tela: um nível, recolhida, no fim da área. */
function previousBlock({ question, text }) {
  const box = document.createElement('details');
  box.className = 'previous';
  const summary = document.createElement('summary');
  summary.textContent = 'Resposta anterior';
  const body = document.createElement('div');
  body.className = 'previous-body';
  if (question) {
    const asked = document.createElement('div');
    asked.className = 'previous-question';
    asked.textContent = question;
    body.append(asked);
  }
  body.append(text);
  box.append(summary, body);
  return box;
}

/** Peças que chegam depois (fontes, erro) entram antes da "Resposta anterior", que fica por último. */
function appendAnswerPart(node) {
  if (previousBox?.isConnected) previousBox.before(node);
  else elements.answer.append(node);
}

function startAnswer({ id, question, trigger, action, preview, segmentId, segmentAt }) {
  const before = elements.answer.querySelector('.body');
  const previous = previousAnswer({ question: elements.answer.querySelector('.question')?.textContent,
    text: before?.dataset.full || before?.textContent });
  activeAnswerId = id;
  lastQuestion = question;
  startedAt = performance.now();
  elements.answer.replaceChildren();
  elements.answer.scrollTop = 0;
  elements.answer.classList.add('streaming');

  const heading = document.createElement('div');
  heading.className = 'question';
  const tag = actionTagLabel(action);
  const prefix = trigger === 'auto' ? 'Detectado' : (tag || 'Você perguntou');
  heading.textContent = `${prefix}: ${question}`;
  heading.title = question;
  answerBadges = document.createElement('div');
  answerBadges.className = 'answer-badges';
  if (tag) {
    const pill = document.createElement('span');
    pill.className = 'pill';
    pill.textContent = tag;
    answerBadges.append(pill);
  }
  const clock = formatClock(segmentAt, lastState?.startedAt);
  if (segmentId && clock) {
    const jump = document.createElement('button');
    jump.type = 'button';
    jump.className = 'ghost';
    jump.textContent = clock;
    jump.title = 'Ir para a fala na transcrição';
    jump.addEventListener('click', () => features?.jumpToSegment(segmentId));
    answerBadges.append(jump);
  }
  answerBody = document.createElement('div');
  answerBody.className = 'body';
  answerRaw = '';
  elements.answer.append(heading, answerBadges, answerBody);
  if (preview?.length) elements.answer.append(previewBlock(preview));
  previousBox = previous ? previousBlock(previous) : null;
  if (previousBox) elements.answer.append(previousBox);
  stopAnswerTimer();
  elements.answerMeta.title = '';
  elements.answerMeta.textContent = answerWaitLabel(0);
  answerTimer = setInterval(() => { elements.answerMeta.textContent = answerWaitLabel((performance.now() - startedAt) / 1000); }, 1000);
}

function appendDelta(delta) {
  if (!answerBody) return;
  // O texto cru fica em answerRaw: ler de volta do DOM perderia a quebra de linha entre manchete e detalhe.
  answerRaw += delta;
  const { headline, remainder, full } = splitAnswer(answerRaw);
  // A primeira linha é a resposta falável: já nasce com o estilo de manchete, mesmo em resposta de uma linha só.
  const first = document.createElement('div');
  first.className = 'headline';
  first.textContent = headline;
  answerBody.replaceChildren(first);
  if (remainder !== null) {
    const rest = document.createElement('div');
    rest.textContent = remainder;
    answerBody.append(rest);
  }
  answerBody.dataset.full = full;
  // Sem rolagem automática: a primeira linha (o que falar) fica no topo, onde ele a vê.
}

/** Aviso dentro da resposta (modelo fora do ar, tempo esgotado, erro) com [Tentar de novo]. */
function answerNotice({ tone, message, retry }) {
  const box = document.createElement('div');
  box.className = `notice ${tone === 'error' ? 'error' : 'warn'}`;
  box.setAttribute('role', tone === 'error' ? 'alert' : 'status');
  const text = document.createElement('span');
  text.textContent = message;
  box.append(text);
  if (retry && lastQuestion) {
    const again = document.createElement('button');
    again.type = 'button';
    again.textContent = 'Tentar de novo';
    again.addEventListener('click', async () => {
      again.disabled = true;
      try { await post('/api/ask', { question: lastQuestion.slice(0, 4000) }); }
      catch (error) { again.disabled = false; notify({ level: 'error', message: error.message }); }
    });
    box.append(again);
  }
  return box;
}

function endAnswer(payload) {
  if (payload.id !== activeAnswerId) return;
  stopAnswerTimer();
  elements.answer.classList.remove('streaming');
  activeAnswerId = null;
  const outcome = answerOutcome(payload);
  elements.answerMeta.title = '';
  if (outcome.message) { const notice = answerNotice(outcome); if (answerBody) answerBody.after(notice); else appendAnswerPart(notice); }
  syncExports();
  if (payload.aborted) {
    elements.answerMeta.textContent = outcome.meta;
    return;
  }
  elements.answerMeta.textContent = answerDoneLabel((performance.now() - startedAt) / 1000);
  const output = payload.usage?.output;
  if (output) elements.answerMeta.title = `${output} tokens de saída${payload.usage.cacheRead ? `, ${payload.usage.cacheRead} reaproveitados` : ''}`;
  if (answerBadges?.isConnected) {
    const eng = document.createElement('span');
    eng.className = payload.engine === 'deepseek' ? 'pill engine-remote' : 'pill';
    eng.textContent = engineTagLabel(payload.engine, payload.fallbackReason);
    const prov = document.createElement('span');
    prov.className = 'pill';
    prov.textContent = payload.sources?.length ? 'Da sua base' : 'Análise IA';
    answerBadges.append(eng, prov);
  }
  if (payload.sources?.length) {
    const sources = document.createElement('div');
    sources.className = 'sources';
    sources.textContent = `base: ${[...new Set(payload.sources)].join(', ')}`;
    appendAnswerPart(sources);
  }
}

const INSIGHT_GROUPS = [
  ['decisions', 'Decisões'],
  ['commitments', 'Compromissos'],
  ['openQuestions', 'Em aberto'],
  ['risks', 'Riscos e objeções'],
];

function topicChips(topics) {
  const group = document.createElement('div');
  group.className = 'insight-group';
  const label = document.createElement('div');
  label.className = 'label';
  label.textContent = 'Assuntos em jogo';
  const chips = document.createElement('div');
  chips.className = 'chips';
  for (const topic of topics) {
    const wrap = document.createElement('span');
    wrap.className = 'chip-wrap';
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = `chip ${topic.kind}`;
    chip.textContent = topic.pinned || topic.focus ? `★ ${topic.label}` : topic.label;
    chip.title = 'preparar cartão de assunto';
    chip.disabled = briefPending;
    chip.addEventListener('click', () => requestBriefing(topic.label));
    wrap.append(chip);
    if (topic.id) {
      const pin = document.createElement('button');
      pin.type = 'button';
      pin.className = 'ghost chip-action';
      pin.textContent = '★';
      pin.title = 'Fixar ou desafixar tema no Radar';
      pin.setAttribute('aria-pressed', String(Boolean(topic.pinned || topic.focus)));
      pin.addEventListener('click', () => void features?.mutateRadar({ action: 'pin', field: 'topics', id: topic.id }));
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'ghost chip-action';
      del.textContent = '×';
      del.title = 'Dispensar assunto';
      del.addEventListener('click', () => void features?.mutateRadar({ action: 'dismiss', field: 'topics', id: topic.id }));
      wrap.append(pin, del);
    }
    chips.append(wrap);
  }
  group.append(label, chips);
  return group;
}

function insightGroup(title, items, field) {
  const group = document.createElement('div');
  group.className = 'insight-group';
  const label = document.createElement('div');
  label.className = 'label';
  label.textContent = title;
  const list = document.createElement('ul');
  for (const item of items) {
    const li = document.createElement('li');
    li.textContent = item.text;
    if (item.owner) {
      const owner = document.createElement('span');
      owner.className = 'owner';
      const due = item.due ? `, ${item.due}` : '';
      owner.textContent = ` — ${item.owner}${due}`;
      li.append(owner);
    }
    const tools = document.createElement('span');
    tools.className = 'insight-item-tools';
    const clock = formatClock(item.segmentAt, lastState?.startedAt);
    if (item.segmentId && clock) {
      const jump = document.createElement('button');
      jump.type = 'button';
      jump.className = 'ghost';
      jump.textContent = clock;
      jump.title = 'Ir para a fala na transcrição';
      jump.addEventListener('click', () => features?.jumpToSegment(item.segmentId));
      tools.append(jump);
    }
    if (item.id && field === 'openQuestions') {
      const done = document.createElement('button');
      done.type = 'button';
      done.className = 'ghost';
      done.textContent = '✓';
      done.title = 'Marcar como resolvida';
      done.addEventListener('click', () => void features?.mutateRadar({ action: 'resolve', field, id: item.id }));
      tools.append(done);
    }
    if (item.id) {
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'ghost';
      del.textContent = '×';
      del.title = 'Dispensar item';
      del.addEventListener('click', () => void features?.mutateRadar({ action: 'dismiss', field, id: item.id }));
      tools.append(del);
    }
    if (tools.childElementCount > 0) li.append(' ', tools);
    list.append(li);
  }
  group.append(label, list);
  return group;
}

function renderInsights(state) {
  const blocks = [];
  if (state.topics?.length) blocks.push(topicChips(state.topics));
  for (const [field, title] of INSIGHT_GROUPS) {
    const items = state[field] ?? [];
    if (items.length > 0) blocks.push(insightGroup(title, items, field));
  }

  if (blocks.length === 0) {
    const placeholder = document.createElement('p');
    placeholder.className = 'placeholder';
    placeholder.textContent = radarText.insights;
    blocks.push(placeholder);
  }
  elements.insights.replaceChildren(...blocks);
  const summary = insightsSummary(state);
  elements.insightsSummary.hidden = !summary;
  elements.insightsSummary.textContent = summary ? `O que a reunião já produziu: ${summary} ↓` : '';
  features?.onInsightsRendered(state);
}

/**
 * Cartão novo entra no topo; se o usuário já rolou, a leitura não pula: compensa a posição
 * de um cartão à vista (ou a altura total) e avisa com "novo cartão ↑".
 */
function withRadarAnchor(mutate) {
  const body = elements.radarBody;
  if (body.scrollTop <= 0) { mutate(); return; }
  const top = body.getBoundingClientRect().top;
  const anchor = [...body.querySelectorAll('.ctx-item'), ...cards()].find((card) => card.getBoundingClientRect().bottom > top);
  const anchorTop = anchor?.getBoundingClientRect().top;
  const height = body.scrollHeight;
  mutate();
  const moved = anchor?.isConnected
    ? { before: anchorTop, after: anchor.getBoundingClientRect().top }
    : { before: height, after: body.scrollHeight };
  body.scrollTop = anchoredScrollTop({ scrollTop: body.scrollTop, ...moved });
  elements.newCard.hidden = !showNewCardNotice(body.scrollTop);
}
elements.radarBody.addEventListener('scroll', () => { if (!showNewCardNotice(elements.radarBody.scrollTop)) elements.newCard.hidden = true; });
elements.newCard.addEventListener('click', () => { elements.radarBody.scrollTop = 0; elements.newCard.hidden = true; });
elements.insightsSummary.addEventListener('click', () => {
  const offset = elements.insightsSection.getBoundingClientRect().top - elements.radarBody.getBoundingClientRect().top;
  elements.radarBody.scrollTop += offset - 12;
});

/** Seção "Contexto agora": estados (desligado, base vazia, aguardando) e a lista; itens reaproveitam o nó para a rolagem não pular. */
function renderContext() {
  let view = contextSectionView(lastState, contextItems.length);
  if (view.mode === 'off' && contextItems.length > 0) {
    // Interruptor desligado: os itens antigos não voltam como se fossem atuais nem vão para o agente.
    contextItems = [];
    contextOpen.clear();
    contextExpanded = false;
    view = contextSectionView(lastState, 0);
  }
  elements.contextText.hidden = view.mode === 'items';
  elements.contextText.textContent = view.text;
  const shown = view.mode === 'items' ? (contextExpanded ? contextItems : contextItems.slice(0, CONTEXT_VISIBLE)) : [];
  const nodes = shown.map((item) => {
    let node = contextNodes.get(item.id);
    if (!node) { node = contextNode(item); contextNodes.set(item.id, node); }
    node.classList.toggle('aberto', contextOpen.has(item.id));
    node.querySelector('.ctx-toggle').setAttribute('aria-expanded', String(contextOpen.has(item.id)));
    return node;
  });
  const keep = new Set(contextItems.map((item) => item.id));
  for (const id of [...contextNodes.keys()]) if (!keep.has(id)) contextNodes.delete(id);
  const focused = document.activeElement;
  const refocus = focused instanceof HTMLElement && elements.contextList.contains(focused)
    ? { id: focused.closest('.ctx-item')?.dataset.id, selector: focused.classList.contains('ctx-toggle') ? '.ctx-toggle' : '.ghost' } : null;
  elements.contextList.replaceChildren(...nodes);
  // replaceChildren tira o foco de quem estava focado: devolve ao mesmo botão do mesmo item.
  if (refocus?.id) [...elements.contextList.children].find((node) => node.dataset.id === refocus.id)?.querySelector(refocus.selector)?.focus();
  const more = contextMoreLabel(view.mode === 'items' ? contextItems.length : 0, contextExpanded);
  elements.contextMore.hidden = !more;
  elements.contextMore.textContent = more;
  elements.contextMore.setAttribute('aria-expanded', String(contextExpanded));
}

function contextNode(item) {
  const view = contextItemView(item);
  const article = document.createElement('article');
  article.className = 'ctx-item';
  article.dataset.id = view.id;
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'ctx-toggle';
  toggle.title = 'Mostrar ou recolher o trecho';
  toggle.textContent = view.title;
  toggle.addEventListener('click', () => {
    if (contextOpen.has(view.id)) contextOpen.delete(view.id); else contextOpen.add(view.id);
    renderContext();
  });
  const meta = document.createElement('div');
  meta.className = 'ctx-meta';
  meta.append(view.source);
  if (view.confidential) {
    const badge = document.createElement('span');
    badge.className = 'badge';
    badge.textContent = 'confidencial';
    meta.append(badge);
  }
  article.append(toggle, meta);
  if (view.snippet) {
    const snippet = document.createElement('p');
    snippet.className = 'ctx-snippet';
    snippet.textContent = view.snippet;
    article.append(snippet);
  }
  const foot = document.createElement('div');
  foot.className = 'ctx-foot';
  const why = document.createElement('span');
  why.className = 'ctx-why';
  why.textContent = view.why;
  const ask = document.createElement('button');
  ask.type = 'button';
  ask.className = 'ghost';
  ask.textContent = 'Perguntar';
  ask.title = 'Põe o assunto no campo de pergunta; não envia sozinho';
  ask.addEventListener('click', () => {
    elements.askInput.value = view.question;
    elements.askInput.focus();
    elements.askInput.setSelectionRange?.(view.question.length, view.question.length);
  });
  foot.append(why, ask);
  article.append(foot);
  return article;
}

function addContext(payload) {
  if (lastState?.sessionId && payload.sessionId && payload.sessionId !== lastState.sessionId) return;
  const items = (payload.items ?? []).map((item) => ({ ...item, entryId: payload.entryId }));
  withRadarAnchor(() => { contextItems = mergeContextItems(contextItems, items); renderContext(); });
}

/** Fala retratada (eco): os itens que ela gerou saem da tela. */
function retractContext(ids) {
  const kept = dropRetractedContext(contextItems, ids);
  if (kept.length === contextItems.length) return;
  contextItems = kept;
  renderContext();
}

function resetContext() {
  contextItems = [];
  contextExpanded = false;
  contextOpen.clear();
  contextNodes.clear();
  renderContext();
}

elements.contextMore.addEventListener('click', () => { contextExpanded = !contextExpanded; renderContext(); });

/** Cartão de assunto em texto corrido, na ordem em que ele usaria falando. */
function textoDoCartao(card) {
  const linhas = [card.headline, ...(card.points ?? []).map((ponto) => `- ${ponto}`)];
  if (card.authority) linhas.push(`Autoridade: ${card.authority}`);
  return linhas.filter(Boolean).join('\n');
}

function addBriefing(card) {
  // Regerar o mesmo assunto troca o cartão (sem duplicata) e preserva se ele estava recolhido.
  const previous = elements.briefings.querySelector(`[data-topic="${CSS.escape(card.topic)}"]`);
  // Reconexão do SSE reenvia os cartões: o idêntico (mesmo assunto e mesmo instante) não reordena nem avisa de novo.
  if (previous && card.at != null && previous.dataset.at === String(card.at)) return;
  const collapsed = previous?.classList.contains('encolhido') ?? false;
  withRadarAnchor(() => {
    if (briefingCount === 0) elements.briefings.replaceChildren();
    briefingCount += 1;
    previous?.remove();
    elements.briefings.prepend(briefingNode(card, collapsed));
  });
  syncCollapse();
}

function briefingNode(card, collapsed) {
  const article = document.createElement('article');
  article.className = `card ${card.kind ?? 'tecnico'}`;
  article.dataset.topic = card.topic;
  if (card.at != null) article.dataset.at = String(card.at);

  const topic = document.createElement('div');
  topic.className = 'topic';
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'topic-toggle';
  toggle.title = 'Encolher ou expandir este cartão';
  const name = document.createElement('span');
  name.className = 'name';
  name.textContent = card.topic;
  toggle.append(name);
  if (!card.grounded) {
    const badge = document.createElement('span');
    badge.className = 'badge';
    badge.textContent = 'sem fonte na sua base';
    toggle.append(badge);
  }
  toggle.addEventListener('click', () => { setCollapsed(article, !article.classList.contains('encolhido')); syncCollapse(); });
  const copiarCartao = document.createElement('button');
  copiarCartao.type = 'button';
  copiarCartao.className = 'copy';
  copiarCartao.textContent = 'copiar';
  copiarCartao.title = 'Copiar o texto do cartão (sem selo, rótulo nem marca de arquivo)';
  copiarCartao.addEventListener('click', () => { void copiar(stripCitations(textoDoCartao(card)), copiarCartao, 'copiar'); });
  topic.append(toggle, copiarCartao);
  article.append(topic);

  if (card.headline) {
    const headline = document.createElement('div');
    headline.className = 'headline';
    headline.textContent = card.headline;
    article.append(headline);
  }

  if (card.points?.length) {
    const list = document.createElement('ul');
    for (const point of card.points) {
      const li = document.createElement('li');
      li.textContent = point;
      list.append(li);
    }
    article.append(list);
  }

  for (const [field, tag, cls] of [['authority', 'Autoridade:', 'authority']]) {
    if (!card[field]) continue;
    const row = document.createElement('div');
    row.className = `row ${cls}`;
    const label = document.createElement('span');
    label.className = 'tag';
    label.textContent = `${tag} `;
    row.append(label, document.createTextNode(card[field]));
    article.append(row);
  }

  if (card.sources?.length) {
    const sources = document.createElement('div');
    sources.className = 'sources';
    sources.textContent = `base: ${card.sources.join(', ')}`;
    article.append(sources);
  }

  setCollapsed(article, collapsed);
  return article;
}

/** Botão, chips e mensagem do "Preparar assunto" seguem o pedido em andamento. */
function renderBriefForm() {
  const view = briefFormView({ pending: briefPending, error: briefError });
  elements.briefSubmit.textContent = view.label;
  elements.briefSubmit.disabled = view.disabled;
  elements.briefStatus.textContent = view.message;
  elements.briefStatus.hidden = !view.message;
  for (const chip of elements.insights.querySelectorAll('.chip')) chip.disabled = briefPending;
}

/** true só quando o cartão foi preparado; senão o texto digitado fica e o motivo aparece junto ao formulário. */
async function requestBriefing(topic) {
  if (briefPending) return false;
  briefPending = true;
  briefError = '';
  renderBriefForm();
  try {
    await post('/api/brief', { topic });
    return true;
  } catch (error) {
    briefError = errorMessage(error);
    if (error.code === 'brief_failed') elements.radarNote.hidden = true; // o mesmo aviso já está aqui embaixo
    return false;
  } finally {
    briefPending = false;
    renderBriefForm();
  }
}

// Mensagens passageiras (toasts): info em role=status, erro em role=alert; somem sozinhas e podem ser dispensadas.
let toasts = [];
let toastTimer = null;
const toastNodes = new Map();
const toastKey = (toast) => `${toast.level}|${toast.text}`;

function syncToasts() {
  const live = new Set(toasts.map(toastKey));
  for (const [key, node] of toastNodes) {
    if (!live.has(key)) { node.remove(); toastNodes.delete(key); }
  }
  for (const toast of toasts) {
    const key = toastKey(toast);
    // A mesma mensagem pode chegar antes pelo log do servidor, sem a ação "Abrir pasta": nesse caso o nó é refeito.
    if (toastNodes.has(key)) {
      if (!toast.action || toastNodes.get(key).dataset.action) continue;
      toastNodes.get(key).remove();
      toastNodes.delete(key);
    }
    const node = document.createElement('div');
    node.className = `toast ${toast.level}`;
    const text = document.createElement('span');
    text.className = 'toast-text';
    text.textContent = toast.text;
    const dismiss = document.createElement('button');
    dismiss.type = 'button';
    dismiss.className = 'ghost';
    dismiss.textContent = '×';
    dismiss.setAttribute('aria-label', 'Dispensar mensagem');
    dismiss.addEventListener('click', () => { toasts = toasts.filter((item) => toastKey(item) !== key); syncToasts(); });
    if (toast.action) {
      const act = document.createElement('button');
      act.type = 'button';
      act.className = 'ghost';
      act.textContent = toast.action.label;
      act.addEventListener('click', () => { toast.action.run(); toasts = toasts.filter((item) => toastKey(item) !== key); syncToasts(); });
      node.dataset.action = '1';
      node.append(text, act, dismiss);
    } else node.append(text, dismiss);
    toastNodes.set(key, node);
    (toast.level === 'error' ? elements.toastsError : elements.toastsInfo).append(node);
  }
  clearTimeout(toastTimer);
  if (toasts.length) {
    const next = Math.min(...toasts.map((toast) => toast.until)) - Date.now();
    toastTimer = setTimeout(() => { toasts = pruneToasts(toasts, Date.now()); syncToasts(); }, Math.max(next, 0) + 20);
  }
}

let radarNoteTimer = null;
/** Erro do radar fica no próprio painel do radar, não só na mensagem passageira. */
function showRadarNote(message) {
  elements.radarNote.textContent = message;
  elements.radarNote.hidden = false;
  clearTimeout(radarNoteTimer);
  radarNoteTimer = setTimeout(() => { elements.radarNote.hidden = true; }, RADAR_NOTE_MS);
}

function notify({ level, message, scope, action }) {
  if (!message) return;
  if (scope === 'radar') { showRadarNote(message); return; }
  toasts = addToast(pruneToasts(toasts, Date.now()), { level, text: message, action }, Date.now());
  syncToasts();
}

// Avisos persistentes (faixa sob o cabeçalho): ficam até a causa sumir ou o usuário dispensar.
const alerts = new Map();
let alertsKey = '';

function setAlert(id, alert) { alerts.set(id, alert); renderAlerts(); }
function clearAlert(id) { if (alerts.delete(id)) renderAlerts(); }

function renderAlerts() {
  const key = JSON.stringify([...alerts].map(([id, alert]) => [id, alert.message, alert.tone, alert.detail,
    (alert.actions ?? []).map((action) => [action.label, action.disabled]), alert.dismissible]));
  if (key === alertsKey) return;
  alertsKey = key;
  elements.alerts.hidden = alerts.size === 0;
  elements.alerts.replaceChildren(...[...alerts].map(([id, alert]) => {
    const box = document.createElement('div');
    box.className = `alert ${alert.tone === 'warn' ? 'warn' : ''}`.trim();
    box.setAttribute('role', 'alert');
    const text = document.createElement('span');
    text.className = 'alert-text';
    text.textContent = alert.message;
    if (alert.detail) text.title = alert.detail;
    const actions = document.createElement('span');
    actions.className = 'alert-actions';
    for (const action of alert.actions ?? []) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = action.label;
      button.disabled = Boolean(action.disabled);
      button.addEventListener('click', () => action.run());
      actions.append(button);
    }
    if (alert.dismissible) {
      const dismiss = document.createElement('button');
      dismiss.type = 'button';
      dismiss.className = 'ghost';
      dismiss.textContent = 'Dispensar';
      dismiss.addEventListener('click', () => clearAlert(id));
      actions.append(dismiss);
    }
    box.append(text, actions);
    return box;
  }));
}

async function restartAsr() {
  asrRestarting = true;
  if (lastState) renderStatus(lastState);
  try {
    await post('/api/asr/restart');
    notify({ level: 'info', message: 'Transcrição reiniciada.' });
  } catch (error) { notify({ level: 'error', message: errorMessage(error) }); }
  finally { asrRestarting = false; if (lastState) renderStatus(lastState); }
}

/** Permissão negada ou helper caído: aviso persistente com atalho para os Ajustes (app nativo). */
function showCaptureAlert({ message, pane, detail }) {
  const actions = pane && bridge.available ? [{ label: 'Abrir Ajustes', run: () => bridge.send('openSettings', { pane }) }] : [];
  setAlert('capture', { message, tone: 'error', detail, actions, dismissible: true });
}

const source = new EventSource('/events');
source.addEventListener('reset', () => {
  transcriptIds.clear();
  drafts.clear();
  elements.transcript.replaceChildren();
  setFollow(true, { scroll: false });
  syncTranscriptEmpty();
  stopAnswerTimer();
  elements.answer.replaceChildren();
  elements.answer.classList.remove('streaming');
  elements.answerMeta.textContent = '';
  activeAnswerId = null;
  answerBody = null;
  answerRaw = '';
  previousBox = null;
  briefingCount = 0;
  elements.briefings.replaceChildren(briefingsPlaceholder());
  elements.newCard.hidden = true;
  resetContext();
  features?.onReset();
  renderInsights({});
  syncCollapse();
  syncExports();
  if (lastState) renderAnswerPlaceholder(lastState);
});
source.addEventListener('status', (event) => {
  const state = JSON.parse(event.data);
  if (!state.capturing) clearDrafts();
  renderStatus(state);
});
source.addEventListener('transcript', (event) => addTranscript(JSON.parse(event.data)));
source.addEventListener('partial', (event) => showPartial(JSON.parse(event.data)));
source.addEventListener('retract', (event) => { const ids = JSON.parse(event.data).ids || []; retractLines(ids); retractContext(ids); });
source.addEventListener('answer:start', (event) => startAnswer(JSON.parse(event.data)));
source.addEventListener('answer:delta', (event) => {
  const payload = JSON.parse(event.data);
  if (payload.id === activeAnswerId) appendDelta(payload.delta);
});
source.addEventListener('answer:end', (event) => endAnswer(JSON.parse(event.data)));
source.addEventListener('answer:error', (event) => {
  const payload = JSON.parse(event.data);
  if (payload.id !== activeAnswerId) return;
  stopAnswerTimer();
  elements.answer.classList.remove('streaming');
  elements.answerMeta.textContent = 'erro';
  const error = document.createElement('div');
  error.className = 'error';
  error.textContent = payload.message;
  appendAnswerPart(error);
});
source.addEventListener('insight', (event) => renderInsights(JSON.parse(event.data).state));
source.addEventListener('context', (event) => addContext(JSON.parse(event.data)));
source.addEventListener('context:state', (event) => features?.onContextState(JSON.parse(event.data)));
source.addEventListener('steer', (event) => features?.onSteer(JSON.parse(event.data)));
source.addEventListener('attachment:add', (event) => features?.onAttachmentAdd(JSON.parse(event.data)));
source.addEventListener('attachment:remove', (event) => features?.onAttachmentRemove(JSON.parse(event.data).id));
source.addEventListener('visual', (event) => features?.onVisual(JSON.parse(event.data)));
source.addEventListener('briefing', (event) => addBriefing(JSON.parse(event.data)));
source.addEventListener('log', (event) => notify(JSON.parse(event.data)));
source.addEventListener('alert', (event) => showCaptureAlert(JSON.parse(event.data)));
// EventSource reconecta sozinho; só fechado (401/429) pede recarga. Ao reabrir, o servidor reenvia o estado.
source.onopen = () => clearAlert('connection');
source.onerror = () => {
  const closed = source.readyState === EventSource.CLOSED;
  setAlert('connection', { message: connectionAlert(source.readyState, EventSource.CLOSED), tone: 'warn',
    actions: closed ? [{ label: 'Recarregar', run: () => location.reload() }] : [] });
};

/** Iniciar por cima de uma reunião existente exige confirmação: a anterior é apagada. */
function confirmStart() {
  return !needsStartConfirm(lastState) || window.confirm(NEW_MEETING_CONFIRM);
}

elements.reviewNew.addEventListener('click', async () => {
  if (capturing || !confirmStart()) return;
  try { await post('/api/start'); } catch (error) { if (error.code !== 'cancelled') notify({ level: 'error', message: error.message }); }
});

elements.toggle.addEventListener('click', async (event) => {
  if (ignoreToggle({ now: performance.now(), stoppedAt, detail: event.detail })) return;
  if (!capturing && !confirmStart()) return;
  if (capturing) stoppedAt = performance.now();
  elements.toggle.disabled = true;
  elements.toggle.textContent = capturing ? 'Parando…' : 'Preparando…';
  let sent = false;
  try {
    await post(capturing ? '/api/stop' : '/api/start');
    sent = true;
  } catch (error) {
    if (error.code !== 'cancelled') notify({ level: 'error', message: errorMessage(error) });
  } finally {
    // Pedido aceito: o próximo status redesenha o botão (sem voltar ao estado antigo); o prazo só evita travar se ele não vier.
    if (sent) setTimeout(() => renderControls(lastState), TOGGLE_SETTLE_MS);
    else renderControls(lastState);
  }
});

elements.cancelPrepare.addEventListener('click', async () => {
  elements.cancelPrepare.disabled = true;
  try { await post('/api/stop'); } catch (error) { notify({ level: 'error', message: errorMessage(error) }); }
  finally { elements.cancelPrepare.disabled = false; }
});

elements.kbOpen.addEventListener('click', () => bridge.send('openKnowledgeFolder'));
elements.kbReload.addEventListener('click', async () => {
  elements.kbReload.disabled = true;
  try {
    const synced = Boolean(lastState?.knowledgeSync?.enabled);
    const result = await post(synced ? '/api/knowledge/sync' : '/api/knowledge/reload');
    notify({ level: 'info', message: reloadMessage(result, synced) });
  } catch (error) { notify({ level: 'error', message: errorMessage(error) }); }
  finally { elements.kbReload.disabled = false; }
});

elements.askForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (askPending) return;
  const question = elements.askInput.value.trim();
  const sel = features?.getAskSelection() ?? {};
  askPending = true;
  elements.askSubmit.disabled = true;
  try {
    await post('/api/ask', {
      question,
      ...(sel.selectedIds?.length ? { selectedIds: sel.selectedIds } : {}),
      ...(sel.selectedText ? { selectedText: sel.selectedText } : {}),
      ...(sel.attachmentIds?.length ? { attachmentIds: sel.attachmentIds } : {}),
    });
    if (elements.askInput.value.trim() === question) elements.askInput.value = '';
    features?.clearAttachedSelection();
  } catch (error) {
    notify({ level: 'error', message: errorMessage(error) });
  } finally {
    askPending = false;
    elements.askSubmit.disabled = false;
  }
});

elements.briefForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const topic = elements.briefInput.value.trim();
  if (!topic) return;
  // Só limpa o campo se o cartão foi preparado e o texto não mudou enquanto esperava.
  if (await requestBriefing(topic) && elements.briefInput.value.trim() === topic) elements.briefInput.value = '';
});
elements.briefInput.addEventListener('input', () => { if (briefError) { briefError = ''; renderBriefForm(); } });

async function changeFeature(input, key) {
  const value = input.checked;
  featuresPending = true;
  renderFeatures(lastState);
  try {
    const result = await post('/api/session/features', { [key]: value });
    // O valor confirmado pelo servidor vale já, sem esperar o próximo status.
    if (result?.features && lastState) lastState = { ...lastState, config: { ...lastState.config, ...result.features } };
  } catch (error) { notify({ level: 'error', message: errorMessage(error) }); }
  finally { featuresPending = false; renderFeatures(lastState); }
}
elements.toggleAutoAnswer.addEventListener('change', () => changeFeature(elements.toggleAutoAnswer, 'autoAnswer'));
elements.toggleRadar.addEventListener('change', () => changeFeature(elements.toggleRadar, 'insights'));
elements.toggleContext.addEventListener('change', () => changeFeature(elements.toggleContext, 'liveContext'));

// --- Mandar para agente: diálogo nativo (modal, foco preso, Esc fecha). Nada sai sem prévia, aceite e clique. ---
const agentEls = {
  dialog: document.getElementById('agent-dialog'),
  form: document.getElementById('agent-form'),
  open: document.getElementById('agent-open'),
  reviewOpen: document.getElementById('review-agent'),
  close: document.getElementById('agent-close'),
  cancel: document.getElementById('agent-cancel'),
  configError: document.getElementById('agent-config-error'),
  choices: document.getElementById('agent-choices'),
  workspaces: document.getElementById('agent-workspaces'),
  instruction: document.getElementById('agent-instruction'),
  counter: document.getElementById('agent-counter'),
  minutes: document.getElementById('agent-minutes'),
  previewButton: document.getElementById('agent-preview-button'),
  preview: document.getElementById('agent-preview'),
  notes: document.getElementById('agent-notes'),
  persistence: document.getElementById('agent-persistence'),
  prompt: document.getElementById('agent-prompt'),
  contextBlock: document.getElementById('agent-context-block'),
  context: document.getElementById('agent-context'),
  egress: document.getElementById('agent-egress'),
  egressText: document.getElementById('agent-egress-text'),
  accept: document.getElementById('agent-accept'),
  error: document.getElementById('agent-error'),
  launch: document.getElementById('agent-launch'),
  include: Object.fromEntries(AGENT_INCLUDE_KEYS.map((key) => [key, document.getElementById(`agent-inc-${key}`)])),
};
const agentState = { stage: 'form', preview: null, key: '', opener: null, savedChoice: null, generation: 0, choicesSig: '' };
try { agentState.savedChoice = localStorage.getItem(AGENT_STORAGE_KEY); } catch { /* sem armazenamento: usa o primeiro disponível */ }

function agentSelected() { return agentEls.choices.querySelector('input:checked')?.value ?? ''; }
function agentWorkspace() {
  const value = agentEls.workspaces.querySelector('input:checked')?.value ?? 'new';
  return value === 'new' ? 'new' : Number(value);
}
function agentForm() {
  return { agentId: agentSelected(), instruction: agentEls.instruction.value, minutes: agentEls.minutes.value, workspace: agentWorkspace(),
    include: Object.fromEntries(AGENT_INCLUDE_KEYS.map((key) => [key, agentEls.include[key].checked])) };
}

function radioNode(name, value, label, { checked, disabled, title }) {
  const node = document.createElement('label');
  node.className = 'seg';
  if (title) node.title = title;
  const input = document.createElement('input');
  input.type = 'radio';
  input.name = name;
  input.value = value;
  input.checked = checked;
  input.disabled = disabled;
  const text = document.createElement('span');
  text.textContent = label;
  node.append(input, text);
  return node;
}

/** Agentes e pastas a partir do status; mantém a escolha atual enquanto o diálogo está aberto. */
function renderAgentChoices(keep) {
  agentState.choicesSig = agentChoicesSignature(lastState?.agents);
  const view = agentChoices(lastState?.agents, keep ?? agentState.savedChoice);
  const focused = document.activeElement;
  const refocus = focused instanceof HTMLInputElement && (agentEls.choices.contains(focused) || agentEls.workspaces.contains(focused))
    ? { name: focused.name, value: focused.value } : null;
  agentEls.choices.replaceChildren(...view.items.map((item) => radioNode('agent-id', item.id, item.label,
    { checked: item.id === view.selected, disabled: !item.available, title: item.title })));
  const currentWorkspace = agentEls.workspaces.querySelector('input:checked')?.value ?? 'new';
  const spaces = lastState?.agents?.workspaces ?? [];
  const kept = currentWorkspace === 'new' || spaces.some((item) => String(item.index) === currentWorkspace) ? currentWorkspace : 'new';
  agentEls.workspaces.replaceChildren(radioNode('agent-ws', 'new', 'Nova pasta', { checked: kept === 'new' }),
    ...spaces.map((item) => radioNode('agent-ws', String(item.index), item.label, { checked: String(item.index) === kept })));
  if (refocus) agentEls.form.querySelector(`input[name="${refocus.name}"][value="${refocus.value}"]`)?.focus();
  agentEls.configError.hidden = !view.error;
  agentEls.configError.textContent = view.error ? `Configuração dos agentes: ${view.error}` : '';
}

function applyIncludeView(defaults) {
  const view = agentIncludeView(lastState, contextItems.length);
  for (const key of AGENT_INCLUDE_KEYS) {
    const input = agentEls.include[key];
    input.disabled = view[key].empty;
    if (defaults || view[key].empty) input.checked = view[key].checked;
    input.closest('label').querySelector('em').textContent = view[key].label;
  }
  agentEls.minutes.disabled = !agentEls.include.transcript.checked;
}

function setAgentError(message) {
  agentEls.error.hidden = !message;
  agentEls.error.textContent = message ?? '';
}

function invalidatePreview() {
  agentState.preview = null;
  agentState.key = '';
  agentEls.preview.hidden = true;
  agentEls.persistence.hidden = true;
  agentEls.persistence.textContent = '';
  agentEls.egress.hidden = true;
  agentEls.accept.checked = false;
}

function renderPreview() {
  const preview = agentState.preview;
  agentEls.preview.hidden = !preview;
  agentEls.egress.hidden = !preview?.egress?.meetingContent;
  if (!preview) return;
  agentEls.notes.textContent = `${preview.agent.label} · ${preview.workspaceLabel} · ${agentPreviewNotes(preview).join(' · ')}`;
  const persistenceNote = preview.persistence?.note ?? '';
  agentEls.persistence.hidden = !persistenceNote;
  agentEls.persistence.textContent = persistenceNote;
  agentEls.prompt.textContent = preview.prompt;
  agentEls.contextBlock.hidden = !preview.context;
  agentEls.context.textContent = preview.context;
  agentEls.egressText.textContent = egressWarning(preview.agent.label);
}

function renderAgentActions() {
  const form = agentForm();
  agentEls.counter.textContent = instructionCounter(form.instruction).label;
  agentEls.counter.classList.toggle('over', instructionCounter(form.instruction).over);
  agentEls.minutes.disabled = !agentEls.include.transcript.checked;
  const previewView = agentPreviewButtonView({ stage: agentState.stage, agentId: form.agentId, instruction: form.instruction });
  agentEls.previewButton.textContent = previewView.label;
  agentEls.previewButton.disabled = previewView.disabled;
  const primary = agentPrimaryView({ stage: agentState.stage, preview: agentState.preview, accepted: agentEls.accept.checked });
  agentEls.launch.textContent = primary.label;
  agentEls.launch.disabled = primary.disabled;
  agentEls.launch.setAttribute('aria-busy', String(primary.busy));
  agentEls.cancel.disabled = agentState.stage === 'launching';
  agentEls.close.disabled = agentState.stage === 'launching';
}

/** O botão do cabeçalho só avisa o estado; o motivo de cada agente indisponível aparece no diálogo. */
function renderAgentChrome() {
  const view = agentButtonView(lastState);
  agentEls.open.title = view.title;
  if (!agentEls.dialog.open || agentState.stage === 'launching') return;
  // Só redesenha os rádios quando agentes ou pastas mudaram de fato (senão o foco do teclado se perde a cada status).
  if (agentChoicesSignature(lastState?.agents) !== agentState.choicesSig) renderAgentChoices(agentSelected());
  applyIncludeView(false);
  // Agente que ficou indisponível ou seção que esvaziou muda o formulário: a prévia antiga deixa de valer.
  if (agentState.preview && agentFormKey(agentForm()) !== agentState.key) invalidatePreview();
  renderAgentActions();
}

function onAgentFormChange() {
  if (agentState.preview && agentFormKey(agentForm()) !== agentState.key) invalidatePreview();
  setAgentError('');
  renderAgentActions();
}

function openAgentDialog(opener) {
  if (agentEls.dialog.open) return;
  agentState.opener = opener;
  agentState.generation += 1;
  agentState.stage = 'form';
  invalidatePreview();
  setAgentError('');
  renderAgentChoices(agentState.savedChoice);
  applyIncludeView(true);
  renderAgentActions();
  agentEls.dialog.showModal();
  agentEls.instruction.focus();
}

async function previewAgent({ quiet = false } = {}) {
  const form = agentForm();
  const sent = { generation: agentState.generation, key: agentFormKey(form) };
  agentState.stage = 'previewing';
  invalidatePreview();
  if (!quiet) setAgentError('');
  renderAgentActions();
  try {
    const preview = await post('/api/agent/preview', agentPayload(form));
    // O usuário pode ter editado o formulário ou fechado e reaberto o diálogo enquanto a prévia vinha: descarta.
    if (!isPreviewCurrent(sent, { generation: agentState.generation, key: agentFormKey(agentForm()) })) return;
    agentState.preview = preview;
    agentState.key = sent.key;
    renderPreview();
    agentEls.preview.scrollIntoView?.({ block: 'nearest' });
  } catch (error) { if (sent.generation === agentState.generation) setAgentError(agentErrorView(error).text); }
  finally { if (sent.generation === agentState.generation) { agentState.stage = 'form'; renderAgentActions(); } }
}

async function launchAgent() {
  const preview = agentState.preview;
  if (!preview || agentState.stage === 'launching') return;
  agentState.stage = 'launching';
  setAgentError('');
  renderAgentActions();
  try {
    const result = await post('/api/agent/launch', { previewId: preview.previewId, confirmEgress: agentEls.accept.checked });
    try { localStorage.setItem(AGENT_STORAGE_KEY, preview.agent.id); agentState.savedChoice = preview.agent.id; } catch { /* sem armazenamento */ }
    agentState.stage = 'form';
    agentEls.instruction.value = '';
    invalidatePreview();
    agentEls.dialog.close();
    notify({ level: 'info', message: agentSuccessText(result),
      action: { label: 'Abrir pasta', run: () => post('/api/agent/reveal', { folderId: result.folderId }).catch((error) => notify({ level: 'error', message: errorMessage(error) })) } });
  } catch (error) {
    const view = agentErrorView(error);
    agentState.stage = 'form';
    if (view.repreview) { invalidatePreview(); await previewAgent({ quiet: true }); setAgentError(view.text); }
    else { setAgentError(view.text); renderAgentActions(); }
  }
}

agentEls.open.addEventListener('click', () => openAgentDialog(agentEls.open));
agentEls.reviewOpen.addEventListener('click', () => openAgentDialog(agentEls.reviewOpen));
agentEls.close.addEventListener('click', () => { if (agentState.stage !== 'launching') agentEls.dialog.close(); });
// Form method=dialog fecharia o diálogo com Enter no campo de minutos: aqui nada submete.
agentEls.form.addEventListener('submit', (event) => event.preventDefault());
agentEls.cancel.addEventListener('click', () => agentEls.dialog.close());
agentEls.previewButton.addEventListener('click', () => previewAgent());
agentEls.launch.addEventListener('click', launchAgent);
agentEls.accept.addEventListener('change', renderAgentActions);
agentEls.minutes.addEventListener('blur', () => { agentEls.minutes.value = String(clampMinutes(agentEls.minutes.value)); onAgentFormChange(); });
for (const node of [agentEls.instruction, agentEls.minutes, agentEls.choices, agentEls.workspaces, ...Object.values(agentEls.include)]) {
  node.addEventListener('input', onAgentFormChange);
  node.addEventListener('change', onAgentFormChange);
}
// Enquanto o pedido está sendo aberto, Esc não fecha; fora disso fecha e devolve o foco a quem abriu.
agentEls.dialog.addEventListener('cancel', (event) => { if (agentState.stage === 'launching') event.preventDefault(); });
agentEls.dialog.addEventListener('close', () => { const opener = agentState.opener; agentState.opener = null; if (opener?.isConnected && !opener.hidden) opener.focus(); else agentEls.open.focus(); });
document.addEventListener('keydown', (event) => {
  if (!isAgentShortcut(event) || agentEls.dialog.open) return;
  event.preventDefault();
  openAgentDialog(document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : agentEls.open);
});

// ⌘↵ responde à última fala, só a partir do formulário de perguntas e sem repetir com a tecla segurada.
document.addEventListener('keydown', (event) => {
  const action = shortcutAction(event, elements.askForm);
  if (!action) return;
  event.preventDefault();
  if (action === 'submit') elements.askForm.requestSubmit();
});

features = initDeixaFeatures({
  post,
  bridge,
  notify,
  copyAction: copiar,
  elements,
  getState: () => lastState,
  openAgentWithSelection: (selectedText) => {
    openAgentDialog(agentEls.open);
    if (selectedText && !agentEls.instruction.value.trim()) {
      agentEls.instruction.value = `Use este trecho da reunião como foco:\n${selectedText.slice(0, 1200)}`;
      onAgentFormChange();
    }
  },
});

syncCollapse();
syncTranscriptEmpty();
syncExports();
