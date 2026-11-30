import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { spawn } from 'node:child_process';
import http from 'node:http';
import net from 'node:net';
import { afterEach, describe, expect, test } from 'bun:test';
import { DEFAULTS, parseArgs, startDropOnceProxy } from '../../public/qa/drop-once.mjs';

const realSetTimeout = globalThis.setTimeout;

interface Hit { method: string, path: string, body: string }

const servers: Server[] = [];

async function listen(server: Server): Promise<number> {
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', () => resolve()); });
  servers.push(server);
  return (server.address() as AddressInfo).port;
}

async function stubBunkai(): Promise<{ url: string, hits: Hit[] }> {
  const hits: Hit[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => { chunks.push(chunk); });
    req.on('end', () => {
      const path = (req.url ?? '/').split('?')[0];
      hits.push({ method: req.method ?? '', path, body: Buffer.concat(chunks).toString() });
      const status = req.method === 'POST' ? 201 : 200;
      res.writeHead(status, { 'content-type': 'application/json', 'set-cookie': ['a=1; Path=/', 'b=2; Path=/'] });
      res.end(JSON.stringify({ run: { id: `run-${hits.length}` } }));
    });
  });
  const port = await listen(server);
  return { url: `http://127.0.0.1:${port}`, hits };
}

async function proxyTo(target: string, extra: Partial<typeof DEFAULTS> = {}) {
  const lines: string[] = [];
  const server = await startDropOnceProxy({ ...DEFAULTS, target, port: 0, ...extra, log: (line: string) => lines.push(line) });
  servers.push(server);
  const { address, port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, address, lines };
}

const post = async (url: string, body: string) => fetch(`${url}/api/v1/runs?retry=1`, {
  method: 'POST',
  headers: { 'authorization': 'Bearer bk_pat_secret_value', 'content-type': 'application/json', 'idempotency-key': 'key-1' },
  body,
});

afterEach(async () => {
  await Promise.all(servers.splice(0).map(async server => new Promise<void>((resolve) => {
    server.closeAllConnections();
    server.close(() => resolve());
  })));
});

describe('drop-once proxy', () => {
  test('the server completes the first matching write, the client never gets the answer, the retry passes', async () => {
    const stub = await stubBunkai();
    const proxy = await proxyTo(stub.url);

    const first = await post(proxy.url, '{"test_id":"t-1"}').then(() => 'answered', () => 'lost');
    expect(first).toBe('lost');
    expect(stub.hits).toEqual([{ method: 'POST', path: '/api/v1/runs', body: '{"test_id":"t-1"}' }]);

    const retry = await post(proxy.url, '{"test_id":"t-1"}');
    expect(retry.status).toBe(201);
    expect(await retry.json()).toEqual({ run: { id: 'run-2' } });
    expect(stub.hits).toHaveLength(2);
  });

  test('other methods and paths pass through and do not use up the drop', async () => {
    const stub = await stubBunkai();
    const proxy = await proxyTo(stub.url);

    expect((await fetch(`${proxy.url}/api/v1/runs`)).status).toBe(200);
    expect((await fetch(`${proxy.url}/api/v1/runs/run-1/steps`, { method: 'POST' })).status).toBe(201);
    const dropped = await post(proxy.url, '{}').then(() => 'answered', () => 'lost');
    expect(dropped).toBe('lost');
  });

  test('method and path are configurable', async () => {
    const stub = await stubBunkai();
    const proxy = await proxyTo(stub.url, { method: 'PATCH', path: '/api/v1/bugs/b-1' });

    expect((await post(proxy.url, '{}')).status).toBe(201);
    const dropped = await fetch(`${proxy.url}/api/v1/bugs/b-1`, { method: 'PATCH', body: '{}' }).then(() => 'answered', () => 'lost');
    expect(dropped).toBe('lost');
    expect(stub.hits.map(h => h.method)).toEqual(['POST', 'PATCH']);
  });

  test('every set-cookie of the answer reaches the client', async () => {
    const stub = await stubBunkai();
    const proxy = await proxyTo(stub.url);

    const res = await fetch(`${proxy.url}/api/v1/me`);
    expect(res.headers.getSetCookie()).toEqual(['a=1; Path=/', 'b=2; Path=/']);
  });

  test('it listens on loopback only and logs no header, body or query', async () => {
    const stub = await stubBunkai();
    const proxy = await proxyTo(stub.url);

    await post(proxy.url, '{"secret_body":"s3cr3t"}').catch(() => {});
    await post(proxy.url, '{"secret_body":"s3cr3t"}');

    expect(proxy.address).toBe('127.0.0.1');
    expect(proxy.lines).toEqual([
      'POST /api/v1/runs -> server answered 201, response DROPPED on purpose',
      'POST /api/v1/runs -> 201',
    ]);
  });

  test('an unreachable target answers 502 instead of crashing', async () => {
    const proxy = await proxyTo('http://127.0.0.1:1');

    const res = await fetch(`${proxy.url}/api/v1/runs`);
    expect(res.status).toBe(502);
    expect(proxy.lines).toEqual(['GET /api/v1/runs -> could not be forwarded to the target (502)']);
  });
});

describe('drop-once under node', () => {
  test('a client cut off mid-body does not stop the proxy, and Expect: 100-continue is forwarded', async () => {
    const stub = await stubBunkai();
    const child = spawn('node', ['public/qa/drop-once.mjs', '--target', stub.url, '--port', '0'], { stdio: ['ignore', 'pipe', 'pipe'] });
    try {
      const port = await new Promise<number>((resolve, reject) => {
        child.stdout.on('data', (chunk: Buffer) => {
          const match = /127\.0\.0\.1:(\d+)/.exec(chunk.toString());
          if (match) { resolve(Number(match[1])); }
        });
        child.once('exit', code => reject(new Error(`proxy exited with ${code}`)));
      });

      await new Promise<void>((resolve) => {
        const socket = net.connect(port, '127.0.0.1', () => {
          socket.write('POST /api/v1/bugs HTTP/1.1\r\nHost: x\r\nContent-Length: 100\r\n\r\npartial');
          realSetTimeout(() => { socket.destroy(); resolve(); }, 50);
        });
      });
      await new Promise<void>((resolve) => { realSetTimeout(resolve, 100); });
      expect(child.exitCode).toBeNull();

      const expectContinue = await fetch(`http://127.0.0.1:${port}/api/v1/bugs`, { method: 'POST', headers: { expect: '100-continue' }, body: '{}' });
      expect(expectContinue.status).toBe(201);
      expect(stub.hits.map(h => h.path)).toEqual(['/api/v1/bugs']);
    }
    finally {
      child.kill();
    }
  });
});

describe('drop-once options', () => {
  test('defaults: staging, port 8799, POST /api/v1/runs', () => {
    expect(parseArgs([], {})).toEqual({ target: 'https://staging-upexbunkai.vercel.app', port: 8799, method: 'POST', path: '/api/v1/runs', help: false });
  });

  test('flags override the defaults; PORT works when --port is absent', () => {
    expect(parseArgs(['--target', 'http://localhost:3000/', '--method', 'patch', '--path', '/api/v1/bugs/b-1'], { PORT: '8800' }))
      .toEqual({ target: 'http://localhost:3000', port: 8800, method: 'PATCH', path: '/api/v1/bugs/b-1', help: false });
    expect(parseArgs(['--port', '9000'], { PORT: '8800' }).port).toBe(9000);
  });

  test('bad input is refused with a reason', () => {
    expect(() => parseArgs(['--port', 'abc'], {})).toThrow('--port');
    expect(() => parseArgs(['--path', 'api/v1/runs'], {})).toThrow('--path');
    expect(() => parseArgs(['--target', 'staging'], {})).toThrow('--target');
    expect(() => parseArgs(['--verbose'], {})).toThrow('Unknown');
  });
});
