'use strict';

const { localEndpoint } = require('./settings.cjs');
const ORIGIN = 'cluster-watcher://app';

/** Only the bundled top-level document may request desktop operations. */
function trustedSender(event, webContents) {
  return event.sender === webContents && event.senderFrame === webContents.mainFrame
    && event.senderFrame.url === `${ORIGIN}/`;
}

/** Limit the renderer's API bridge to the existing dashboard's operations. */
function allowedApi(method, pathname) {
  if (/^\/api\/v1\/storage-analysis\/[0-9a-f]{64}$/.test(pathname)) return method === 'GET';
  if (/^\/api\/v1\/storage-analysis\/[0-9a-f]{64}\/(start|stop)$/.test(pathname)) return method === 'POST';
  if (method === 'GET') return /^\/api\/v1\/(service|snapshot|sessions|config|jobs(?:\/[^/]+\/[^/]+\/(?:log|script))?)$/.test(pathname);
  if (method === 'PUT') return pathname === '/api/v1/config';
  if (method === 'POST') return /^\/api\/v1\/jobs\/[^/]+\/[^/]+\/(?:cancel|hold)$/.test(pathname);
  return false;
}

/** Forward JSON only to the selected loopback backend; never follow redirects. */
async function proxyApi(request, endpoint, fetcher = fetch) {
  const incoming = new URL(request.url);
  if (!allowedApi(request.method, incoming.pathname)) return new Response('Not found', { status: 404 });
  const target = new URL(incoming.pathname + incoming.search, localEndpoint(endpoint));
  const headers = {};
  for (const key of ['accept', 'content-type', 'if-match', 'if-none-match']) {
    if (request.headers.has(key)) headers[key] = request.headers.get(key);
  }
  const body = ['POST', 'PUT'].includes(request.method) ? await request.text() : undefined;
  if (body && Buffer.byteLength(body) > 1024 * 1024) return new Response('Request too large', { status: 413 });
  try {
    const response = await fetcher(target, { method: request.method, headers, body,
      redirect: 'error', signal: AbortSignal.any([request.signal, AbortSignal.timeout(15000)]) });
    const outgoing = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
    for (const key of ['etag', 'retry-after']) if (response.headers.has(key)) outgoing[key] = response.headers.get(key);
    if (response.status !== 304 && !response.headers.get('content-type')?.includes('application/json')) {
      await response.body?.cancel();
      return Response.json({ error: 'The selected endpoint did not return Cluster Watcher JSON.' }, { status: 502 });
    }
    return new Response(response.status === 304 ? null : response.body, { status: response.status, headers: outgoing });
  } catch (error) {
    return Response.json({ error: `Service request failed: ${error.message}` }, { status: 503 });
  }
}

module.exports = { ORIGIN, trustedSender, allowedApi, proxyApi };
