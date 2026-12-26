#!/usr/bin/env node
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

// GitHub Pages MIME 표(plan "캐시 호환 검증"). .js 는 로컬 모델 가정이며 운영 확인은 배포 단계다.
export const PAGES_MIME = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.ico': 'image/x-icon',
});

// 텍스트 자산은 Windows 체크아웃(CRLF)이어도 Git 게시 바이트(LF)로 내보낸다. 이미지는 원바이트 그대로 둔다.
export const TEXT_EXTENSIONS = new Set(['.html', '.css', '.js', '.mjs', '.svg', '.json', '.txt']);

export function mimeTypeFor(file) {
  return PAGES_MIME[extname(file).toLowerCase()] ?? 'application/octet-stream';
}

export function normalizePublishedBytes(file, bytes) {
  if (!TEXT_EXTENSIONS.has(extname(file).toLowerCase())) return bytes;
  return Buffer.from(bytes.toString('latin1').replaceAll('\r\n', '\n'), 'latin1');
}

export async function readPublishedFile(root, requestPath) {
  let pathname;
  try {
    pathname = decodeURIComponent(requestPath);
  } catch {
    return null;
  }
  if (pathname.includes('\0')) return null;
  const relative = pathname.replace(/^\/+/, '') || 'index.html';
  const resolvedRoot = resolve(root);
  const candidate = resolve(resolvedRoot, relative.endsWith('/') ? `${relative}index.html` : relative);
  if (candidate !== resolvedRoot && !candidate.startsWith(resolvedRoot + sep)) return null;
  try {
    const info = await stat(candidate);
    const file = info.isDirectory() ? resolve(candidate, 'index.html') : candidate;
    const bytes = await readFile(file);
    return { file, bytes: normalizePublishedBytes(file, bytes) };
  } catch {
    return null;
  }
}

export function createStaticHandler({ root }) {
  const resolvedRoot = resolve(root);
  return async (request, response) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.writeHead(405, { Allow: 'GET, HEAD', 'Content-Type': 'text/plain; charset=utf-8' });
      response.end(request.method === 'HEAD' ? undefined : 'Method Not Allowed');
      return;
    }
    let pathname;
    try {
      pathname = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
    } catch {
      response.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      response.end('Bad Request');
      return;
    }
    const found = await readPublishedFile(resolvedRoot, pathname);
    if (!found) {
      response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-cache' });
      response.end(request.method === 'HEAD' ? undefined : 'Not Found');
      return;
    }
    response.writeHead(200, {
      'Content-Type': mimeTypeFor(found.file),
      'Content-Length': found.bytes.length,
      'Cache-Control': 'no-cache',
    });
    response.end(request.method === 'HEAD' ? undefined : found.bytes);
  };
}

export function startStaticServer({ root = resolve('docs'), port = 4173, host = '127.0.0.1' } = {}) {
  const resolvedRoot = resolve(root);
  const server = createServer(createStaticHandler({ root: resolvedRoot }));
  return new Promise((resolvePromise, reject) => {
    const onError = (error) => {
      server.off('listening', onListening);
      reject(error);
    };
    const onListening = () => {
      server.off('error', onError);
      const address = server.address();
      const actualPort = typeof address === 'object' && address ? address.port : port;
      resolvePromise({
        server,
        root: resolvedRoot,
        host,
        port: actualPort,
        url: `http://${host}:${actualPort}`,
      });
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });
}

function parseArgs(argv) {
  const args = { root: resolve('docs'), port: 4173, host: '127.0.0.1' };
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (key === '--root') args.root = resolve(argv[++i]);
    else if (key === '--port') args.port = Number(argv[++i]);
    else if (key === '--host') args.host = argv[++i];
    else throw new Error(`unknown argument: ${key}`);
  }
  if (!Number.isInteger(args.port) || args.port <= 0) throw new Error(`invalid port: ${args.port}`);
  return args;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const { root, port, host } = parseArgs(process.argv.slice(2));
    const { url } = await startStaticServer({ root, port, host });
    console.log(`static server listening on ${url} (root=${root})`);
  } catch (error) {
    console.error(`static server failed: ${error.message}`);
    process.exit(1);
  }
}
