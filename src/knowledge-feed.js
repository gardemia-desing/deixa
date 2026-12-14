import { loadSourcesConfig, syncSources } from './knowledge-sync.js';

const DEFAULT_INTERVAL_MIN = 5;
const clean = (report, chunks) => ({ chunks, changed: report.changed, added: report.added, updated: report.updated,
  removed: report.removed, files: report.files, skipped: report.skipped,
  sources: report.sources.map(({ name, status, files, error }) => ({ name, status, files, ...(error ? { error } : {}) })) });

/** "Base atualizada: +3 · 1 alterada · −0 (Vault)". */
export function changeMessage({ added, updated, removed }) {
  return `Base atualizada: +${added} · ${updated} ${updated === 1 ? 'alterada' : 'alteradas'} · −${removed} (Vault)`;
}

/**
 * Alimenta a base continuamente: espelha o Vault, confere a raiz e recarrega o
 * indice so quando algo mudou. Um sync por vez; falha nunca derruba o app.
 */
export class KnowledgeFeed {
  /** @param {{sourcesFile: string, knowledge: object, knowledgeRoot?: string, home: string, onChange: Function, log: Function, now?: Function, sync?: Function, load?: Function}} options */
  constructor(options) {
    const { sync = syncSources, load = loadSourcesConfig, now = Date.now, ...rest } = options;
    Object.assign(this, rest, { now, syncFn: sync, loadFn: load });
    const { knowledge } = rest;
    this.timer = null;
    this.inflight = null;
    this.closed = false;
    this.unavailable = false;
    this.lastError = '';
    this.fingerprint = knowledge.fingerprint();
    this.state = { enabled: true, running: true, lastRunAt: null, lastChangeAt: null, files: 0, intervalMinutes: DEFAULT_INTERVAL_MIN, sources: [], error: '' };
  }

  status() { return { ...this.state, sources: this.state.sources.map(source => ({ ...source })) }; }

  /** A base foi recarregada por fora (reunião salva): o próximo ciclo não recarrega à toa. */
  markLoaded() { this.fingerprint = this.knowledge.fingerprint(); }

  start() {
    if (this.closed || this.timer) return;
    this.timer = setTimeout(() => { void this.tick(); }, 0);
    this.timer.unref?.();
  }

  close() { this.closed = true; clearTimeout(this.timer); this.timer = null; }

  async tick() {
    try { await this.run(); } catch { /* o proximo ciclo tenta de novo */ }
    if (this.closed) return;
    this.timer = setTimeout(() => { void this.tick(); }, this.state.intervalMinutes * 60000);
    this.timer.unref?.();
  }

  /** Roda um ciclo (ou junta-se ao que ja esta em curso). `force` recarrega mesmo sem mudança. */
  run({ force = false } = {}) {
    if (this.inflight) return this.inflight;
    this.state.running = true;
    this.inflight = Promise.resolve().then(() => this.cycle(force)).finally(() => {
      this.inflight = null;
      this.state.running = false;
      if (!this.closed) this.onChange();
    });
    return this.inflight;
  }

  cycle(force) {
    // A raiz vem da configuracao, nao do indice: com modelo nao confiavel o indice so lista pastas publicas.
    const knowledgeRoot = this.knowledgeRoot ?? this.knowledge.paths[0];
    let loaded;
    let report;
    try {
      loaded = this.loadFn(this.sourcesFile, { home: this.home, knowledgeRoot });
      report = loaded.enabled ? this.syncFn(loaded.config, { knowledgeRoot, now: this.now() })
        : { changed: false, added: 0, updated: 0, removed: 0, files: this.state.files, sources: this.status().sources, skipped: {} };
    } catch { return this.failed(); }
    const moved = this.knowledge.fingerprint() !== this.fingerprint;
    if (force || moved) { this.knowledge.load(); this.fingerprint = this.knowledge.fingerprint(); }
    this.record(loaded, report, moved);
    return clean(report, this.knowledge.chunks.length);
  }

  /** O sync lancou (raiz nao gravavel, volume sumiu): o erro aparece no status em vez de ficar mudo. */
  failed() {
    const error = 'Não consegui gravar na pasta da base. A última cópia foi mantida.';
    this.state.error = error;
    this.state.lastRunAt = this.now();
    this.announce({ error }, this.state.sources);
    return { ...clean({ changed: false, added: 0, updated: 0, removed: 0, files: this.state.files, skipped: {}, sources: this.state.sources }, this.knowledge.chunks.length), error };
  }

  record(loaded, report, moved) {
    const at = this.now();
    const sources = report.sources.map(({ name, status, files }) => ({ name, status, files }));
    Object.assign(this.state, { enabled: Boolean(loaded.enabled), lastRunAt: at, files: report.files, sources,
      error: loaded.error ?? '', ...(loaded.enabled ? { intervalMinutes: loaded.config.intervalMinutes } : {}) });
    if (report.changed || moved) this.state.lastChangeAt = at;
    if (report.changed) this.log(changeMessage(report));
    this.announce(loaded, sources);
  }

  /** Avisos por transição: nunca repete enquanto o estado não muda. */
  announce(loaded, sources) {
    const down = sources.some(source => source.status === 'unavailable');
    if (down && !this.unavailable) this.log('Vault indisponível — usando a última cópia');
    this.unavailable = down;
    const error = loaded.error ?? '';
    if (error && error !== this.lastError) this.log(error, 'error');
    this.lastError = error;
  }
}
