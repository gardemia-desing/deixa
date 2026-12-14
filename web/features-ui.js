import {
  engineButtonView, engineTagLabel, errorMessage, formatClock, isSearchShortcut,
  matchesSearch, readinessView, selectionChipLabel, toggleSelection,
} from './meeting-ui.js';

const SIGNAL_LABELS = {
  objecao: 'Objeção',
  contradicao: 'Contradição',
  oportunidade: 'Oportunidade',
  ponto_cego: 'Ponto cego',
};

/** Converte string SVG confiável do servidor local em nó DOM sem montar HTML bruto. */
function mountSvg(container, svgString) {
  const doc = new DOMParser().parseFromString(svgString, 'image/svg+xml');
  const root = doc.documentElement;
  if (!root || root.tagName.toLowerCase() !== 'svg' || doc.querySelector('parsererror')) return;
  container.replaceChildren(document.importNode(root, true));
}

/** Renderiza SVG em PNG 2x (data URL) via canvas local para cópia rápida na call. */
async function svgToPng(svgString) {
  const blob = new Blob([svgString], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    await new Promise((resolve, reject) => { img.onload = resolve; img.onerror = reject; img.src = url; });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, img.naturalWidth * 2);
    canvas.height = Math.max(1, img.naturalHeight * 2);
    const ctx = canvas.getContext('2d');
    ctx.scale(2, 2);
    ctx.drawImage(img, 0, 0);
    return canvas.toDataURL('image/png');
  } finally {
    URL.revokeObjectURL(url);
  }
}

function bytesToBase64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

function collectRefs() {
  const el = id => document.getElementById(id);
  return {
    modeSelect: el('meeting-mode'), engineBtn: el('engine-toggle'), toggleSteering: el('toggle-steering'),
    searchOpen: el('search-open'), searchBar: el('search-bar'), searchInput: el('search-input'),
    searchCount: el('search-count'), searchClose: el('search-close'), filterGroup: el('transcript-filter'),
    attachOpen: el('attach-open'), attachFile: el('attach-file'), attachmentsStrip: el('attachments-strip'),
    selectionBar: el('selection-bar'), selectionCount: el('selection-count'), selectionPopover: el('selection-popover'),
    askContextChip: el('ask-context-chip'), askContextText: el('ask-context-text'), askContextClear: el('ask-context-clear'),
    presets: el('ask-presets'), visualsRail: el('visuals-rail'),
    radarReadiness: el('radar-readiness'), radarTheme: el('radar-theme'), radarGoal: el('radar-goal'),
    radarBriefForm: el('radar-brief-form'), radarClarify: el('radar-clarify'), radarClarifyQ: el('radar-clarify-q'),
    radarClarifyWhy: el('radar-clarify-why'), radarClarifyOpts: el('radar-clarify-opts'),
    radarClarifyInput: el('radar-clarify-input'), radarClarifySend: el('radar-clarify-send'),
    radarClarifySkip: el('radar-clarify-skip'), radarClarifyMute: el('radar-clarify-mute'),
    steerSection: el('steer-section'), steerBody: el('steer-body'), steerNow: el('steer-now'),
    signalsSection: el('signals-section'), signalsList: el('signals-list'), briefAddTopic: el('brief-add-topic'),
    engineDialog: el('engine-dialog'), engineStatusText: el('engine-status-text'),
    engineConfirmCheck: el('engine-confirm-check'), engineActivate: el('engine-activate'),
    engineBackLocal: el('engine-back-local'), engineClose: el('engine-close'),
    visualDialog: el('visual-dialog'), visualStageTitle: el('visual-stage-title'),
    visualStageCanvas: el('visual-stage-canvas'), visualThemeToggle: el('visual-theme-toggle'),
    visualCopyPng: el('visual-copy-png'), visualOpenWindow: el('visual-open-window'),
    visualDownloadSvg: el('visual-download-svg'), visualRefineForm: el('visual-refine-form'),
    visualRefineInput: el('visual-refine-input'), visualRefineSubmit: el('visual-refine-submit'),
    visualClose: el('visual-close'),
  };
}

function makeGhostBtn(label, title, onClick, ariaLabel) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'ghost';
  btn.textContent = label;
  if (title) btn.title = title;
  if (ariaLabel) btn.setAttribute('aria-label', ariaLabel);
  btn.addEventListener('click', (event) => { event.stopPropagation(); onClick(event, btn); });
  return btn;
}

function buildLineTools(entry, runAction) {
  const tools = document.createElement('span');
  tools.className = 'line-tools';
  tools.append(
    makeGhostBtn('Insight', 'Gerar insight rápido sobre esta fala', () => runAction('insight', { directIds: [entry.id] })),
    makeGhostBtn('Responder', 'Responder a esta fala agora', () => runAction('answer', { directIds: [entry.id] })),
    makeGhostBtn('Diagrama', 'Desenhar um diagrama deste ponto', () => runAction('visual', { directIds: [entry.id], question: entry.text.slice(0, 240) })),
  );
  return tools;
}

function buildAttachmentCard(att, { inline = false, startedAt, onInsight, onDelete, onToggle }) {
  const card = document.createElement('div');
  card.className = inline ? 'att-card att-inline' : 'att-card';
  card.dataset.attId = att.id;
  card.dataset.speaker = 'attachment';
  if (att.kind === 'image') {
    const thumb = document.createElement('img');
    thumb.className = 'att-thumb';
    thumb.src = `/api/attachments/${att.id}`;
    thumb.alt = att.name;
    card.append(thumb);
  }
  const info = document.createElement('div');
  info.className = 'att-info';
  const title = document.createElement('strong');
  const clock = formatClock(att.at, startedAt);
  title.textContent = `${att.name}${clock ? ` · ${clock}` : ''}`;
  info.append(title);
  if (att.textPreview) {
    const prev = document.createElement('span');
    prev.className = 'att-preview';
    prev.textContent = att.textPreview;
    info.append(prev);
  }
  const actions = document.createElement('div');
  actions.className = 'att-actions';
  actions.append(
    makeGhostBtn('Insight', 'Gerar insight sobre este anexo', () => onInsight(att)),
    makeGhostBtn('×', 'Remover anexo', () => onDelete(att), `Remover ${att.name}`),
  );
  card.append(info, actions);
  card.addEventListener('click', () => onToggle(att.id));
  return card;
}

function buildSteerCard(move, { latest, startedAt, copyAction }) {
  const box = document.createElement('article');
  box.className = latest ? 'steer-card' : 'steer-card past';
  const meta = document.createElement('div');
  meta.className = 'steer-meta';
  const clock = formatClock(move.at, startedAt);
  meta.textContent = `${engineTagLabel(move.engine, move.fallbackReason)}${clock ? ` · ${clock}` : ''}`;
  box.append(meta);
  if (move.pulse) {
    const pulse = document.createElement('p');
    pulse.className = 'steer-pulse';
    pulse.textContent = move.pulse;
    box.append(pulse);
  }
  const rows = [
    move.deepen && { tag: 'Aprofundar', text: move.deepen.ask, sub: move.deepen.reveals },
    move.open && { tag: 'Abrir', text: move.open.ask, sub: move.open.why },
    move.bridge && { tag: 'Ponte', text: move.bridge.line, sub: move.bridge.to ? `→ ${move.bridge.to}` : '' },
  ].filter(Boolean);
  for (const row of rows) {
    const item = document.createElement('div');
    item.className = 'steer-row';
    const head = document.createElement('div');
    head.className = 'steer-row-head';
    const label = document.createElement('span');
    label.className = 'tag';
    label.textContent = row.tag;
    const cp = makeGhostBtn('copiar', 'Copiar sugestão', (_e, btn) => copyAction(row.text, btn, 'copiar'));
    head.append(label, cp);
    const body = document.createElement('div');
    body.className = 'steer-text';
    body.textContent = row.text;
    item.append(head, body);
    if (row.sub) {
      const sub = document.createElement('div');
      sub.className = 'steer-sub';
      sub.textContent = row.sub;
      item.append(sub);
    }
    box.append(item);
  }
  return box;
}

function buildSignalNode(sig, { startedAt, onJump, onDismiss }) {
  const item = document.createElement('div');
  item.className = 'signal-item';
  const head = document.createElement('div');
  head.className = 'signal-head';
  const badge = document.createElement('span');
  badge.className = 'badge';
  badge.textContent = SIGNAL_LABELS[sig.kind] ?? 'Sinal';
  head.append(badge);
  const clock = formatClock(sig.segmentAt, startedAt);
  if (sig.segmentId && clock) {
    head.append(makeGhostBtn(clock, 'Ir para a fala na transcrição', () => onJump(sig.segmentId)));
  }
  head.append(makeGhostBtn('×', 'Dispensar sinal', () => onDismiss(sig.id), 'Dispensar sinal'));
  const txt = document.createElement('p');
  txt.textContent = sig.text;
  item.append(head, txt);
  return item;
}

function buildVisualCard(vis, { theme, onShow, onCopy }) {
  const card = document.createElement('article');
  card.className = 'visual-card';
  const head = document.createElement('div');
  head.className = 'visual-head';
  const title = document.createElement('strong');
  title.textContent = vis.title;
  const tools = document.createElement('span');
  tools.className = 'head-tools';
  tools.append(
    makeGhostBtn('Apresentar', 'Abrir em tela limpa para mostrar na call', () => onShow(vis)),
    makeGhostBtn('Copiar PNG', 'Copiar diagrama como imagem PNG', (_e, btn) => onCopy(vis, btn)),
  );
  head.append(title, tools);
  const frame = document.createElement('div');
  frame.className = 'visual-frame';
  mountSvg(frame, theme === 'light' ? vis.svgLight : vis.svgDark);
  card.append(head, frame);
  return card;
}

function renderEngineDialogView(refs, state) {
  const eng = state?.engine ?? {};
  const remote = eng.active === 'deepseek';
  const sessionOpen = Boolean(state?.phase && state.phase !== 'idle');
  const cache = eng.cache ?? {};
  const parts = [
    remote ? 'Modo atual: DeepSeek (sessão pública).' : 'Modo atual: Local (Gemma 4 no seu Mac).',
    !sessionOpen && !remote ? 'Inicie a captura primeiro para autorizar o DeepSeek nesta sessão.' : '',
    eng.remoteConfigured ? 'Chave DeepSeek disponível.' : 'Chave DeepSeek ausente — configure em Deixa → Chave DeepSeek (Keychain).',
    eng.remoteCooldownSec > 0 ? `Em pausa por falha recente (${eng.remoteCooldownSec} s); usando Local.` : '',
    cache.cacheHits > 0 ? `Cache reaproveitado: ${cache.cacheHits} vezes (${cache.cacheReadTokens} tokens).` : '',
  ].filter(Boolean);
  refs.engineStatusText.textContent = parts.join(' ');
  refs.engineBackLocal.hidden = !remote;
  refs.engineActivate.hidden = remote;
  const canEnable = !remote && sessionOpen && Boolean(eng.remoteConfigured);
  refs.engineConfirmCheck.disabled = !canEnable;
  refs.engineActivate.disabled = !canEnable || !refs.engineConfirmCheck.checked;
}

function positionPopover(popover, rect) {
  popover.hidden = false;
  const popW = popover.offsetWidth || 320;
  const left = Math.min(window.innerWidth - popW - 12, Math.max(12, rect.left));
  const top = rect.top > 56 ? rect.top - 44 : rect.bottom + 8;
  popover.style.left = `${Math.round(left)}px`;
  popover.style.top = `${Math.round(top)}px`;
}

function resolveActionSelection(ui, opts) {
  if (opts.directIds) return { selectedIds: opts.directIds, selectedText: '', attachmentIds: [] };
  if (opts.directAttachmentIds) return { selectedIds: [], selectedText: '', attachmentIds: opts.directAttachmentIds };
  if (opts.overrideText) return { selectedIds: [...ui.selectedIds], selectedText: opts.overrideText, attachmentIds: [...ui.selectedAttachments] };
  if (ui.attachedSelection) return ui.attachedSelection;
  return { selectedIds: [...ui.selectedIds], selectedText: ui.floatingText, attachmentIds: [...ui.selectedAttachments] };
}

function bindSelectionEvents(ctx) {
  const { refs, ui, elements, runAction, pinSelectionToInput, clearSelection, textOfSelectedIds, openAgentWithSelection } = ctx;
  const checkTextSelection = () => {
    const sel = window.getSelection();
    const text = sel?.toString().trim() ?? '';
    if (text.length < 6 || !sel.rangeCount) { ui.floatingText = ''; refs.selectionPopover.hidden = true; return; }
    const anchor = sel.anchorNode instanceof HTMLElement ? sel.anchorNode : sel.anchorNode?.parentElement;
    if (!anchor?.closest('#transcript, #answer')) { refs.selectionPopover.hidden = true; return; }
    ui.floatingText = text.slice(0, 2000);
    positionPopover(refs.selectionPopover, sel.getRangeAt(0).getBoundingClientRect());
  };
  document.addEventListener('mouseup', () => setTimeout(checkTextSelection, 10));
  document.addEventListener('keyup', (event) => { if (event.key === 'Escape') refs.selectionPopover.hidden = true; else checkTextSelection(); });
  document.addEventListener('mousedown', (event) => { if (!event.target.closest('#selection-popover')) refs.selectionPopover.hidden = true; });
  for (const btn of refs.selectionBar.querySelectorAll('[data-sel-action]')) {
    btn.addEventListener('click', () => {
      const act = btn.dataset.selAction;
      if (act === 'clear') { clearSelection(); return; }
      if (act === 'ask-custom') { pinSelectionToInput(); return; }
      if (act === 'agent') { openAgentWithSelection?.(textOfSelectedIds([...ui.selectedIds])); return; }
      void runAction(act);
    });
  }
  for (const btn of refs.selectionPopover.querySelectorAll('[data-pop-action]')) {
    btn.addEventListener('click', () => {
      const act = btn.dataset.popAction;
      const text = ui.floatingText;
      if (act === 'ask-custom') { pinSelectionToInput(text); return; }
      void runAction(act, { overrideText: text });
    });
  }
  refs.askContextClear.addEventListener('click', () => { ui.attachedSelection = null; ctx.renderSelectionChrome(); });
  for (const btn of refs.presets.querySelectorAll('[data-preset]')) {
    btn.addEventListener('click', () => {
      const preset = btn.dataset.preset;
      const typed = elements.askInput.value.trim();
      if (preset === 'steer') void runAction('steer');
      else if (preset === 'visual') void runAction('visual', { question: typed || 'Crie um diagrama executivo resumindo o ponto atual da conversa' });
      else void runAction(preset, { question: typed });
    });
  }
}

function bindAttachmentEvents(ctx) {
  const { refs, elements, uploadFile } = ctx;
  refs.attachOpen.addEventListener('click', () => refs.attachFile.click());
  refs.attachFile.addEventListener('change', async () => {
    for (const file of refs.attachFile.files ?? []) await uploadFile(file);
    refs.attachFile.value = '';
  });
  document.addEventListener('paste', (event) => {
    const files = [...(event.clipboardData?.items ?? [])].filter(it => it.kind === 'file').map(it => it.getAsFile()).filter(Boolean);
    if (files.length === 0) return;
    event.preventDefault();
    for (const file of files) void uploadFile(file);
  });
  elements.transcript.addEventListener('dragover', (event) => { event.preventDefault(); elements.transcript.classList.add('drop-active'); });
  elements.transcript.addEventListener('dragleave', () => elements.transcript.classList.remove('drop-active'));
  elements.transcript.addEventListener('drop', (event) => {
    event.preventDefault();
    elements.transcript.classList.remove('drop-active');
    const anchorSegmentId = event.target.closest?.('.line[data-id]')?.dataset.id ?? null;
    for (const file of event.dataTransfer?.files ?? []) void uploadFile(file, { anchorSegmentId });
  });
}

function bindRadarEvents(ctx) {
  const { refs, ui, elements, post, notify, getState, answerClarification, requestSteer } = ctx;
  refs.radarTheme.addEventListener('input', () => { ui.briefDirty = true; });
  refs.radarGoal.addEventListener('input', () => { ui.briefDirty = true; });
  refs.radarBriefForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    try {
      await post('/api/radar/context', { theme: refs.radarTheme.value.trim(), goal: refs.radarGoal.value.trim() });
      ui.briefDirty = false;
      notify({ level: 'info', message: 'Tema e objetivo salvos no Radar.' });
    } catch (error) { notify({ level: 'error', message: errorMessage(error) }); }
  });
  const submitClarify = () => {
    const q = getState()?.meetingContext?.pendingClarification;
    if (q) void answerClarification(q.id, refs.radarClarifyInput.value);
  };
  refs.radarClarifySend.addEventListener('click', submitClarify);
  refs.radarClarifyInput.addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); submitClarify(); } });
  refs.radarClarifySkip.addEventListener('click', async () => {
    const q = getState()?.meetingContext?.pendingClarification;
    if (q) await post('/api/radar/context', { dismissClarification: { id: q.id, mute: false } }).catch(() => {});
  });
  refs.radarClarifyMute.addEventListener('click', async () => {
    const q = getState()?.meetingContext?.pendingClarification;
    await post('/api/radar/context', { dismissClarification: { id: q?.id, mute: true } }).catch(() => {});
  });
  refs.briefAddTopic.addEventListener('click', async () => {
    const text = elements.briefInput.value.trim();
    if (!text) { elements.briefInput.focus(); return; }
    try {
      await post('/api/radar/item', { action: 'add', field: 'topics', text, kind: 'tecnico', focus: true });
      elements.briefInput.value = '';
      notify({ level: 'info', message: `Tema fixado no Radar: ${text}` });
    } catch (error) { notify({ level: 'error', message: errorMessage(error) }); }
  });
  refs.steerNow.addEventListener('click', () => void requestSteer(resolveActionSelection(ui, {})));
}

function bindVisualEvents(ctx) {
  const { refs, ui, bridge, renderStageCanvas, renderVisualsRail, copyVisualPng, requestVisual } = ctx;
  refs.visualThemeToggle.addEventListener('click', () => {
    ui.stageTheme = ui.stageTheme === 'light' ? 'dark' : 'light';
    renderStageCanvas();
  });
  refs.visualCopyPng.addEventListener('click', () => { if (ui.activeVisual) void copyVisualPng(ui.activeVisual, refs.visualCopyPng); });
  refs.visualOpenWindow.addEventListener('click', () => {
    if (!ui.activeVisual) return;
    const svg = ui.stageTheme === 'light' ? ui.activeVisual.svgLight : ui.activeVisual.svgDark;
    bridge.send('openVisualWindow', { title: ui.activeVisual.title, svg, theme: ui.stageTheme });
  });
  refs.visualClose.addEventListener('click', () => refs.visualDialog.close());
  refs.visualRefineForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const prompt = refs.visualRefineInput.value.trim();
    if (!prompt || !ui.activeVisual) return;
    await requestVisual({ prompt, kind: ui.activeVisual.kind, refineId: ui.activeVisual.id });
    refs.visualRefineInput.value = '';
  });
}

function bindEngineAndSearchEvents(ctx) {
  const { refs, ui, post, notify, getState, applyAllFilters } = ctx;
  refs.engineBtn.addEventListener('click', () => {
    refs.engineConfirmCheck.checked = false;
    renderEngineDialogView(refs, getState());
    refs.engineDialog.showModal();
  });
  refs.engineClose.addEventListener('click', () => refs.engineDialog.close());
  refs.engineConfirmCheck.addEventListener('change', () => renderEngineDialogView(refs, getState()));
  refs.engineActivate.addEventListener('click', async () => {
    const state = getState();
    try {
      await post('/api/session/policy', {
        confirmed: true, dataClass: 'public', engine: 'deepseek',
        sessionId: state.sessionId, sessionEpoch: state.sessionEpoch,
      });
      refs.engineDialog.close();
      notify({ level: 'info', message: 'DeepSeek ativado para esta sessão pública. Base confidencial isolada.' });
    } catch (error) { notify({ level: 'error', message: errorMessage(error) }); }
  });
  refs.engineBackLocal.addEventListener('click', async () => {
    try {
      await post('/api/session/policy', { engine: 'local' });
      refs.engineDialog.close();
      notify({ level: 'info', message: 'Voltamos para o motor local.' });
    } catch (error) { notify({ level: 'error', message: errorMessage(error) }); }
  });
  refs.modeSelect.addEventListener('change', () => post('/api/session/features', { mode: refs.modeSelect.value }).catch(e => notify({ level: 'error', message: errorMessage(e) })));
  refs.toggleSteering.addEventListener('change', () => post('/api/session/features', { steering: refs.toggleSteering.checked }).catch(e => notify({ level: 'error', message: errorMessage(e) })));
  for (const btn of refs.filterGroup.querySelectorAll('[data-filter]')) {
    btn.addEventListener('click', () => {
      ui.speakerFilter = btn.dataset.filter;
      for (const other of refs.filterGroup.querySelectorAll('[data-filter]')) other.setAttribute('aria-pressed', String(other === btn));
      applyAllFilters();
    });
  }
  const openSearch = () => { refs.searchBar.hidden = false; refs.searchInput.focus(); refs.searchInput.select(); };
  const closeSearch = () => { ui.searchQuery = ''; refs.searchInput.value = ''; refs.searchBar.hidden = true; applyAllFilters(); };
  refs.searchOpen.addEventListener('click', () => (refs.searchBar.hidden ? openSearch() : closeSearch()));
  refs.searchClose.addEventListener('click', closeSearch);
  refs.searchInput.addEventListener('input', () => { ui.searchQuery = refs.searchInput.value; applyAllFilters(); });
  refs.searchInput.addEventListener('keydown', (event) => { if (event.key === 'Escape') closeSearch(); });
  document.addEventListener('keydown', (event) => { if (isSearchShortcut(event)) { event.preventDefault(); openSearch(); } });
}

/**
 * Controlador modular de recursos 0.3.0:
 * motor dual, Radar editável/calibrável, Conduzir, anexos, seleção no chat, visuais e busca ⌘K.
 */
export function initDeixaFeatures({ post, bridge, notify, copyAction, elements, getState, openAgentWithSelection }) {
  const refs = collectRefs();
  const ui = {
    selectedIds: new Set(), selectedAttachments: new Set(), lastSelectedId: null, attachedSelection: null,
    floatingText: '', speakerFilter: 'all', searchQuery: '', attachments: [], visuals: [], activeVisual: null,
    stageTheme: window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark',
    steerPending: false, visualPending: false, briefDirty: false,
  };

  const textOfSelectedIds = (ids) => (ids ?? [])
    .map(id => elements.transcript.querySelector(`.line[data-id="${CSS.escape(id)}"] .text`)?.textContent ?? '')
    .filter(Boolean).join(' ');

  const renderSelectionChrome = () => {
    refs.selectionBar.hidden = (ui.selectedIds.size + ui.selectedAttachments.size) === 0;
    refs.selectionCount.textContent = selectionChipLabel({ ids: [...ui.selectedIds], attachmentIds: [...ui.selectedAttachments] });
    for (const line of elements.transcript.querySelectorAll('.line[data-id]')) line.classList.toggle('selected', ui.selectedIds.has(line.dataset.id));
    for (const card of document.querySelectorAll('.att-card[data-att-id]')) card.classList.toggle('selected', ui.selectedAttachments.has(card.dataset.attId));
    refs.askContextChip.hidden = !ui.attachedSelection;
    if (ui.attachedSelection) {
      refs.askContextText.textContent = `Sobre: ${selectionChipLabel({
        ids: ui.attachedSelection.selectedIds, text: ui.attachedSelection.selectedText, attachmentIds: ui.attachedSelection.attachmentIds,
      })}`;
    }
  };

  const clearSelection = () => {
    ui.selectedIds.clear(); ui.selectedAttachments.clear(); ui.lastSelectedId = null; ui.floatingText = '';
    refs.selectionPopover.hidden = true;
    renderSelectionChrome();
  };

  const pinSelectionToInput = (overrideText = '') => {
    const sel = { selectedIds: [...ui.selectedIds], selectedText: overrideText || ui.floatingText, attachmentIds: [...ui.selectedAttachments] };
    if (!sel.selectedIds.length && !sel.attachmentIds.length && !sel.selectedText) return;
    ui.attachedSelection = sel;
    refs.selectionPopover.hidden = true;
    renderSelectionChrome();
    elements.askInput.focus();
  };

  const applyFiltersToNode = (node) => {
    const speakerOk = ui.speakerFilter === 'all' || node.dataset.speaker === ui.speakerFilter;
    node.hidden = !(speakerOk && matchesSearch(node.textContent, ui.searchQuery));
  };

  const applyAllFilters = () => {
    let shown = 0;
    for (const node of elements.transcript.querySelectorAll('.line:not(.draft), .att-inline')) { applyFiltersToNode(node); if (!node.hidden) shown += 1; }
    for (const card of elements.briefings.querySelectorAll('.card')) card.hidden = !matchesSearch(card.textContent, ui.searchQuery);
    for (const item of elements.insights.querySelectorAll('li')) item.hidden = !matchesSearch(item.textContent, ui.searchQuery);
    refs.searchCount.textContent = ui.searchQuery ? `${shown} na transcrição` : '';
  };

  const jumpToSegment = (segmentId) => {
    if (!segmentId) return;
    if (ui.searchQuery) { ui.searchQuery = ''; refs.searchInput.value = ''; applyAllFilters(); }
    const line = elements.transcript.querySelector(`.line[data-id="${CSS.escape(segmentId)}"]`);
    if (!line) return;
    line.scrollIntoView({ block: 'center', behavior: 'smooth' });
    line.classList.add('jump-flash');
    setTimeout(() => line.classList.remove('jump-flash'), 1200);
  };

  const mutateRadar = (payload) => post('/api/radar/item', payload).catch(e => notify({ level: 'error', message: errorMessage(e) }));

  const renderStageCanvas = () => {
    if (!ui.activeVisual) return;
    mountSvg(refs.visualStageCanvas, ui.stageTheme === 'light' ? ui.activeVisual.svgLight : ui.activeVisual.svgDark);
    refs.visualThemeToggle.textContent = ui.stageTheme === 'light' ? 'Tema escuro' : 'Tema claro';
  };

  const openVisualStage = (visual) => {
    ui.activeVisual = visual;
    refs.visualStageTitle.textContent = visual.title;
    refs.visualDownloadSvg.href = `/api/visuals/${visual.id}/svg`;
    refs.visualOpenWindow.hidden = !bridge.available;
    renderStageCanvas();
    if (!refs.visualDialog.open) refs.visualDialog.showModal();
  };

  const copyVisualPng = async (visual, button) => {
    try {
      const dataUrl = await svgToPng(ui.stageTheme === 'light' ? visual.svgLight : visual.svgDark);
      if (!bridge.send('copyImage', { dataUrl })) {
        const blob = await (await fetch(dataUrl)).blob();
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      }
      notify({ level: 'info', message: 'Diagrama copiado como PNG.' });
      if (button) { const prev = button.textContent; button.textContent = '✓ copiado'; setTimeout(() => { button.textContent = prev; }, 1400); }
    } catch { notify({ level: 'error', message: 'Não foi possível copiar o PNG. Use Baixar SVG.' }); }
  };

  const osTheme = () => (window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
  const renderVisualsRail = () => {
    refs.visualsRail.hidden = ui.visuals.length === 0;
    const railTheme = osTheme();
    refs.visualsRail.replaceChildren(...ui.visuals.slice(0, 3).map(vis => buildVisualCard(vis, {
      theme: railTheme, onShow: openVisualStage, onCopy: copyVisualPng,
    })));
  };

  const requestVisual = async ({ prompt, kind = 'auto', selection = null, refineId = null }) => {
    if (ui.visualPending) return;
    ui.visualPending = true; refs.visualRefineSubmit.disabled = true;
    notify({ level: 'info', message: 'Gerando diagrama visual…' });
    try {
      const res = await post('/api/visual', {
        prompt, kind,
        ...(selection?.selectedIds?.length ? { selectedIds: selection.selectedIds } : {}),
        ...(selection?.selectedText ? { selectedText: selection.selectedText } : {}),
        ...(selection?.attachmentIds?.length ? { attachmentIds: selection.attachmentIds } : {}),
        ...(refineId ? { refineId } : {}),
      });
      if (res.visual) openVisualStage(res.visual);
    } catch (error) { notify({ level: 'error', message: errorMessage(error) }); }
    finally { ui.visualPending = false; refs.visualRefineSubmit.disabled = false; }
  };

  const requestSteer = async (selection = null) => {
    if (ui.steerPending) return;
    ui.steerPending = true; refs.steerNow.disabled = true; refs.steerNow.textContent = 'Pensando…';
    try {
      await post('/api/steer', {
        ...(selection?.selectedIds?.length ? { selectedIds: selection.selectedIds } : {}),
        ...(selection?.selectedText ? { selectedText: selection.selectedText } : {}),
      });
    } catch (error) { notify({ level: 'error', message: errorMessage(error) }); }
    finally { ui.steerPending = false; refs.steerNow.disabled = false; refs.steerNow.textContent = 'Atualizar'; }
  };

  const runAction = async (action, opts = {}) => {
    const sel = resolveActionSelection(ui, opts);
    refs.selectionPopover.hidden = true;
    if (action === 'visual') { await requestVisual({ prompt: opts.question || sel.selectedText || 'Crie um diagrama resumindo este ponto da reunião', selection: sel }); return; }
    if (action === 'steer') { await requestSteer(sel); return; }
    if (action === 'brief') {
      const topic = (opts.question || sel.selectedText || textOfSelectedIds(sel.selectedIds)).slice(0, 140).trim();
      if (!topic) { notify({ level: 'info', message: 'Selecione um trecho ou digite um assunto.' }); return; }
      elements.briefInput.value = topic;
      elements.briefForm.requestSubmit();
      return;
    }
    try {
      await post('/api/ask', {
        question: opts.question ?? '', action,
        ...(sel.selectedIds?.length ? { selectedIds: sel.selectedIds } : {}),
        ...(sel.selectedText ? { selectedText: sel.selectedText } : {}),
        ...(sel.attachmentIds?.length ? { attachmentIds: sel.attachmentIds } : {}),
      });
      ui.attachedSelection = null;
      renderSelectionChrome();
    } catch (error) { notify({ level: 'error', message: errorMessage(error) }); }
  };

  const uploadFile = async (file, { anchorSegmentId = null } = {}) => {
    if (!file) return;
    try {
      const dataBase64 = bytesToBase64(new Uint8Array(await file.arrayBuffer()));
      const anchor = anchorSegmentId ?? ([...ui.selectedIds].at(-1) || undefined);
      await post('/api/attachments', { name: file.name || `print-${Date.now()}.png`, dataBase64, ...(anchor ? { anchorSegmentId: anchor } : {}) });
      notify({ level: 'info', message: `Anexado ao contexto: ${file.name || 'print'}` });
    } catch (error) { notify({ level: 'error', message: errorMessage(error) }); }
  };

  const renderAttachments = () => {
    const startedAt = getState()?.startedAt;
    const cardOpts = (inline) => ({
      inline, startedAt,
      onInsight: (att) => void runAction('insight', { directAttachmentIds: [att.id] }),
      onDelete: (att) => post('/api/attachments/delete', { id: att.id }).catch(e => notify({ level: 'error', message: errorMessage(e) })),
      onToggle: (id) => { if (ui.selectedAttachments.has(id)) ui.selectedAttachments.delete(id); else ui.selectedAttachments.add(id); renderSelectionChrome(); },
    });
    refs.attachmentsStrip.hidden = ui.attachments.length === 0;
    refs.attachmentsStrip.replaceChildren(...ui.attachments.map(att => buildAttachmentCard(att, cardOpts(false))));
    for (const old of elements.transcript.querySelectorAll('.att-inline')) old.remove();
    for (const att of ui.attachments) {
      if (!att.anchorSegmentId) continue;
      const line = elements.transcript.querySelector(`.line[data-id="${CSS.escape(att.anchorSegmentId)}"]`);
      if (line) line.after(buildAttachmentCard(att, cardOpts(true)));
    }
    applyAllFilters();
    renderSelectionChrome();
  };

  const answerClarification = async (id, answer) => {
    if (!answer.trim()) return;
    try {
      await post('/api/radar/context', { answerClarification: { id, answer: answer.trim() } });
      refs.radarClarifyInput.value = '';
      notify({ level: 'info', message: 'Contexto do Radar atualizado.' });
    } catch (error) { notify({ level: 'error', message: errorMessage(error) }); }
  };

  const renderMeetingContext = (ctxData) => {
    if (!ctxData) return;
    const ready = readinessView(ctxData.readiness);
    refs.radarReadiness.textContent = ready.label;
    refs.radarReadiness.className = `pill readiness-${ready.tone}`;
    if (!ui.briefDirty && document.activeElement !== refs.radarTheme && document.activeElement !== refs.radarGoal) {
      refs.radarTheme.value = ctxData.theme ?? '';
      refs.radarGoal.value = ctxData.goal ?? '';
    }
    refs.modeSelect.value = ctxData.mode ?? 'geral';
    const q = ctxData.pendingClarification;
    refs.radarClarify.hidden = !q;
    if (!q) return;
    refs.radarClarifyQ.textContent = q.question;
    refs.radarClarifyWhy.textContent = q.why || '';
    refs.radarClarifyWhy.hidden = !q.why;
    refs.radarClarifyOpts.replaceChildren(...(q.options ?? []).map(opt => {
      const btn = document.createElement('button');
      btn.type = 'button'; btn.className = 'chip tecnico'; btn.textContent = opt;
      btn.addEventListener('click', () => void answerClarification(q.id, opt));
      return btn;
    }));
  };

  const renderSteering = (data) => {
    const current = data?.current;
    const history = data?.history ?? [];
    if (!current) {
      const p = document.createElement('p');
      p.className = 'placeholder';
      p.textContent = 'Clique em "Atualizar" ou ligue Conduzir no topo para receber a próxima pergunta cirúrgica e pontes de assunto.';
      refs.steerBody.replaceChildren(p);
      return;
    }
    const startedAt = getState()?.startedAt;
    const nodes = [buildSteerCard(current, { latest: true, startedAt, copyAction })];
    if (history.length > 0) {
      const det = document.createElement('details');
      det.className = 'previous';
      const sum = document.createElement('summary');
      sum.textContent = `Movimentos anteriores (${history.length})`;
      det.append(sum, ...history.slice(0, 6).map(item => buildSteerCard(item, { latest: false, startedAt, copyAction })));
      nodes.push(det);
    }
    refs.steerBody.replaceChildren(...nodes);
  };

  const renderSignals = (signals = []) => {
    refs.signalsSection.hidden = signals.length === 0;
    const startedAt = getState()?.startedAt;
    refs.signalsList.replaceChildren(...signals.map(sig => buildSignalNode(sig, {
      startedAt, onJump: jumpToSegment, onDismiss: (id) => void mutateRadar({ action: 'dismiss', field: 'signals', id }),
    })));
  };

  const enhanceTranscriptLine = (line, entry) => {
    const clock = formatClock(entry.at, getState()?.startedAt ?? entry.at);
    line.dataset.speaker = entry.speaker;
    line.dataset.at = String(entry.at ?? 0);
    if (clock) {
      const stamp = document.createElement('span');
      stamp.className = 'clock'; stamp.textContent = clock;
      line.querySelector('.who')?.append(' ', stamp);
    }
    line.append(buildLineTools(entry, runAction));
    line.addEventListener('click', (event) => {
      if (event.target.closest('button') || window.getSelection()?.toString().trim()) return;
      const allIds = [...elements.transcript.querySelectorAll('.line:not(.draft)[data-id]')].map(n => n.dataset.id);
      ui.selectedIds = toggleSelection(ui.selectedIds, entry.id, { allIds, lastId: ui.lastSelectedId, shiftKey: event.shiftKey });
      ui.lastSelectedId = entry.id;
      renderSelectionChrome();
    });
    applyFiltersToNode(line);
  };

  const ctx = {
    refs, ui, elements, post, bridge, notify, getState, openAgentWithSelection,
    runAction, pinSelectionToInput, clearSelection, renderSelectionChrome, textOfSelectedIds,
    uploadFile, answerClarification, requestSteer, renderStageCanvas, renderVisualsRail,
    copyVisualPng, requestVisual, applyAllFilters,
  };
  bindSelectionEvents(ctx);
  bindAttachmentEvents(ctx);
  bindRadarEvents(ctx);
  bindVisualEvents(ctx);
  bindEngineAndSearchEvents(ctx);

  return {
    enhanceTranscriptLine,
    mutateRadar,
    jumpToSegment,
    getAskSelection: () => resolveActionSelection(ui, {}),
    clearAttachedSelection: () => { ui.attachedSelection = null; renderSelectionChrome(); },
    onStatus(state) {
      refs.toggleSteering.checked = Boolean(state?.config?.steering);
      const engView = engineButtonView(state);
      refs.engineBtn.textContent = engView.label;
      refs.engineBtn.title = engView.title;
      refs.engineBtn.classList.toggle('engine-remote', engView.remote);
      if (refs.engineDialog.open) renderEngineDialogView(refs, state);
      renderMeetingContext(state?.meetingContext);
      if (state?.steering) renderSteering(state.steering);
      if (Array.isArray(state?.attachments)) { ui.attachments = state.attachments; renderAttachments(); }
      renderSignals(state?.insights?.signals ?? []);
    },
    onContextState: renderMeetingContext,
    onSteer: renderSteering,
    onAttachmentAdd(att) { ui.attachments = [...ui.attachments.filter(a => a.id !== att.id), att]; renderAttachments(); },
    onAttachmentRemove(id) { ui.attachments = ui.attachments.filter(a => a.id !== id); ui.selectedAttachments.delete(id); renderAttachments(); },
    onVisual(visual) { ui.visuals = [visual, ...ui.visuals.filter(v => v.id !== visual.id)].slice(0, 8); renderVisualsRail(); },
    onInsightsRendered(state) { renderSignals(state?.signals ?? []); applyAllFilters(); },
    onReset() {
      ui.attachments = []; ui.visuals = []; ui.activeVisual = null; ui.attachedSelection = null; ui.briefDirty = false;
      clearSelection(); renderAttachments(); renderVisualsRail(); renderSteering({}); renderSignals([]);
    },
  };
}
