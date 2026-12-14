// Regras puras da interface (sem DOM): testáveis em Node e usadas por app.js.

export const NEW_MEETING_CONFIRM = 'Iniciar uma nova reunião apaga esta. Continuar?';
/** Janela em que um clique logo após Parar é tratado como acidente. */
export const STOP_GUARD_MS = 1000;

/** Ponte opcional com o app nativo; no navegador de desenvolvimento ela não existe. */
export function createBridge(win = globalThis) {
  const handler = win.webkit?.messageHandlers?.deixa;
  return {
    available: Boolean(handler),
    send(type, payload = {}) {
      if (!handler) return false;
      try { handler.postMessage({ type, ...payload }); return true; } catch { return false; }
    },
  };
}

/** Copia pelo app nativo quando há ponte; no navegador usa a área de transferência. */
export async function copyText(text, { bridge, clipboard }) {
  if (bridge.send('copy', { text })) return;
  await clipboard.writeText(text);
}

/** Reunião encerrada com conteúdo: é aqui que o banner de "não perca" aparece. */
export function isReview(state) {
  return state?.phase === 'review' && (state.transcriptEntries ?? 0) > 0;
}

/** Iniciar por cima de uma transcrição existente apaga a reunião anterior. */
export function needsStartConfirm(state) {
  return !state?.capturing && (state?.transcriptEntries ?? 0) > 0;
}

/** Clique duplo ou logo após Parar não pode virar Iniciar (e apagar a reunião). */
export function ignoreToggle({ now, stoppedAt, detail = 1 }) {
  return detail > 1 || now - stoppedAt < STOP_GUARD_MS;
}

/** Marca de "já exportei": a sessão e o contador monotônico de falas aceitas. */
export function exportMark(state) {
  return { sessionId: state.sessionId, segments: state.stats?.segments ?? 0 };
}

export function unsavedEntries(state, mark) {
  const entries = state?.transcriptEntries ?? 0;
  if (entries === 0) return 0;
  const saved = mark?.sessionId === state.sessionId && mark?.segments === (state.stats?.segments ?? 0);
  return saved ? 0 : entries;
}

/** O que o app nativo precisa saber para decidir se fechar a janela perde uma reunião. */
export function nativeState(state, mark) {
  return { capturing: Boolean(state?.capturing), entries: unsavedEntries(state, mark) };
}

// --- Saber o que está acontecendo (bloco 2) ---

export const OFFLINE_MESSAGE = 'Sem conexão com a Deixa local. Reabra a janela se continuar.';
export const TOAST_TTL_MS = 7000;
export const TOAST_MAX = 3;
export const RADAR_NOTE_MS = 10000;

/** Texto de erro para a tela: falha de rede do fetch (TypeError) não vira "Failed to fetch". */
export function errorMessage(error) {
  if (error instanceof TypeError) return OFFLINE_MESSAGE;
  return (typeof error?.message === 'string' && error.message) || 'Algo deu errado. Tente de novo.';
}

/**
 * Mensagens passageiras: a mesma mensagem não empilha (só renova o prazo) e a lista
 * guarda no máximo TOAST_MAX; as mais antigas saem primeiro.
 */
export function addToast(list, { level, text, action }, now, ttl = TOAST_TTL_MS) {
  const kind = level === 'error' ? 'error' : 'info';
  const rest = list.filter((toast) => !(toast.text === text && toast.level === kind));
  return [...rest, { level: kind, text, until: now + ttl, ...(action ? { action } : {}) }].slice(-TOAST_MAX);
}

export function pruneToasts(list, now) {
  return list.filter((toast) => toast.until > now);
}

/** Botão principal da captura, a partir da fase do servidor. */
export function toggleView(state) {
  if (state?.phase === 'preparing') return { label: 'Preparando…', disabled: true, active: false, cancel: true };
  if (state?.capturing) return { label: 'Parar captura', disabled: false, active: true, cancel: false };
  return { label: 'Iniciar captura', disabled: false, active: false, cancel: false };
}

/** Plural em português: 0 e 2 ou mais no plural, 1 no singular. */
export function plural(n, one, many) {
  return n === 1 ? one : many;
}

/** "1 resposta", "2 respostas": o número com a palavra certa. */
export function count(n, one, many) {
  return `${n} ${plural(n, one, many)}`;
}

export function statusLine(state) {
  const stats = state?.stats ?? {};
  const parts = [];
  if (state?.phase === 'preparing') parts.push('preparando a transcrição local…');
  else parts.push(state?.capturing ? 'capturando' : 'parado');
  if (state?.asrPending > 0) parts.push(`${state.asrPending} na fila`);
  if (state?.answering) parts.push('respondendo');
  parts.push(count(stats.segments ?? 0, 'fala', 'falas'), count(stats.answers ?? 0, 'resposta', 'respostas'));
  if (stats.asrErrors > 0) parts.push(`${count(stats.asrErrors, 'falha', 'falhas')} de transcrição`);
  return parts.join(' · ');
}

/** Rodapé sem jargão: modelo, tamanho da base e onde a transcrição roda. */
export function footerLine(state, now = Date.now()) {
  const cfg = state?.config ?? {};
  const chunks = state?.knowledgeChunks ?? 0;
  const model = cfg.provider === 'ollama' ? `Modelo local ${cfg.model}` : `Modelo ${cfg.provider}:${cfg.model}`;
  const base = chunks === 0 ? 'base vazia' : `${count(chunks, 'trecho', 'trechos')} na base`;
  const echoes = state?.stats?.echoSuppressed;
  const vault = vaultNote(state?.knowledgeSync, now);
  return `${model} · ${base}${vault ? ` · ${vault}` : ''} · transcrição local${echoes ? ` · ${echoes} eco(s) do alto-falante ocultos` : ''}`;
}

/** Idade em PT-BR: "agora", "há 1 min", "há 3 horas", "há 2 dias". */
export function ageLabel(ms) {
  const minutes = Math.max(0, Math.floor(ms / 60000));
  if (minutes < 1) return 'agora';
  if (minutes < 60) return `há ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `há ${count(hours, 'hora', 'horas')}`;
  return `há ${count(Math.floor(hours / 24), 'dia', 'dias')}`;
}

/** Nota do Vault no rodapé; vazia quando a sincronização está desligada ou ainda não rodou. */
export function vaultNote(sync, now = Date.now()) {
  if (sync?.error) return sync.enabled ? 'Vault com erro — última cópia' : 'Fontes do Vault com erro de configuração';
  if (!sync?.enabled || !sync.lastRunAt) return '';
  if (sync.sources?.some(source => source.status !== 'ok')) return 'Vault indisponível — última cópia';
  return sync.lastRunAt <= now ? `Vault atualizado ${ageLabel(now - sync.lastRunAt)}` : 'Vault atualizado agora';
}

/** Texto do toast de "Recarregar base", com ou sem sincronização do Vault. */
export function reloadMessage(result, synced) {
  const chunks = result?.chunks ?? 0;
  if (result?.error) return `Não consegui sincronizar o Vault: ${result.error}`;
  const offline = synced && result?.sources?.some(source => source.status !== 'ok');
  if (chunks === 0 && offline) return 'Vault indisponível e ainda não há cópia local.';
  if (chunks === 0) return 'Ainda não encontrei arquivos .md na pasta da base.';
  if (!synced || result.synced === false) return `Base recarregada: ${count(chunks, 'trecho', 'trechos')}.`;
  const down = result.sources?.some(source => source.status !== 'ok');
  const head = down ? 'Vault indisponível — usando a última cópia' : `Base sincronizada: ${count(chunks, 'trecho', 'trechos')}`;
  return down ? `${head} (${count(chunks, 'trecho', 'trechos')}).` : `${head}.`;
}

// --- Salvar na base (fatia C) ---

/** O Radar não registrou nada (nem assunto nem cartão): salvar vai extrair antes, se houver modelo local. */
export function radarEmpty(state) {
  const insights = state?.insights ?? {};
  const lists = ['topics', 'decisions', 'commitments', 'openQuestions', 'risks'];
  return (state?.briefings?.length ?? 0) === 0 && lists.every(name => (insights[name]?.length ?? 0) === 0);
}

/** Botão "Salvar na base" do banner: rótulo e estado saem do estado real (nunca de um flag solto). */
export function saveBaseView(state, { pending = false, savedSession = null } = {}) {
  if (pending) return { label: radarEmpty(state) && state?.confidentialAllowed ? 'Extraindo decisões…' : 'Salvando…', busy: true };
  if (savedSession && savedSession === state?.sessionId) return { label: 'Salvo na base ✓', busy: false };
  return { label: 'Salvar na base', busy: false };
}

const SAVE_REASONS = {
  provider: 'Sem modelo local, salvei só o que o Radar já tinha.',
  timeout: 'A extração demorou demais; salvei só o que o Radar já tinha.',
  error: 'A extração falhou; salvei só o que o Radar já tinha.',
  incomplete: 'A reunião era longa: extraí só o começo.',
};

/** Toast de sucesso: `Salvo na base: reunioes/AAAA-MM-DD-HHMM-assunto.md`, mais o aviso quando a extração não rolou. */
export function savedMessage(result) {
  const file = String(result?.file ?? '').replace(/^confidencial\//, '');
  const note = result?.extracted === false ? SAVE_REASONS[result.reason] : '';
  const unindexed = result?.indexed === false ? 'A base está no limite de arquivos: esta nota ainda não aparece na busca.' : '';
  return `Salvo na base: ${file}${[note, unindexed].filter(Boolean).map(text => ` · ${text}`).join('')}`;
}

const SAVE_ERRORS = {
  not_review: 'A reunião ainda não terminou. Pare a captura para salvar.',
  session_changed: 'A reunião mudou. Nada foi salvo.',
  empty_meeting: 'Não há falas nesta reunião para resumir.',
  busy: 'Já estou salvando. Espere terminar.',
  nothing_to_save: 'Nada para guardar: o Radar não registrou decisões, compromissos nem assuntos. Use Copiar ata.',
  write_failed: 'Não consegui gravar na pasta da base. Confira a pasta e tente de novo.',
};

export function saveErrorMessage(error) {
  return SAVE_ERRORS[error?.code] ?? errorMessage(error);
}

export const KB_FOLDER_HINT = '~/Library/Application Support/Meetly/knowledge';

/** Base vazia: o app só transcreve; o cartão diz onde colocar as notas. */
export function kbEmptyView(state, { native = false } = {}) {
  if (!state || state.knowledgeChunks !== 0) return null;
  if (state.knowledgeSync?.enabled && state.knowledgeSync.running) {
    return { title: 'Sua base está vazia', text: 'Sincronizando o Vault…', syncing: true };
  }
  return {
    title: 'Sua base está vazia',
    text: native
      ? `Sem notas, a Deixa só transcreve: não há de onde tirar respostas. Coloque arquivos .md na pasta ${KB_FOLDER_HINT} e recarregue.`
      : 'Sem notas, a Deixa só transcreve: não há de onde tirar respostas. Coloque arquivos .md na pasta knowledge/ e recarregue.',
  };
}

/** Como a resposta termina na tela: ok, degradada (modelo fora do ar), tempo esgotado, cancelada ou erro. */
export function answerOutcome(payload) {
  if (payload?.aborted) {
    if (payload.reason === 'timeout') return { tone: 'error', meta: 'demorou demais', message: 'A resposta demorou mais de 30 s.', retry: true };
    if (payload.reason === 'error') return { tone: 'error', meta: 'erro', message: 'Não consegui gerar a resposta.', retry: true };
    return { tone: 'muted', meta: 'cancelado', message: null, retry: false };
  }
  if (payload?.degraded === 'provider') {
    return { tone: 'warn', meta: null, message: 'Modelo indisponível — mostrando o trecho literal da base.', retry: true };
  }
  return { tone: 'ok', meta: null, message: null, retry: false };
}

/** Faixa de conexão do SSE: reconectando enquanto o navegador tenta; fechado só com recarga. */
export function connectionAlert(readyState, closed = 2) {
  return readyState === closed
    ? 'A conexão com a Deixa local foi encerrada. Recarregue a janela.'
    : 'Reconectando à Deixa local…';
}

/** Aviso persistente de transcrição parada, derivado do status (some sozinho quando volta). */
export function asrStalledAlert(state) {
  return state?.capturing && state.asrStalled ? 'A transcrição parou: as falas novas não estão chegando.' : null;
}

// --- Resposta legível na call (bloco 3) ---

/** Enquanto a resposta não chega: nada de streaming falso, só o tempo de espera. */
export function answerWaitLabel(seconds) {
  const s = Math.max(0, Math.floor(seconds));
  return s < 1 ? 'verificando na base…' : `verificando na base… ${s} s`;
}

/** Depois que a resposta chega: tempo total em PT-BR ("respondida em 4,2 s"). */
export function answerDoneLabel(seconds) {
  const s = Math.max(0, Number(seconds) || 0);
  return `respondida em ${s.toFixed(1).replace('.', ',')} s`;
}

/** Divide o texto acumulado da resposta: a primeira linha é o que falar; o resto é o detalhe. Sempre parte do texto cru. */
export function splitAnswer(raw) {
  const [headline, ...rest] = String(raw ?? '').split('\n');
  return { headline, remainder: rest.length > 0 ? rest.join('\n') : null, full: String(raw ?? '') };
}

/** Texto do espaço de resposta vazio: diz se a resposta automática está ligada de verdade. */
export function answerPlaceholder(state) {
  return state?.config?.autoAnswer
    ? 'Quando a outra ponta fizer uma pergunta, a resposta aparece aqui. Você também pode perguntar abaixo ou apertar'
    : 'Resposta automática desligada — pergunte abaixo ou aperte';
}

export const ASK_SHORTCUT_HINT = 'para responder à última fala deles.';

/** Textos vazios do radar conforme ele esteja ligado ou não (o campo manual funciona nos dois casos). */
export function radarPlaceholders(state) {
  if (state?.config?.insights === false) {
    return {
      briefings: 'Radar desligado. Ligue o Radar no topo para a Deixa preparar cartões de assunto sozinha, ou escreva um assunto no campo abaixo.',
      insights: 'Decisões, compromissos, perguntas em aberto e riscos aparecem aqui quando o Radar está ligado.',
    };
  }
  return {
    briefings: 'Conforme os assuntos aparecem na conversa, o cartão de assunto para falar deles com propriedade é preparado aqui — antes de perguntarem.',
    insights: 'Decisões, compromissos, perguntas em aberto e riscos aparecem aqui.',
  };
}

/** Os dois interruptores do cabeçalho, a partir do status. */
export function featureView(state) {
  return {
    autoAnswer: Boolean(state?.config?.autoAnswer),
    insights: Boolean(state?.config?.insights),
    liveContext: Boolean(state?.config?.liveContext),
    steering: Boolean(state?.config?.steering),
    mode: state?.config?.mode || 'geral',
  };
}

/* --- Contexto agora (busca local na base enquanto a conversa acontece) --- */

export const CONTEXT_KEEP = 6;
export const CONTEXT_VISIBLE = 3;
export const CONTEXT_SWITCH_HINT = 'Busca na sua base enquanto a conversa acontece. Local, sem IA.';
export const CONTEXT_OFF_TEXT = 'Contexto desligado. Ligue no topo para a Deixa buscar na sua base enquanto vocês falam.';
export const CONTEXT_WAITING_TEXT = 'Quando um assunto da sua base aparecer na conversa, o trecho surge aqui.';

/** Nome curto da fonte: último segmento do caminho, sem extensão. */
export function sourceLabel(source) {
  const last = String(source ?? '').split(/[/\\]/).filter(Boolean).at(-1) ?? '';
  return last.replace(/\.(md|markdown|txt)$/i, '');
}

/** Itens novos entram no topo; o mesmo trecho não duplica (sobe) e só os 6 mais recentes ficam. */
export function mergeContextItems(list, items, keep = CONTEXT_KEEP) {
  const fresh = (items ?? []).filter(item => item?.id);
  const ids = new Set(fresh.map(item => item.id));
  return [...fresh, ...list.filter(item => !ids.has(item.id))].slice(0, keep);
}

/** Dados prontos para desenhar um item (sem HTML): título, fonte curta, selo, trecho e o "porque ouvi". */
export function contextItemView(item) {
  const terms = (item.matched ?? []).filter(Boolean);
  return { id: item.id, title: item.heading || sourceLabel(item.source) || 'Trecho da base', source: sourceLabel(item.source),
    confidential: Boolean(item.confidential), snippet: item.snippet ?? '',
    why: terms.length ? `porque ouvi: ${terms.join(', ')}` : '', question: `${(item.heading || sourceLabel(item.source)).replace(/[?\s]+$/, '')}?` };
}

/** Qual texto a seção "Contexto agora" mostra: desligado, base vazia, aguardando ou a lista. */
export function contextSectionView(state, count) {
  if (!state?.config?.liveContext) return { mode: 'off', text: CONTEXT_OFF_TEXT };
  if (state.knowledgeChunks === 0) {
    const empty = kbEmptyView(state);
    return { mode: 'empty', text: empty ? `${empty.title}. ${empty.text}` : '' };
  }
  return count > 0 ? { mode: 'items', text: '' } : { mode: 'waiting', text: CONTEXT_WAITING_TEXT };
}

/** "ver mais (N)" / "ver menos"; some quando cabe tudo. */
export function contextMoreLabel(total, expanded, visible = CONTEXT_VISIBLE) {
  if (total <= visible) return '';
  return expanded ? 'ver menos' : `ver mais (${total - visible})`;
}

/** Botão e mensagem do formulário "Preparar assunto". */
export function briefFormView({ pending, error }) {
  return { label: pending ? 'Preparando…' : 'Preparar', disabled: pending, message: pending ? '' : (error ?? '') };
}

/** Só vira "Resposta anterior" uma resposta que tinha texto para o usuário reler. */
export function previousAnswer({ question, text }) {
  const body = String(text ?? '').trim();
  return body ? { question: String(question ?? '').trim(), text: body } : null;
}

const FIELD = 'input,textarea,select,[contenteditable]';

/**
 * ⌘↵ / Ctrl+↵ responde à última fala: 'submit'. Tecla segurada não repete a pergunta
 * ('swallow': nem o envio implícito do campo passa) e o atalho não invade outro
 * campo de texto, como o "Assunto" do radar (null).
 */
export function shortcutAction(event, askForm) {
  if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey)) return null;
  const field = event.target?.closest?.(FIELD);
  if (field && !askForm?.contains?.(field)) return null;
  return event.repeat ? 'swallow' : 'submit';
}

// --- Acabamento (bloco 4) ---

/** Cabeçalho do radar: contagens com plural certo. */
export function radarMetaLine(state) {
  if (state?.config?.insights === false) return 'desligado';
  const stats = state?.stats ?? {};
  return `${count(stats.insightRuns ?? 0, 'análise', 'análises')} · ${count(stats.briefings ?? 0, 'cartão', 'cartões')}`;
}

/** Cópia da resposta ou do cartão sem as marcas [arquivo.md]; a ata e o servidor as mantêm. */
export function stripCitations(text) {
  return String(text ?? '').replace(/[ \t]*\[[^\][\n]*\.md\]/gi, '').replace(/[ \t]+$/gm, '').trim();
}

const INSIGHT_LABELS = [
  ['decisions', 'decisão', 'decisões'],
  ['commitments', 'compromisso', 'compromissos'],
  ['openQuestions', 'em aberto', 'em aberto'],
  ['risks', 'risco', 'riscos'],
];

/** "2 decisões · 1 compromisso": o que a reunião já produziu, numa linha no topo do radar. */
export function insightsSummary(state) {
  return INSIGHT_LABELS
    .map(([field, one, many]) => [state?.[field]?.length ?? 0, one, many])
    .filter(([total]) => total > 0)
    .map(([total, one, many]) => count(total, one, many))
    .join(' · ');
}

/** Rótulo do "encolher tudo", derivado do estado real dos cartões (true = recolhido). */
export function collapseLabel(collapsed) {
  return collapsed.length > 0 && collapsed.every(Boolean) ? 'expandir tudo' : 'encolher tudo';
}

/** Texto do espaço vazio da transcrição, conforme a fase do servidor. */
export function transcriptEmptyText(state) {
  if (state?.phase === 'preparing') return 'Preparando a transcrição local…';
  if (state?.capturing) return 'Ouvindo… as falas aparecem aqui.';
  return 'Inicie a captura para acompanhar a conversa.';
}

export const FOLLOW_EDGE_PX = 48;

/** Perto do fim: o acompanhamento da transcrição só vale aqui. */
export function isNearEnd({ scrollHeight, scrollTop, clientHeight }) {
  return scrollHeight - scrollTop - clientHeight < FOLLOW_EDGE_PX;
}

/** "Ir para recentes (3)": quantas falas chegaram desde que o usuário parou de acompanhar. */
export function resumeLabel(unread) {
  return unread > 0 ? `Ir para recentes (${unread})` : 'Ir para recentes';
}

/** O que há para exportar agora; o resto fica desabilitado com a razão no title. */
export function exportView(state) {
  const entries = state?.transcriptEntries ?? 0;
  const answers = state?.stats?.answers ?? 0;
  const briefings = state?.stats?.briefings ?? 0;
  return { transcript: entries > 0, answers: answers > 0, minutes: entries > 0 || answers > 0 || briefings > 0 };
}

/**
 * Ao entrar um cartão no topo da lista com a rolagem fora do topo, a leitura não pode pular:
 * `before` e `after` são a posição de um ponto de referência (um cartão à vista, ou a altura total) antes e depois.
 */
export function anchoredScrollTop({ scrollTop, before, after }) {
  return scrollTop > 0 ? Math.max(0, scrollTop + after - before) : 0;
}

/** O aviso "novo cartão ↑" só faz sentido para quem rolou para longe do topo. */
export function showNewCardNotice(scrollTop) {
  return scrollTop > 0;
}

/* --- Mandar para agente (Claude Code, Codex, Antigravity) --- */

export const AGENT_STORAGE_KEY = 'deixa.agente';
export const AGENT_MISSING_TITLE = 'não encontrado no seu shell';
export const AGENT_MAX_INSTRUCTION = 4000;
export const AGENT_MINUTES_DEFAULT = 5;
export const AGENT_INCLUDE_KEYS = ['radar', 'answers', 'transcript', 'context'];
const RADAR_FIELDS = ['decisions', 'commitments', 'risks', 'openQuestions', 'topics'];

/** Lista de agentes do status: indisponível fica desabilitado com a razão; o último escolhido vale se ainda existir. */
export function agentChoices(agents, saved) {
  const items = (agents?.items ?? []).map(item => ({ id: item.id, label: item.label, available: Boolean(item.available),
    title: item.available ? '' : (item.reason || AGENT_MISSING_TITLE) }));
  const chosen = items.find(item => item.id === saved && item.available) ?? items.find(item => item.available);
  return { items, selected: chosen?.id ?? '', error: agents?.error ?? '' };
}

/** Assinatura do que os rádios mostram: só redesenha quando ela muda (senão o foco do teclado se perde a cada status). */
export function agentChoicesSignature(agents) {
  return JSON.stringify([(agents?.items ?? []).map(item => [item.id, item.label, Boolean(item.available), item.reason ?? '']),
    (agents?.workspaces ?? []).map(item => [item.index, item.label]), agents?.error ?? '']);
}

/** A prévia que chegou ainda vale? Mesma abertura do diálogo e mesmo formulário de quando foi pedida. */
export function isPreviewCurrent(sent, now) {
  return Boolean(sent) && sent.generation === now.generation && sent.key === now.key;
}

/** Fala retratada (eco): sai da lista o que ela gerou. */
export function dropRetractedContext(list, ids) {
  const drop = new Set(ids ?? []);
  return list.filter(item => !drop.has(item.entryId));
}

export function radarHasContent(insights) {
  return RADAR_FIELDS.some(field => (insights?.[field] ?? []).length > 0);
}

/** "Levar junto": o que existe agora. Vazio fica desabilitado e desmarcado; Radar, Respostas e Contexto vêm marcados quando há. */
export function agentIncludeView(state, contextCount = 0) {
  const radar = radarHasContent(state?.insights);
  const answers = (state?.answerEntries ?? 0) > 0;
  const transcript = (state?.transcriptEntries ?? 0) > 0;
  const context = contextCount > 0;
  const part = (filled, checked) => ({ empty: !filled, checked: filled && checked, label: filled ? '' : '(vazio)' });
  return { radar: part(radar, true), answers: part(answers, true), transcript: part(transcript, false), context: part(context, true) };
}

export function clampMinutes(value) {
  const n = Math.round(Number(value));
  return Number.isFinite(n) ? Math.min(60, Math.max(1, n)) : AGENT_MINUTES_DEFAULT;
}

export function instructionCounter(text) {
  const n = String(text ?? '').length;
  return { label: `${n}/${AGENT_MAX_INSTRUCTION}`, over: n > AGENT_MAX_INSTRUCTION };
}

/** Qualquer mudança nos campos muda a chave e, com ela, a prévia deixa de valer. */
export function agentFormKey(form) {
  const include = Object.fromEntries(AGENT_INCLUDE_KEYS.map(key => [key, Boolean(form.include?.[key])]));
  return JSON.stringify([form.agentId ?? '', String(form.instruction ?? '').trim(), include, form.include?.transcript ? clampMinutes(form.minutes) : 0, form.workspace ?? 'new']);
}

/** Pedido enviado à rota de prévia, com os tipos que o servidor exige. */
export function agentPayload(form) {
  const include = Object.fromEntries(AGENT_INCLUDE_KEYS.map(key => [key, Boolean(form.include?.[key])]));
  return { agentId: form.agentId, instruction: String(form.instruction ?? '').trim(), include, transcriptMinutes: clampMinutes(form.minutes), workspace: form.workspace ?? 'new' };
}

export function agentSizeLabel(bytes) {
  const n = Number(bytes) || 0;
  return n < 1024 ? `${n} B` : `${(n / 1024).toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} KB`;
}

export function egressWarning(label) {
  return `Isto vai para o ${label}, que usa modelo na nuvem. Inclui conteúdo da reunião.`;
}

/** Linhas de resumo da prévia: tamanho, segredos removidos e cortes. */
export function agentPreviewNotes(preview) {
  if (!preview) return [];
  const notes = [`${agentSizeLabel(preview.bytes)} no total`];
  if (preview.redacted > 0) notes.push(`${preview.redacted} ${plural(preview.redacted, 'linha com cara de senha removida', 'linhas com cara de senha removidas')}`);
  for (const section of preview.sections ?? []) {
    if (section.dropped) notes.push(`${section.title}: ${section.dropped} ${plural(section.dropped, 'fala mais antiga ficou', 'falas mais antigas ficaram')} de fora (limite de 24 KB)`);
    else if (section.truncated) notes.push(`${section.title}: cortado no limite de 24 KB`);
    if (section.omittedConfidential) {
      const [one, many] = section.id === 'context' ? ['item confidencial ficou', 'itens confidenciais ficaram'] : ['resposta confidencial ficou', 'respostas confidenciais ficaram'];
      notes.push(`${section.title}: ${section.omittedConfidential} ${plural(section.omittedConfidential, one, many)} de fora`);
    }
  }
  return notes;
}

/** Botão primário do diálogo: só habilita com prévia válida e, havendo conteúdo da reunião, com o aceite. */
export function agentPrimaryView({ stage, preview, accepted }) {
  if (stage === 'launching') return { label: 'Abrindo…', disabled: true, busy: true };
  const needsAccept = Boolean(preview?.egress?.meetingContent);
  return { label: 'Abrir no Terminal', disabled: !preview || (needsAccept && !accepted), busy: false };
}

/** Botão "Ver o que vai": precisa de agente disponível e instrução. */
export function agentPreviewButtonView({ stage, agentId, instruction }) {
  const text = String(instruction ?? '').trim();
  if (stage === 'previewing') return { label: 'Montando…', disabled: true };
  return { label: 'Ver o que vai', disabled: !agentId || !text || text.length > AGENT_MAX_INSTRUCTION };
}

/** Erros do servidor para a tela. `preview_expired` refaz a prévia sozinho. */
export function agentErrorView(error) {
  const code = error?.code ?? '';
  const fallback = errorMessage(error);
  const known = {
    agent_unavailable: { text: fallback, repreview: false },
    preview_expired: { text: 'A prévia expirou. Montei outra: confira e abra de novo.', repreview: true },
    confirm_required: { text: 'Marque "Entendo e quero enviar" para mandar o contexto da reunião.', repreview: false },
    too_fast: { text: 'Espere alguns segundos antes de abrir outro agente.', repreview: false },
    launch_failed: { text: fallback, repreview: false },
  };
  return known[code] ?? { text: fallback, repreview: false };
}

export function agentSuccessText(result) {
  return `${result?.agent ?? 'O agente'} aberto no Terminal · ${result?.folder ?? ''}`.trim();
}

/** ⌘⇧A (Ctrl+⇧+A fora do Mac) abre o diálogo; tecla segurada não repete. */
export function isAgentShortcut(event) {
  return String(event?.key ?? '').toLowerCase() === 'a' && (event.metaKey || event.ctrlKey) && event.shiftKey && !event.altKey && !event.repeat;
}

/** O botão do cabeçalho some do caminho quando não há nenhum agente configurado. */
export function agentButtonView(state) {
  const items = state?.agents?.items ?? [];
  const any = items.some(item => item.available);
  return { disabled: false, title: any ? 'Manda um pedido (e o contexto que você escolher) para o Claude Code, o Codex ou o Antigravity. Atalho: ⌘⇧A' : 'Nenhum agente encontrado no seu shell ainda. Abra para ver o motivo.' };
}

/* --- Evolução 0.3.0: motor dual, calibração, seleção no chat e busca ⌘K --- */

/** Tempo relativo da fala (+mm:ss) em relação ao início da reunião. */
export function formatClock(at, startedAt) {
  if (!Number.isFinite(at) || !Number.isFinite(startedAt) || at < startedAt) return '';
  const total = Math.max(0, Math.floor((at - startedAt) / 1000));
  const min = String(Math.floor(total / 60)).padStart(2, '0');
  const sec = String(total % 60).padStart(2, '0');
  return `+${min}:${sec}`;
}

/** Rótulo e tom do semáforo de prontidão do Radar. */
export function readinessView(readiness) {
  const level = readiness?.level ?? 'cold';
  if (level === 'ready') return { level, label: 'Calibrado', tone: 'ready' };
  if (level === 'partial') return { level, label: 'Parcial', tone: 'partial' };
  return { level: 'cold', label: 'Sem contexto', tone: 'cold' };
}

/** Botão de motor no cabeçalho: sempre deixa claro se está em Local ou DeepSeek público. */
export function engineButtonView(state) {
  const eng = state?.engine ?? {};
  const remote = eng.active === 'deepseek';
  if (remote) {
    return { label: 'DeepSeek · Pública', remote: true, configured: true, title: 'Sessão pública ativa no DeepSeek. Clique para conferir status ou voltar para Local.' };
  }
  const configured = Boolean(eng.remoteConfigured);
  return {
    label: 'Motor: Local',
    remote: false,
    configured,
    title: configured
      ? 'Tudo roda localmente no seu Mac. Clique para ativar o DeepSeek em sessão pública.'
      : 'Tudo roda localmente. Configure a chave DeepSeek no Keychain para ativar o modo público.',
  };
}

/** Multi-seleção de falas com suporte a intervalo (Shift+clique). */
export function toggleSelection(selected, id, { allIds = [], lastId = null, shiftKey = false } = {}) {
  const next = new Set(selected);
  if (shiftKey && lastId && allIds.includes(lastId) && allIds.includes(id)) {
    const a = allIds.indexOf(lastId);
    const b = allIds.indexOf(id);
    for (const item of allIds.slice(Math.min(a, b), Math.max(a, b) + 1)) next.add(item);
    return next;
  }
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

/** Resumo curto do contexto anexado ao campo de pergunta. */
export function selectionChipLabel({ ids = [], text = '', attachmentIds = [] } = {}) {
  const parts = [];
  if (ids.length) parts.push(count(ids.length, 'fala', 'falas'));
  if (attachmentIds.length) parts.push(count(attachmentIds.length, 'anexo', 'anexos'));
  if (parts.length === 0 && text.trim()) {
    const clean = text.trim().replace(/\s+/g, ' ');
    const clipped = clean.length > 42 ? `${clean.slice(0, 41)}…` : clean;
    return `"${clipped}"`;
  }
  return parts.join(' + ');
}

/** Filtro sem acento para a busca unificada ⌘K. */
export function matchesSearch(text, query) {
  const needle = String(query ?? '').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  if (!needle) return true;
  const hay = String(text ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  return needle.split(/\s+/).every(token => hay.includes(token));
}

/** ⌘K / Ctrl+K abre a busca unificada nos três painéis. */
export function isSearchShortcut(event) {
  return String(event?.key ?? '').toLowerCase() === 'k' && (event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && !event.repeat;
}

/** Rótulo honesto do motor usado em cada resposta ou insight. */
export function engineTagLabel(engine, fallbackReason) {
  if (engine === 'deepseek') return 'DeepSeek';
  if (fallbackReason === 'sensitive_term' || fallbackReason === 'confidential_source') return 'Local (protegido)';
  if (fallbackReason === 'remote_error' || fallbackReason === 'cooldown') return 'Local (reserva)';
  if (fallbackReason === 'vision_local') return 'Local (visão)';
  return 'Local';
}

export function actionTagLabel(action) {
  const map = { insight: 'Insight', rebut: 'Objeção', summarize: 'Resumo', custom: 'Pedido', answer: 'Resposta' };
  return map[action] ?? 'Resposta';
}
