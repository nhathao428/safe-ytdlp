'use strict';

/**
 * A minimal HTTP service built on safe-ytdlp, using only the Node standard
 * library so the example stays dependency-free.
 *
 *   node example/server.js
 *   curl -X POST localhost:3000/info -H 'content-type: application/json' \
 *        -d '{"url":"https://www.tiktok.com/@user/video/123"}'
 *
 * It demonstrates the three things that matter in production: one shared
 * client, error codes mapped to HTTP statuses, and error details kept on the
 * server side.
 */

const http = require('node:http');
const { SafeYtdlp, SafeYtdlpError } = require('../src/index');

const PORT = Number(process.env.PORT) || 3000;
const MAX_BODY_BYTES = 8 * 1024;

// One shared client. The concurrency cap is per instance, so building a new
// one per request would silently remove the limit.
const client = new SafeYtdlp({
  allowedHosts: ['tiktok.com', 'facebook.com'],
  concurrency: 2,
  maxQueue: 50,
  timeoutMs: 30000,
});

/** Map each error code to the status the client should see. */
const STATUS_BY_CODE = {
  E_URL_INVALID: 400,
  E_HOST_NOT_ALLOWED: 403,
  E_ARG_INVALID: 400,
  E_TIMEOUT: 504,
  E_OUTPUT_LIMIT: 502,
  E_PROCESS: 502,
  E_QUEUE_FULL: 429,
  E_ABORTED: 499,
};

/**
 * Read a JSON body with a hard size cap, so a large upload cannot exhaust
 * memory before routing even happens.
 *
 * @param {http.IncomingMessage} req
 * @returns {Promise<object>}
 */
function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;

    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch {
        reject(new Error('Body is not valid JSON'));
      }
    });
    req.on('error', reject);
  });
}

/**
 * @param {http.ServerResponse} res
 * @param {number} status
 * @param {object} payload
 */
function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/health') {
    sendJson(res, 200, { ok: true, ...client.stats });
    return;
  }

  if (req.method !== 'POST' || req.url !== '/info') {
    sendJson(res, 404, { error: 'not_found' });
    return;
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    sendJson(res, 400, { error: 'bad_request', detail: err.message });
    return;
  }

  try {
    const info = await client.getInfo(body.url);
    sendJson(res, 200, {
      id: info.id,
      title: info.title,
      duration: info.duration,
    });
  } catch (err) {
    if (err instanceof SafeYtdlpError) {
      // The code is safe to expose. The message and stderr are not: they can
      // leak internal paths and resolved addresses.
      console.error('[safe-ytdlp] %s: %s', err.code, err.message);
      sendJson(res, STATUS_BY_CODE[err.code] || 500, { error: err.code });
      return;
    }
    console.error('[safe-ytdlp] unexpected error', err);
    sendJson(res, 500, { error: 'internal' });
  }
});

server.listen(PORT, () => {
  console.log('listening on http://localhost:' + PORT);
  console.log('allowed hosts:', client.allowedHosts.join(', '));
});
