import { createServer } from 'node:http';
import { readFile, realpath } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { randomBytes, timingSafeEqual } from 'node:crypto';

const STATIC = { '/': ['index.html', 'text/html; charset=utf-8'], '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/features-ui.js': ['features-ui.js', 'text/javascript; charset=utf-8'],
  '/meeting-ui.js': ['meeting-ui.js', 'text/javascript; charset=utf-8'], '/styles.css': ['styles.css', 'text/css; charset=utf-8'] };

export class HttpError extends Error {
  constructor(status, message, code) { super(message); this.status = status; if (code) this.code = code; }
}

function equalSecret(candidate, expected) {
  if (typeof candidate !== 'string' || !expected || candidate.length !== expected.length) return false;
  const bytes = Buffer.from(candidate);
  const reference = Buffer.from(expected);
  return bytes.length === reference.length && timingSafeEqual(bytes, reference);
}

function sameOrigin(request, port) {
  const origin = `http://127.0.0.1:${port}`;
  if (request.headers.host !== `127.0.0.1:${port}`) throw new HttpError(403, 'Host não autorizado.');
  if (request.headers.origin && request.headers.origin !== origin) throw new HttpError(403, 'Origem não autorizada.');
  if (!['same-origin', 'none', undefined].includes(request.headers['sec-fetch-site'])) throw new HttpError(403, 'Contexto de navegação não autorizado.');
  if (!['GET', 'HEAD'].includes(request.method) && request.headers.origin !== origin) throw new HttpError(403, 'Origem obrigatória.');
}

function headers(response) {
  response.setHeader('cache-control', 'no-store');
  response.setHeader('x-content-type-options', 'nosniff');
  response.setHeader('x-frame-options', 'DENY');
  response.setHeader('referrer-policy', 'no-referrer');
  response.setHeader('cross-origin-resource-policy', 'same-origin');
  response.setHeader('content-security-policy', "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
}

function json(response, code, value) {
  if (response.destroyed || response.writableEnded) return;
  response.writeHead(code, { 'content-type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(value));
}

/** Export iniciado pelo usuario: Markdown em memoria, nunca gravado pelo servidor. */
function download(response, { markdown, filename }) {
  response.writeHead(200, { 'content-type': 'text/markdown; charset=utf-8',
    'content-disposition': `attachment; filename="${filename}"` });
  response.end(markdown);
}

async function body(request, maxBytes = 16384) {
  if ((request.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json') throw new HttpError(415, 'Use application/json.');
  if (Number(request.headers['content-length']) > maxBytes) throw new HttpError(413, 'Corpo excedeu o limite.');
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBytes) throw new HttpError(413, 'Corpo excedeu o limite.');
    chunks.push(chunk);
  }
  let value;
  try { value = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new HttpError(400, 'JSON inválido.'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, 'Objeto JSON obrigatório.');
  return value;
}

function validField(input, rule) {
  if (rule.type === 'any') return true;
  if (rule.type === 'array') {
    if (!Array.isArray(input) || (rule.max && input.length > rule.max)) return false;
    return !rule.items || input.every(item => typeof item === rule.items && item.length <= (rule.itemMax ?? 240));
  }
  if (typeof input !== rule.type) return false;
  if (rule.max && input.length > rule.max) return false;
  return rule.type !== 'number' || Number.isSafeInteger(input);
}

function validate(value, schema) {
  if (Object.keys(value).some(key => !Object.hasOwn(schema, key))) throw new HttpError(400, 'Campo não permitido.');
  for (const [key, rule] of Object.entries(schema)) {
    const input = value[key];
    if (rule.optional && input === undefined) continue;
    if (!validField(input, rule)) throw new HttpError(400, 'Campo inválido.');
  }
  return value;
}

export function createApp({ runtime, root, instanceId = '' }) {
  const token = randomBytes(32).toString('hex');
  const clients = new Set();
  const server = createServer({ maxHeaderSize: 8192, requestTimeout: 10000, headersTimeout: 5000 }, (request, response) => {
    headers(response);
    void dispatch(request, response).catch(error => {
      if (response.headersSent) { response.destroy(); return; }
      response.shouldKeepAlive = false;
      const known = error instanceof HttpError;
      json(response, known ? error.status : 500, { error: known ? error.message : 'A operação falhou; tente novamente.', ...(known && error.code ? { code: error.code } : {}) });
      request.resume();
    });
  });
  server.keepAliveTimeout = 1000;
  server.maxConnections = 32;
  const port = () => server.address()?.port;
  const cookieName = () => `meetly_${port()}`;

  function authenticate(request) {
    const cookies = (request.headers.cookie || '').split(';').map(part => part.trim()).filter(part => part.startsWith(`${cookieName()}=`));
    const cookie = cookies.length === 1 ? cookies[0].slice(cookieName().length + 1) : '';
    const bearer = request.headers.authorization?.replace(/^Bearer /, '');
    if (!equalSecret(cookie, token) && !equalSecret(bearer, token)) throw new HttpError(401, 'Sessão local não autorizada.');
  }

  async function dispatch(request, response) {
    sameOrigin(request, port());
    if (!request.url.startsWith('/')) throw new HttpError(400, 'Caminho inválido.');
    const url = new URL(request.url, `http://127.0.0.1:${port()}`);
    // Credentials and content never belong in URL/query strings.
    if (url.search) throw new HttpError(400, 'Parâmetros na URL não são aceitos.');
    if (publicRoute(request, response, url.pathname)) return;
    const bootstrap = request.method === 'GET' && ['/', '/index.html'].includes(url.pathname);
    const nativeBootstrap = bootstrap && equalSecret(request.headers['x-meetly-instance'], instanceId);
    if (!nativeBootstrap) authenticate(request);
    if (bootstrap) response.setHeader('set-cookie', `${cookieName()}=${token}; HttpOnly; SameSite=Strict; Path=/`);
    if (request.method === 'POST') return post(request, response, url.pathname);
    if (request.method !== 'GET') throw new HttpError(404, 'Não encontrado.');
    const routes = { '/events': () => events(request, response), '/api/status': () => json(response, 200, runtime.status()),
      '/api/transcript': () => json(response, 200, runtime.transcript()), '/api/insights': () => json(response, 200, runtime.getInsights()),
      '/api/steering': () => json(response, 200, runtime.getSteering?.() ?? { current: null, history: [] }),
      '/api/visuals': () => json(response, 200, { visuals: runtime.listVisuals?.() ?? [] }),
      '/api/ata': () => download(response, runtime.minutes('ata')), '/api/respostas': () => download(response, runtime.minutes('respostas')) };
    if (routes[url.pathname]) return routes[url.pathname]();
    if (serveDynamic(response, url.pathname)) return;
    return serveStatic(response, url.pathname);
  }

  function serveDynamic(response, path) {
    const att = /^\/api\/attachments\/([a-z0-9-]{8,64})$/i.exec(path);
    if (att && runtime.getAttachment) {
      const item = runtime.getAttachment(att[1]);
      response.writeHead(200, { 'content-type': item.mime });
      response.end(item.buffer);
      return true;
    }
    const vis = /^\/api\/visuals\/([a-z0-9-]{8,64})\/svg$/i.exec(path);
    if (vis && runtime.visuals) {
      const item = runtime.visuals.get(vis[1]);
      if (!item) throw new HttpError(404, 'Visual não encontrado.');
      response.writeHead(200, { 'content-type': 'image/svg+xml; charset=utf-8', 'content-disposition': 'attachment; filename="diagrama-deixa.svg"' });
      response.end(item.svgDark);
      return true;
    }
    return false;
  }

  function publicRoute(request, response, path) {
    if (request.method !== 'GET') return false;
    if (path === '/health') { json(response, 200, { ok: true }); return true; }
    if (path !== '/api/native-ready') return false;
    if (!equalSecret(request.headers['x-meetly-instance'], instanceId)) throw new HttpError(401, 'Instância não autorizada.');
    json(response, 200, { instance: instanceId });
    return true;
  }

  async function serveStatic(response, path) {
    if (!STATIC[path]) throw new HttpError(404, 'Não encontrado.');
    const [name, type] = STATIC[path];
    const webRoot = await realpath(join(root, 'web'));
    const file = await realpath(join(webRoot, name));
    if (!file.startsWith(`${webRoot}${sep}`)) throw new HttpError(403, 'Arquivo não permitido.');
    response.writeHead(200, { 'content-type': type });
    response.end(await readFile(file));
  }

  async function post(request, response, path) {
    const maxBytes = path === '/api/attachments' ? 12 * 1024 * 1024 : 16384;
    const payload = await body(request, maxBytes);
    const routes = {
      '/api/start': [{}, () => runtime.start()],
      '/api/stop': [{}, () => runtime.stop()],
      '/api/asr/restart': [{}, () => runtime.restartAsr()],
      '/api/session/discard': [{}, () => runtime.discard()],
      '/api/session/policy': [{ confirmed: { type: 'boolean', optional: true }, dataClass: { type: 'string', max: 20, optional: true }, sessionId: { type: 'string', max: 64, optional: true }, sessionEpoch: { type: 'number', optional: true }, engine: { type: 'string', max: 20, optional: true } }, () => runtime.consent(payload)],
      '/api/session/features': [{ autoAnswer: { type: 'boolean', optional: true }, insights: { type: 'boolean', optional: true }, liveContext: { type: 'boolean', optional: true }, steering: { type: 'boolean', optional: true }, mode: { type: 'string', max: 20, optional: true } }, () => runtime.setFeatures(payload)],
      '/api/autopilot': [{ enabled: { type: 'boolean' } }, () => runtime.setPilot(payload.enabled)],
      '/api/ask': [{ question: { type: 'string', max: 4000, optional: true }, action: { type: 'string', max: 24, optional: true }, selectedIds: { type: 'array', max: 20, items: 'string', itemMax: 64, optional: true }, selectedText: { type: 'string', max: 3000, optional: true }, attachmentIds: { type: 'array', max: 10, items: 'string', itemMax: 64, optional: true }, engine: { type: 'string', max: 20, optional: true } }, () => runtime.ask(payload.question ?? '', payload)],
      '/api/brief': [{ topic: { type: 'string', max: 200 } }, () => runtime.brief(payload.topic)],
      '/api/radar/context': [{ theme: { type: 'string', max: 240, optional: true }, goal: { type: 'string', max: 240, optional: true }, mode: { type: 'string', max: 20, optional: true }, agenda: { type: 'array', max: 8, items: 'string', itemMax: 120, optional: true }, focusTopic: { type: 'string', max: 120, optional: true }, mutedClarifications: { type: 'boolean', optional: true }, answerClarification: { type: 'object', optional: true }, dismissClarification: { type: 'object', optional: true } }, () => runtime.updateRadarContext(payload)],
      '/api/radar/item': [{ action: { type: 'string', max: 20 }, field: { type: 'string', max: 24 }, id: { type: 'string', max: 64, optional: true }, text: { type: 'string', max: 240, optional: true }, kind: { type: 'string', max: 20, optional: true }, owner: { type: 'string', max: 10, optional: true }, due: { type: 'string', max: 80, optional: true }, focus: { type: 'boolean', optional: true } }, () => runtime.mutateRadarItem(payload)],
      '/api/steer': [{ selectedIds: { type: 'array', max: 20, items: 'string', itemMax: 64, optional: true }, selectedText: { type: 'string', max: 3000, optional: true } }, () => runtime.steerNow(payload)],
      '/api/attachments': [{ name: { type: 'string', max: 120, optional: true }, dataBase64: { type: 'string', max: 12 * 1024 * 1024, optional: true }, text: { type: 'string', max: 1024 * 1024, optional: true }, anchorSegmentId: { type: 'string', max: 64, optional: true }, note: { type: 'string', max: 240, optional: true }, global: { type: 'boolean', optional: true } }, () => runtime.addAttachment(payload)],
      '/api/attachments/delete': [{ id: { type: 'string', max: 64 } }, () => runtime.removeAttachment(payload.id)],
      '/api/visual': [{ prompt: { type: 'string', max: 1000, optional: true }, kind: { type: 'string', max: 20, optional: true }, selectedIds: { type: 'array', max: 20, items: 'string', itemMax: 64, optional: true }, selectedText: { type: 'string', max: 3000, optional: true }, attachmentIds: { type: 'array', max: 10, items: 'string', itemMax: 64, optional: true }, refineId: { type: 'string', max: 64, optional: true } }, () => runtime.generateVisual(payload)],
      '/api/knowledge/reload': [{}, () => ({ chunks: runtime.reloadKnowledge() })],
      '/api/knowledge/sync': [{}, () => runtime.syncKnowledge()],
      '/api/agent/preview': [{ agentId: { type: 'string', max: 40 }, instruction: { type: 'string', max: 4000 }, include: { type: 'object' }, transcriptMinutes: { type: 'number', optional: true }, workspace: { type: 'any', optional: true } }, () => runtime.agentPreview(payload)],
      '/api/agent/launch': [{ previewId: { type: 'string', max: 64 }, confirmEgress: { type: 'boolean', optional: true } }, () => runtime.agentLaunch(payload)],
      '/api/agent/reveal': [{ folderId: { type: 'string', max: 64 } }, () => runtime.agentReveal(payload)],
      '/api/knowledge/save-meeting': [{ sessionId: { type: 'string', max: 64 } }, () => runtime.saveMeeting(payload.sessionId)],
    };
    const route = routes[path];
    if (!route) throw new HttpError(404, 'Não encontrado.');
    validate(payload, route[0]);
    const result = await route[1]();
    json(response, 200, { ok: true, ...result });
  }

  function write(client, event, data) {
    if (client.destroyed || client.writableLength > 524288) { client.destroy(); clients.delete(client); return; }
    client.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  }

  function events(request, response) {
    if (clients.size >= 8) throw new HttpError(429, 'Limite de conexões ao vivo.');
    response.writeHead(200, { 'content-type': 'text/event-stream', connection: 'keep-alive' });
    clients.add(response);
    write(response, 'status', runtime.status());
    for (const entry of runtime.transcript().transcript.slice(-60)) write(response, 'transcript', entry);
    const insight = runtime.getInsights();
    write(response, 'insight', { state: insight.state });
    for (const card of [...insight.briefings].reverse()) write(response, 'briefing', card);
    const steer = runtime.getSteering?.();
    if (steer?.current) write(response, 'steer', steer);
    for (const item of runtime.listAttachments?.() ?? []) write(response, 'attachment:add', item);
    for (const vis of [...(runtime.listVisuals?.() ?? [])].reverse()) write(response, 'visual', vis);
    const timer = setInterval(() => { if (!response.destroyed) response.write(': ping\n\n'); }, 15000);
    response.on('close', () => { clearInterval(timer); clients.delete(response); });
  }

  const forward = (event, data) => { for (const client of clients) write(client, event, data); };
  runtime.on('event', forward);
  server.on('close', () => { runtime.off('event', forward); for (const client of clients) client.destroy(); });
  return { server, runtime };
}
