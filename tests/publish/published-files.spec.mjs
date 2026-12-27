import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect } from '@playwright/test';

// 게시 계약 보호 검사(FR-014·FR-015, US6-1 일부). 011cf42에서 이미 지켜진 계약의 회귀 보호다.
// 지문·blob 비교에는 Git이 게시하는 바이트(LF)가 필요하므로 docs/를 그 바이트로 바꿔 하위 경로에 띄운다.

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const DOCS = resolve(ROOT, 'docs');
const BASE_PATH = '/homepage/';
const V1_COMMIT = '011cf42dbdd7093c919c7f35558768ca42115445';
const ORIGINAL_WEBP_PREFIX = '7315b6be';

// V1부터 그대로 쓰는 2경로와 011cf42 blob.
const V1_PATHS = {
  'docs/.nojekyll': 'e69de29bb2d1d6434b8b29ae775ad8c2e48c5391',
  'docs/brand.png': 'ea23cc557769e887648d28d6378374007895b4a4',
};
const V1_ASSET_PATHS = new Set(['brand.png']);

const git = (...args) => execFileSync('git', args, { cwd: ROOT });
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const blobId = (bytes) => createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
};
const TEXT = new Set(['.html', '.css', '.js', '.mjs', '.svg']);

// 텍스트 파일은 CRLF로 체크아웃돼 있어도 커밋 때의 개행(LF)으로 내보낸다. 이미지는 그대로 둔다.
async function published(file) {
  const bytes = await readFile(file);
  return TEXT.has(extname(file)) ? Buffer.from(bytes.toString('latin1').replaceAll('\r\n', '\n'), 'latin1') : bytes;
}

let server;
let siteURL;

test.beforeAll(async () => {
  server = createServer(async (request, response) => {
    try {
      const { pathname } = new URL(request.url, 'http://127.0.0.1');
      if (!pathname.startsWith(BASE_PATH)) throw new Error('outside base path');
      const file = resolve(DOCS, decodeURIComponent(pathname.slice(BASE_PATH.length)) || 'index.html');
      if (!file.startsWith(DOCS + sep)) throw new Error('outside docs');
      const body = await published(file);
      response.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream' });
      response.end(body);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  siteURL = `http://127.0.0.1:${server.address().port}${BASE_PATH}`;
});

test.afterAll(() => new Promise((done) => server.close(done)));

test('(a) V1 2경로는 011cf42 Git blob과 같은 바이트로 게시된다', async () => {
  for (const [path, expected] of Object.entries(V1_PATHS)) {
    const committed = git('rev-parse', `HEAD:${path}`).toString().trim();
    expect.soft(committed, `${path} 커밋 blob`).toBe(expected);
    expect.soft(git('rev-parse', `${V1_COMMIT}:${path}`).toString().trim(), `${path} 011cf42 blob`).toBe(expected);
    const bytes = await published(resolve(ROOT, path));
    expect.soft(blobId(bytes), `${path} 작업 트리 게시 바이트 blob`).toBe(expected);
  }
});

test('(b) 현재 커밋 docs 트리는 허용된 게시 경로만 담고 기획·검사·패키지 파일과 원본 WebP가 없다', () => {
  const rows = git('ls-tree', '-r', 'HEAD', 'docs').toString().trim().split('\n');
  const files = rows.map((row) => {
    const [meta, name] = row.split('\t');
    const [, , blob] = meta.split(' ');
    return { name, blob };
  });
  const allowedRelative = new Set([
    ...Object.keys(V1_PATHS).map((path) => path.replace(/^docs\//, '')),
    'index.html',
  ]);
  for (const { name, blob } of files) {
    const relative = name.replace(/^docs\//, '');
    const segments = relative.split('/');
    expect.soft(segments.some((part) => part.startsWith('0')), `${name}: 0으로 시작하는 폴더`).toBe(false);
    expect.soft(/\.md$/i.test(name), `${name}: markdown`).toBe(false);
    expect.soft(/\.spec\./i.test(name), `${name}: 검사 파일`).toBe(false);
    expect.soft(/(^|\/)package[^/]*\.json$/i.test(name), `${name}: package 파일`).toBe(false);
    expect.soft(blob.startsWith(ORIGINAL_WEBP_PREFIX), `${name}: 원본 WebP blob`).toBe(false);
    const permitted =
      allowedRelative.has(relative) ||
      /^site\.[0-9a-f]{12}\.css$/.test(relative) ||
      /^assets\/og-image\.[0-9a-f]{12}\.png$/.test(relative) ||
      /^assets\/v3\/(?:motion|sound)\.[0-9a-f]{12}\.js$/.test(relative) ||
      /^[a-z0-9-]+\.[0-9a-f]{12}\.js$/.test(relative);
    expect.soft(permitted, `${name}: 허용 목록 밖 게시 경로`).toBe(true);
  }
  for (const required of Object.keys(V1_PATHS).map((path) => path.replace(/^docs\//, ''))) {
    expect.soft(files.some(({ name }) => name === `docs/${required}`), `docs/${required} 존재`).toBe(true);
  }
  expect(files.some(({ name }) => name === 'docs/index.html'), 'docs/index.html 존재').toBe(true);
});

test('(d) 현재 HTML·CSS·메타가 참조하는 자산은 모두 200 응답과 게시 바이트를 갖고 브라우저가 실제 요청한다', async ({ page, request }) => {
  const html = await (await request.get(siteURL)).text();
  const refs = new Set(
    [...html.matchAll(/<(?:link|img|script|source|video|audio|iframe)\b[^>]*?\b(?:href|src)="([^"]*)"/g)].map((match) => match[1]),
  );
  const ogImage =
    html.match(/<meta\b[^>]*\bproperty="og:image"[^>]*\bcontent="([^"]*)"/)?.[1] ??
    html.match(/<meta\b[^>]*\bcontent="([^"]*)"[^>]*\bproperty="og:image"/)?.[1];
  expect.soft(ogImage, 'og:image 메타').toBeTruthy();
  const shareImage = /^https:\/\/seoyoung-like\.github\.io\/homepage\/(assets\/og-image\.[0-9a-f]{12}\.png)$/;
  const ogMatch = ogImage?.match(shareImage);
  expect.soft(!!ogMatch, `og:image 주소 형식 ${ogImage}`).toBe(true);

  const localRefs = new Map();
  const pending = [];
  for (const ref of refs) {
    if (ref.startsWith('#')) {
      expect.soft(false, `자산 참조에 앵커 ${ref}`).toBe(true);
      continue;
    }
    if (/^https?:\/\//i.test(ref)) {
      expect.soft(ref === 'https://seoyoung-like.github.io/homepage/', `허용 밖 절대 자산 참조 ${ref}`).toBe(true);
      continue;
    }
    pending.push(ref);
  }
  const seenCss = new Set();
  const checked = [];
  while (pending.length) {
    const ref = pending.shift();
    expect.soft(/[?#]/.test(ref), `쿼리·해시 없는 자산 경로 ${ref}`).toBe(false);
    expect.soft(
      /^(?!\/\/)[A-Za-z0-9._~\-/]+$/.test(ref) && !ref.startsWith('/') && !ref.includes('..'),
      `상대 경로 자산 ${ref}`,
    ).toBe(true);
    const path = ref.replace(/^\.\//, '');
    const url = new URL(ref, siteURL);
    const response = await request.get(url.href);
    expect.soft(response.status(), `${path} 응답`).toBe(200);
    const body = await response.body();
    const actual = sha256(body);
    if (path.endsWith('.css') && !seenCss.has(path)) {
      seenCss.add(path);
      for (const match of body.toString('utf8').matchAll(/url\(\s*["']?([^"')]+)/g)) pending.push(match[1]);
    }
    if (V1_ASSET_PATHS.has(path)) {
      const expectedBytes = await published(resolve(DOCS, path));
      expect.soft(actual, `${path} V1 게시 바이트 SHA-256`).toBe(sha256(expectedBytes));
    } else {
      const base = path.split('/').pop();
      const match = base.match(/^(.+)\.([0-9a-f]{12})\.([a-z0-9]+)$/);
      expect.soft(!!match, `${ref}: V1 경로도 지문 이름도 아님`).toBe(true);
      if (match) expect.soft(actual.slice(0, 12), `${ref} 게시 바이트 SHA-256 앞 12자리`).toBe(match[2]);
    }
    localRefs.set(path, actual);
    checked.push(path);
  }
  if (ogMatch) {
    const ogPath = ogMatch[1];
    const response = await request.get(new URL(ogPath, siteURL).href);
    expect.soft(response.status(), 'og:image HTTP 응답').toBe(200);
    const bytes = await response.body();
    expect.soft([...bytes.subarray(0, 8)], 'og:image PNG 서명').toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const digest = sha256(bytes);
    expect.soft(digest.slice(0, 12), 'og:image 파일명 지문').toBe(ogPath.match(/\.([0-9a-f]{12})\.png$/)?.[1]);
    expect.soft(digest, 'og:image 게시 바이트 SHA-256').toBe(sha256(await published(resolve(DOCS, ogPath))));
    localRefs.set(ogPath, digest);
    checked.push(ogPath);
  }
  expect.soft(checked.length, '검사한 내부 자산 수').toBeGreaterThan(0);

  // 실제 브라우저가 페이지를 열 때 내부 자산을 모두 200으로 받고 참조 목록 밖 자산을 요청하지 않는다.
  const browserResponses = [];
  page.on('response', (response) => {
    if (response.url().startsWith(siteURL)) {
      browserResponses.push({ path: response.url().slice(siteURL.length), status: response.status() });
    }
  });
  await page.goto(siteURL);
  const requested = browserResponses.map((item) => item.path);
  console.log(`(d) 검사 자산 ${[...new Set(checked)].join(', ')} / 브라우저 요청 ${requested.join(', ')}`);
  expect.soft(browserResponses.every((item) => item.status === 200), `브라우저 내부 응답 200 ${JSON.stringify(browserResponses)}`).toBe(true);
  const allowedRequests = new Set(['', ...localRefs.keys()]);
  for (const path of requested) expect.soft(allowedRequests.has(path), `참조 목록 밖 브라우저 요청 ${path}`).toBe(true);
  const requestedPaths = new Set(requested);
  const stylesheetPath = [...localRefs.keys()].find((path) => path.endsWith('.css'));
  expect.soft(requestedPaths.has(stylesheetPath), `브라우저 stylesheet 요청 ${stylesheetPath}`).toBe(true);
  // T005(k): 현재 V3 문서는 인라인 칩을 쓰고 구 배경 SVG를 요청하지 않는다.
  expect.soft(requestedPaths.has('assets/hero-optics.svg'), 'V3 문서 구 배경 SVG 미요청').toBe(false);
  await expect(page.locator('#top .art'), 'V3 인라인 칩 .art').toHaveCount(1);
});
