#!/usr/bin/env node
// T017 고장 주입 시험용 로컬 Git 게시 바이트 서버.
// GitHub Pages 로컬 모델: port 4180, Cache-Control: public, max-age=600, 강한 ETag, Pages MIME,
// 텍스트 자산 LF 정규화, 조건부 GET(If-None-Match) 304.
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, extname, join, resolve } from 'node:path';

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

export const TEXT_EXTENSIONS = new Set(['.html', '.css', '.js', '.mjs', '.svg', '.json', '.txt']);

export function mimeTypeFor(file) {
  return PAGES_MIME[extname(file).toLowerCase()] ?? 'application/octet-stream';
}

export function normalizePublishedBytes(file, bytes) {
  if (!TEXT_EXTENSIONS.has(extname(file).toLowerCase())) return bytes;
  return Buffer.from(bytes.toString('latin1').replaceAll('\r\n', '\n'), 'latin1');
}

// 시험용 임시 Git 저장소에 판본 커밋을 만든다. 저장소 밖 기존 저장소/사용자 설정은 건드리지 않는다.
export function createFixtureGitRepo({ dir, versions }) {
  const root = resolve(dir);
  mkdirSync(root, { recursive: true });
  const git = (args, options = {}) =>
    execFileSync('git', ['-C', root, ...args], { stdio: ['pipe', 'pipe', 'pipe'], ...options });
  git(['init', '-q']);
  git(['config', 'core.autocrlf', 'false']);
  git(['config', 'user.name', 'ops-v3-fixture']);
  git(['config', 'user.email', 'ops-v3-fixture@example.test']);
  const commits = {};
  for (const version of versions) {
    for (const [relativePath, content] of Object.entries(version.files ?? {})) {
      const target = join(root, ...relativePath.split('/'));
      if (content === null) {
        rmSync(target, { force: true });
        continue;
      }
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, content);
    }
    git(['add', '-A']);
    git(['commit', '-q', '--allow-empty', '-m', version.message ?? `fixture ${version.id}`]);
    commits[version.id] = git(['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  }
  return { dir: root, commits };
}

// Git ref의 게시 트리를 HTTP로 제공한다. setRef로 배포 전환을 모사할 수 있다.
export function createGitPublishedServer({
  repo,
  ref,
  port = 4180,
  host = '127.0.0.1',
  maxAgeSeconds = 600,
  overrides = {},
  cacheControlOverrides = {},
  siteRoot = 'docs',
} = {}) {
  const repoRoot = resolve(repo);
  const sitePrefix = String(siteRoot ?? '').replace(/^\/+|\/+$/g, '');
  const treeCache = new Map();
  const blobCache = new Map();
  const requests = [];
  let currentRef = ref;

  const gitBuffer = (args) =>
    execFileSync('git', ['-C', repoRoot, ...args], { maxBuffer: 64 * 1024 * 1024 });

  function treeFor(refValue) {
    if (treeCache.has(refValue)) return treeCache.get(refValue);
    const output = gitBuffer(['ls-tree', '-r', '-z', refValue]);
    const map = new Map();
    for (const entry of output.toString('utf8').split('\0')) {
      if (!entry) continue;
      const tab = entry.indexOf('\t');
      if (tab < 0) continue;
      const [mode, type, object] = entry.slice(0, tab).split(' ');
      if (type !== 'blob') continue;
      map.set(entry.slice(tab + 1), object);
    }
    treeCache.set(refValue, map);
    return map;
  }

  function blobFor(object) {
    if (!blobCache.has(object)) blobCache.set(object, gitBuffer(['cat-file', 'blob', object]));
    return blobCache.get(object);
  }

  function resolveRequestPath(pathname) {
    let decoded;
    try {
      decoded = decodeURIComponent(pathname);
    } catch {
      return null;
    }
    if (decoded.includes('\0')) return null;
    const relative = decoded.replace(/^\/+/, '');
    if (relative.split('/').includes('..')) return null;
    return relative === '' ? 'index.html' : relative;
  }

  const server = createServer((request, response) => {
    const method = request.method ?? 'GET';
    const at = Date.now();
    let pathname;
    try {
      pathname = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
    } catch {
      pathname = '/__invalid__';
    }
    const log = {
      at,
      method,
      path: pathname,
      ifNoneMatch: request.headers['if-none-match'] ?? null,
      ref: currentRef,
      status: null,
    };
    const finish = () => {
      requests.push(log);
    };
    if (method !== 'GET' && method !== 'HEAD') {
      response.writeHead(405, { Allow: 'GET, HEAD', 'Content-Type': 'text/plain; charset=utf-8' });
      response.end(method === 'HEAD' ? undefined : 'Method Not Allowed');
      log.status = 405;
      finish();
      return;
    }
    const relative = resolveRequestPath(pathname);
    if (!relative) {
      response.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      response.end(method === 'HEAD' ? undefined : 'Bad Request');
      log.status = 400;
      finish();
      return;
    }

    let bytes = null;
    let fileForMime = relative;
    if (Object.prototype.hasOwnProperty.call(overrides, pathname)) {
      const value = overrides[pathname];
      bytes = normalizePublishedBytes(pathname, Buffer.isBuffer(value) ? value : Buffer.from(String(value), 'utf8'));
      fileForMime = pathname;
    } else {
      const gitPath = sitePrefix ? `${sitePrefix}/${relative}` : relative;
      const object = treeFor(currentRef).get(gitPath);
      if (object) {
        bytes = blobFor(object);
        fileForMime = gitPath;
      }
    }
    if (!bytes) {
      response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-cache' });
      response.end(method === 'HEAD' ? undefined : 'Not Found');
      log.status = 404;
      finish();
      return;
    }

    const etag = `"${createHash('sha256').update(bytes).digest('hex')}"`;
    const contentType = mimeTypeFor(fileForMime);
    const cacheControl = cacheControlOverrides[pathname] ?? `public, max-age=${maxAgeSeconds}`;
    const ifNoneMatch = request.headers['if-none-match'];
    const matches = typeof ifNoneMatch === 'string' && ifNoneMatch
      .split(',')
      .map((part) => part.trim())
      .some((part) => part === etag || part === '*');

    Object.assign(log, { contentType, etag, cacheControl, bytes: bytes.length });
    if (matches) {
      response.writeHead(304, { ETag: etag, 'Cache-Control': cacheControl });
      response.end();
      log.status = 304;
      finish();
      return;
    }
    response.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': bytes.length,
      'Cache-Control': cacheControl,
      ETag: etag,
    });
    response.end(method === 'HEAD' ? undefined : bytes);
    log.status = 200;
    finish();
  });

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
        host,
        port: actualPort,
        url: `http://${host}:${actualPort}`,
        requests,
        setRef(nextRef) {
          currentRef = nextRef;
        },
        getRef() {
          return currentRef;
        },
        clearRequests() {
          requests.length = 0;
        },
        close() {
          return new Promise((resolveClose) => {
            server.closeAllConnections?.();
            server.close(() => resolveClose());
          });
        },
      });
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });
}

function parseArgs(argv) {
  const args = { repo: null, ref: null, port: 4180, host: '127.0.0.1' };
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (key === '--repo') args.repo = resolve(argv[++i]);
    else if (key === '--ref') args.ref = argv[++i];
    else if (key === '--port') args.port = Number(argv[++i]);
    else if (key === '--host') args.host = argv[++i];
    else throw new Error(`unknown argument: ${key}`);
  }
  if (!args.repo || !args.ref) throw new Error('--repo and --ref are required');
  return args;
}

if (process.argv[1] && import.meta.url === new URL(`file://${resolve(process.argv[1]).replaceAll('\\', '/')}`).href) {
  try {
    const args = parseArgs(process.argv.slice(2));
    const handle = await createGitPublishedServer(args);
    console.log(`fixture server listening on ${handle.url} (repo=${args.repo} ref=${args.ref})`);
  } catch (error) {
    console.error(`fixture server failed: ${error.message}`);
    process.exit(1);
  }
}
