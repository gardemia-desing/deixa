import { config } from './config.js';
import { createRuntime } from './runtime.js';
import { createApp } from './http-app.js';

const runtime = createRuntime(config);
runtime.agents.startDiscovery();
const { server } = createApp({ runtime, root: config.root, instanceId: process.env.MEETLY_INSTANCE_ID || '' });
let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  await runtime.close();
  server.close(() => process.exit(0));
  server.closeAllConnections();
  setTimeout(() => process.exit(1), 1500).unref();
}
process.on('SIGINT', () => { void shutdown(); });
process.on('SIGTERM', () => { void shutdown(); });
server.on('error', () => { process.stderr.write('A Deixa não conseguiu abrir a porta local.\n'); void shutdown(); });
server.listen(config.port, '127.0.0.1', () => {
  process.stdout.write(`Deixa em http://127.0.0.1:${server.address().port} — captura desligada, sessão efêmera.\n`);
});
const session = runtime.session;
const status = () => runtime.status();
export { server, session, status, runtime };
