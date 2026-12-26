import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { PAGES_MIME, mimeTypeFor, normalizePublishedBytes } from './static-server.mjs';

// T004: Git 게시 바이트(LF) 모델 서버. docs/ 작업 트리 파일을 텍스트 LF 정규화해
// GitHub Pages와 같은 하위 경로(/blueseo-homepage/)에 띄우고, 판본 모의 때 문서 응답만 바꾼다.
// MIME 표는 T002 static-server와 같은 Pages 표(.js application/javascript; charset=utf-8 포함)를 쓴다.

export { PAGES_MIME, mimeTypeFor, normalizePublishedBytes };
export const PAGES_BASE_PATH = '/blueseo-homepage/';

export async function readPublishedBytes(docsDir, relativePath) {
  const root = resolve(docsDir);
  const rel = String(relativePath ?? '').replace(/^\/+/, '') || 'index.html';
  const candidate = resolve(root, rel);
  if (candidate !== root && !candidate.startsWith(root + sep)) throw new Error(`outside docs: ${relativePath}`);
  const info = await stat(candidate);
  const file = info.isDirectory() ? resolve(candidate, 'index.html') : candidate;
  return normalizePublishedBytes(file, await readFile(file));
}

export function createPublishedServer({ docsDir, basePath = PAGES_BASE_PATH, document = null } = {}) {
  const root = resolve(docsDir);
  const toBytes = (value) => {
    if (value === null || value === undefined) return null;
    return Buffer.isBuffer(value) ? value : Buffer.from(String(value), 'utf8');
  };
  let documentBytes = toBytes(document);

  const server = createServer(async (request, response) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.writeHead(405, { Allow: 'GET, HEAD', 'Content-Type': 'text/plain; charset=utf-8' });
      response.end(request.method === 'HEAD' ? undefined : 'Method Not Allowed');
      return;
    }
    try {
      const { pathname } = new URL(request.url ?? '/', 'http://127.0.0.1');
      if (!pathname.startsWith(basePath)) {
        response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        response.end(request.method === 'HEAD' ? undefined : 'Not Found');
        return;
      }
      let relative;
      try {
        relative = decodeURIComponent(pathname.slice(basePath.length)) || 'index.html';
      } catch {
        response.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        response.end(request.method === 'HEAD' ? undefined : 'Bad Request');
        return;
      }
      if (relative.includes('\0')) {
        response.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        response.end(request.method === 'HEAD' ? undefined : 'Bad Request');
        return;
      }
      if (relative === 'index.html' && documentBytes) {
        response.writeHead(200, {
          'Content-Type': PAGES_MIME['.html'],
          'Content-Length': documentBytes.length,
          'Cache-Control': 'no-cache',
        });
        response.end(request.method === 'HEAD' ? undefined : documentBytes);
        return;
      }
      const filePath = resolve(root, relative.endsWith('/') ? `${relative}index.html` : relative);
      if (filePath !== root && !filePath.startsWith(root + sep)) {
        response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        response.end(request.method === 'HEAD' ? undefined : 'Not Found');
        return;
      }
      const info = await stat(filePath);
      const file = info.isDirectory() ? resolve(filePath, 'index.html') : filePath;
      const bytes = normalizePublishedBytes(file, await readFile(file));
      response.writeHead(200, {
        'Content-Type': mimeTypeFor(file),
        'Content-Length': bytes.length,
        'Cache-Control': 'no-cache',
      });
      response.end(request.method === 'HEAD' ? undefined : bytes);
    } catch {
      response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-cache' });
      response.end(request.method === 'HEAD' ? undefined : 'Not Found');
    }
  });

  return {
    server,
    setDocument(next) {
      documentBytes = toBytes(next);
    },
  };
}

export async function startPublishedServer({ docsDir, basePath = PAGES_BASE_PATH, document = null, host = '127.0.0.1' } = {}) {
  const { server, setDocument } = createPublishedServer({ docsDir, basePath, document });
  await new Promise((resolvePromise, reject) => {
    const onError = (error) => {
      server.off('listening', onListening);
      reject(error);
    };
    const onListening = () => {
      server.off('error', onError);
      resolvePromise();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(0, host);
  });
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  return {
    server,
    port,
    host,
    basePath,
    docsDir: resolve(docsDir),
    baseURL: `http://${host}:${port}${basePath}`,
    setDocument,
    close: () => new Promise((done) => server.close(done)),
  };
}
