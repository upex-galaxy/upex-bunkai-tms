import http from 'node:http';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

export const DEFAULTS = {
  target: 'https://staging-upexbunkai.vercel.app',
  port: 8799,
  method: 'POST',
  path: '/api/v1/runs',
};

export const USAGE = `drop-once: a local proxy that lets the server finish ONE write and then loses its answer.

Usage:
  node drop-once.mjs [--target <url>] [--port <n>] [--method <verb>] [--path </api/...>]

  --target  Bunkai to forward to       (default ${DEFAULTS.target})
  --port    local port to listen on    (default ${DEFAULTS.port}; env PORT also works)
  --method  method of the request to drop (default ${DEFAULTS.method})
  --path    path of the request to drop, without query (default ${DEFAULTS.path})

Point your client at http://127.0.0.1:<port> instead of the target. Every request
is forwarded. The first one matching --method and --path whose answer comes back
reaches the server, which completes it, and then its connection is cut before the
answer arrives. Everything after that passes through. Restart the proxy to drop again.

It listens on 127.0.0.1 only and logs method, path and status, never headers or bodies.
Needs Node 18.14 or later, or Bun.`;

const HOP_BY_HOP = new Set(['connection', 'keep-alive', 'transfer-encoding', 'content-length', 'content-encoding', 'host', 'upgrade', 'proxy-connection', 'te', 'trailer', 'expect']);

export function parseArgs(argv, env = {}) {
  const options = { ...DEFAULTS, port: env.PORT ? Number(env.PORT) : DEFAULTS.port, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === '--help' || flag === '-h') {
      options.help = true;
      continue;
    }
    const value = argv[i + 1];
    if (!['--target', '--port', '--method', '--path'].includes(flag) || value === undefined) {
      throw new Error(`Unknown or incomplete option: ${flag}. Run with --help.`);
    }
    options[flag.slice(2)] = flag === '--port' ? Number(value) : value;
    i += 1;
  }
  options.target = options.target.replace(/\/+$/, '');
  options.method = options.method.toUpperCase();
  if (!Number.isInteger(options.port) || options.port < 0 || options.port > 65535) {
    throw new Error('--port must be a whole number between 0 and 65535.');
  }
  if (!options.path.startsWith('/')) {
    throw new Error('--path must start with /.');
  }
  if (!/^https?:\/\/[^/]+/.test(options.target)) {
    throw new Error('--target must be an http(s) URL.');
  }
  return options;
}

export function createDropOnceProxy({ target, method, path, log = console.log }) {
  let dropped = false;
  const badGateway = (req, res, pathOnly, reason) => {
    log(`${req.method} ${pathOnly} -> ${reason} (502)`);
    if (res.headersSent || res.destroyed) {
      req.socket.destroy();
      return;
    }
    res.writeHead(502, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: { code: 'bad_gateway', message: `drop-once: ${reason}.` } }));
  };

  const handle = async (req, res, pathOnly) => {
    const chunks = [];
    for await (const chunk of req) { chunks.push(chunk); }
    const headers = {};
    for (const [name, value] of Object.entries(req.headers)) {
      if (!HOP_BY_HOP.has(name) && value !== undefined) { headers[name] = Array.isArray(value) ? value.join(', ') : value; }
    }
    headers['accept-encoding'] = 'identity';

    let upstream;
    try {
      upstream = await fetch(target + (req.url ?? '/'), {
        method: req.method,
        headers,
        body: chunks.length ? Buffer.concat(chunks) : undefined,
        redirect: 'manual',
      });
    }
    catch {
      badGateway(req, res, pathOnly, 'could not be forwarded to the target');
      return;
    }
    const body = Buffer.from(await upstream.arrayBuffer());

    if (!dropped && req.method === method && pathOnly === path) {
      dropped = true;
      log(`${req.method} ${pathOnly} -> server answered ${upstream.status}, response DROPPED on purpose`);
      req.socket.destroy();
      return;
    }

    log(`${req.method} ${pathOnly} -> ${upstream.status}`);
    const out = {};
    upstream.headers.forEach((value, name) => {
      if (!HOP_BY_HOP.has(name) && name !== 'set-cookie') { out[name] = value; }
    });
    const cookies = upstream.headers.getSetCookie?.() ?? [];
    if (cookies.length) { out['set-cookie'] = cookies; }
    res.writeHead(upstream.status, out);
    res.end(body);
  };

  return http.createServer((req, res) => {
    const pathOnly = (req.url ?? '/').split('?')[0];
    handle(req, res, pathOnly).catch(() => badGateway(req, res, pathOnly, 'the request or its answer was cut off'));
  });
}

export function startDropOnceProxy(options) {
  const server = createDropOnceProxy(options);
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port, '127.0.0.1', () => resolve(server));
  });
}

async function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2), process.env);
  }
  catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(2);
  }
  if (options.help) {
    console.log(USAGE);
    return;
  }
  const server = await startDropOnceProxy(options);
  const { port } = server.address();
  console.log(`drop-once ready on http://127.0.0.1:${port} -> ${options.target}; will drop the first ${options.method} ${options.path}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
