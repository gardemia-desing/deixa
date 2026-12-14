// Legacy structural predicate only. Authentication is enforced by createApp in http-app.js.
export function allowNativeRequest(method, headers, port) {
  const host = `127.0.0.1:${port}`;
  if (headers.host !== host) return false;
  if (['GET', 'HEAD'].includes(method)) return true;
  return headers.origin === `http://${host}` &&
    (headers['content-type'] || '').split(';', 1)[0].trim().toLowerCase() === 'application/json';
}
