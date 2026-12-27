import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFile, cp, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect } from '@playwright/test';
import {
  PAGES_BASE_PATH,
  PAGES_MIME,
  normalizePublishedBytes,
  readPublishedBytes,
  startPublishedServer,
} from '../helpers/published-server.mjs';

// T004 게시 계약 보호 검사(FR-016·FR-017·FR-018, US6-1 일부, SC-008·SC-015 일부).
// a30c8f6에서 이미 지켜진 계약의 특성화이며, 이후 V3 CSS·모션 JS 후보에서도 계속 통과해야 한다.
// Git 게시 바이트(LF) 서버는 저장소 밖 동적 포트로 띄워 4173 기본 서버와 경합하지 않는다.

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const DOCS = resolve(ROOT, 'docs');
const BASE_COMMIT = 'a30c8f63813d3b0ad2967b96989dbbfda0397db2';
const PACKAGE_LOCK_BLOB = '1b106c11d3b674b25510e277385c16fded69cbb0';
const ORIGINAL_WEBP_PREFIX = '7315b6be';

// FR-017(a): V2부터 그대로 쓰는 2경로와 a30c8f6 blob. 옛 판의 CSS·그림은 2026-12-26에 뺐다.
const V2_PATHS = Object.freeze({
  '.nojekyll': 'e69de29bb2d1d6434b8b29ae775ad8c2e48c5391',
  'brand.png': 'ea23cc557769e887648d28d6378374007895b4a4',
});
const REQUIRED_MIME = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
});
const ALLOWED_MODULE_SRC = /^\.\/assets\/v3\/motion\.[0-9a-f]{12}\.js$/;
const ALLOWED_JS_PATH = /^assets\/v3\/(?:motion|sound)\.[0-9a-f]{12}\.js$/;

const git = (...args) => execFileSync('git', args, { cwd: ROOT });
const gitText = (...args) => git(...args).toString('utf8').trim();
const gitBlob = (ref) => git('cat-file', 'blob', ref);
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const blobId = (bytes) => createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');

async function listFiles(dir, prefix = '') {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...(await listFiles(resolve(dir, entry.name), relative)));
    else if (entry.isFile()) out.push(relative);
  }
  return out.sort();
}

function docsTree(commit) {
  return gitText('ls-tree', '-r', commit, 'docs')
    .split('\n')
    .filter(Boolean)
    .map((row) => {
      const [meta, name] = row.split('\t');
      const [, , blob] = meta.split(' ');
      return { name, relative: name.replace(/^docs\//, ''), blob };
    });
}

function parseAttributes(source) {
  const attrs = {};
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  for (const match of source.matchAll(re)) {
    attrs[match[1].toLowerCase()] = match[2] ?? match[3] ?? match[4] ?? '';
  }
  return attrs;
}

function parseElements(html, tagName) {
  const re = new RegExp(`<${tagName}\\b([^>]*)>`, 'gi');
  const elements = [];
  for (const match of html.matchAll(re)) elements.push({ raw: match[0], attrs: parseAttributes(match[1]) });
  return elements;
}

function stripJsComments(source) {
  let out = '';
  let i = 0;
  let state = 'normal';
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (state === 'normal') {
      if (ch === '/' && next === '/') {
        i += 2;
        while (i < source.length && source[i] !== '\n') i += 1;
        continue;
      }
      if (ch === '/' && next === '*') {
        i += 2;
        while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) {
          if (source[i] === '\n') out += '\n';
          i += 1;
        }
        i += 2;
        continue;
      }
      if (ch === "'") state = 'single';
      else if (ch === '"') state = 'double';
      else if (ch === '`') state = 'template';
      out += ch;
      i += 1;
      continue;
    }
    out += ch;
    if (ch === '\\') {
      if (i + 1 < source.length) {
        out += source[i + 1];
        i += 2;
        continue;
      }
    }
    if ((state === 'single' && ch === "'") || (state === 'double' && ch === '"') || (state === 'template' && ch === '`')) {
      state = 'normal';
    }
    i += 1;
  }
  return out;
}

function findMatchingParen(source, openIndex) {
  let depth = 0;
  let state = 'normal';
  for (let i = openIndex; i < source.length; i += 1) {
    const ch = source[i];
    if (state === 'normal') {
      if (ch === "'") state = 'single';
      else if (ch === '"') state = 'double';
      else if (ch === '`') state = 'template';
      else if (ch === '(') depth += 1;
      else if (ch === ')') {
        depth -= 1;
        if (depth === 0) return i;
      }
    } else if (ch === '\\') {
      i += 1;
    } else if ((state === 'single' && ch === "'") || (state === 'double' && ch === '"') || (state === 'template' && ch === '`')) {
      state = 'normal';
    }
  }
  return -1;
}

function readCallArgument(source, openIndex) {
  const close = findMatchingParen(source, openIndex);
  const end = close === -1 ? source.length : close;
  let depth = 0;
  let state = 'normal';
  let argEnd = end;
  for (let i = openIndex + 1; i < end; i += 1) {
    const ch = source[i];
    if (state === 'normal') {
      if (ch === "'") state = 'single';
      else if (ch === '"') state = 'double';
      else if (ch === '`') state = 'template';
      else if (ch === '(' || ch === '[' || ch === '{') depth += 1;
      else if (ch === ')' || ch === ']' || ch === '}') depth -= 1;
      else if (ch === ',' && depth === 0) {
        argEnd = i;
        break;
      }
    } else if (ch === '\\') {
      i += 1;
    } else if ((state === 'single' && ch === "'") || (state === 'double' && ch === '"') || (state === 'template' && ch === '`')) {
      state = 'normal';
    }
  }
  return source.slice(openIndex + 1, argEnd).trim();
}

function classifyArgument(raw) {
  if (!raw) return { type: 'non-literal', raw };
  if (raw.startsWith("'") || raw.startsWith('"')) {
    const quote = raw[0];
    let i = 1;
    let closedAt = -1;
    while (i < raw.length) {
      if (raw[i] === '\\') {
        i += 2;
        continue;
      }
      if (raw[i] === quote) {
        closedAt = i;
        break;
      }
      i += 1;
    }
    if (closedAt === raw.length - 1) {
      return { type: 'literal', value: raw.slice(1, -1).replace(/\\(.)/g, '$1') };
    }
    return { type: 'non-literal', raw };
  }
  if (raw.startsWith('`')) {
    let i = 1;
    let closedAt = -1;
    let interpolation = false;
    while (i < raw.length) {
      if (raw[i] === '\\') {
        i += 2;
        continue;
      }
      if (raw[i] === '$' && raw[i + 1] === '{') interpolation = true;
      if (raw[i] === '`') {
        closedAt = i;
        break;
      }
      i += 1;
    }
    if (!interpolation && closedAt === raw.length - 1) {
      return { type: 'literal', value: raw.slice(1, -1).replace(/\\(.)/g, '$1') };
    }
    return { type: 'non-literal', raw };
  }
  return { type: 'non-literal', raw };
}

// T004(e) 검사기: 주석을 제거한 JS에서 런타임 참조를 찾고, 리터럴이 아닌 인수·외부 주소·
// 누락 파일·setTimeout 내부 지연 참조를 별도 finding으로 남긴다.
function scanRuntimeReferences(source, { availableFiles = null } = {}) {
  const code = stripJsComments(source);
  const findings = [];
  const lineOf = (index) => code.slice(0, index).split('\n').length;
  const push = (kind, detail, index) => findings.push({ kind, ...detail, index, line: lineOf(index) });

  const setTimeoutRanges = [];
  for (const match of code.matchAll(/\bsetTimeout\s*\(/g)) {
    const open = match.index + match[0].length - 1;
    const close = findMatchingParen(code, open);
    if (close !== -1) setTimeoutRanges.push([open, close]);
  }
  const inSetTimeout = (index) => setTimeoutRanges.some(([start, end]) => index > start && index < end);

  const checkArgument = (construct, index, openIndex) => {
    const raw = readCallArgument(code, openIndex);
    const classified = classifyArgument(raw);
    const detail = { construct, argument: raw };
    if (classified.type === 'literal') {
      const value = classified.value;
      if (/^(?:https?:)?\/\//i.test(value)) push('external-address', { ...detail, value }, index);
      else if (availableFiles && (value.startsWith('./') || value.startsWith('../'))) {
        const normalized = value.replace(/^\.\//, '');
        if (!availableFiles.has(normalized)) push('missing-file', { ...detail, value }, index);
      }
    } else {
      push('unresolved-argument', { ...detail, argumentType: 'non-literal' }, index);
    }
    if (inSetTimeout(index)) push('delayed-reference', detail, index);
  };

  const checkStaticSpecifier = (construct, value, index) => {
    push('runtime-reference', { construct, value }, index);
    if (/^(?:https?:)?\/\//i.test(value)) push('external-address', { construct, value }, index);
    else if (availableFiles && (value.startsWith('./') || value.startsWith('../'))) {
      const normalized = value.replace(/^\.\//, '');
      if (!availableFiles.has(normalized)) push('missing-file', { construct, value }, index);
    }
    if (inSetTimeout(index)) push('delayed-reference', { construct }, index);
  };

  for (const match of code.matchAll(/\bimport\s*\(/g)) {
    const open = match.index + match[0].length - 1;
    push('runtime-reference', { construct: 'import(' }, match.index);
    checkArgument('import(', match.index, open);
  }
  for (const match of code.matchAll(/\bimport\s+(?!\()(?:[^'"();\n]*?\bfrom\s*)?["']([^"'\n]+)["']/g)) {
    checkStaticSpecifier('static-import', match[1], match.index);
  }
  for (const match of code.matchAll(/\bexport\s+[^;'"\n]*?\bfrom\s*["']([^"'\n]+)["']/g)) {
    checkStaticSpecifier('static-export', match[1], match.index);
  }
  for (const match of code.matchAll(/\bnew\s+URL\s*\(/g)) {
    const open = match.index + match[0].length - 1;
    push('runtime-reference', { construct: 'new URL(' }, match.index);
    checkArgument('new URL(', match.index, open);
  }
  for (const [construct, pattern] of [
    ['fetch(', /\bfetch\s*\(/g],
    ['importScripts(', /\bimportScripts\s*\(/g],
    ['Worker(', /\bWorker\s*\(/g],
    ['sendBeacon(', /\bsendBeacon\s*\(/g],
  ]) {
    for (const match of code.matchAll(pattern)) {
      const open = match.index + match[0].length - 1;
      push('runtime-reference', { construct }, match.index);
      checkArgument(construct, match.index, open);
    }
  }
  return findings;
}

let publishedServer;
let siteURL;

test.beforeAll(async () => {
  publishedServer = await startPublishedServer({ docsDir: DOCS });
  siteURL = publishedServer.baseURL;
});

test.afterAll(async () => {
  if (publishedServer) await publishedServer.close();
});

test('(a) Git 객체 직접 비교: V2 2경로·package-lock.json blob이 a30c8f6과 같다', async () => {
  for (const [relative, expectedBlob] of Object.entries(V2_PATHS)) {
    const path = `docs/${relative}`;
    const baseBlob = gitText('rev-parse', `${BASE_COMMIT}:${path}`);
    expect.soft(baseBlob, `${path} a30c8f6 blob`).toBe(expectedBlob);
    expect.soft(gitText('rev-parse', `HEAD:${path}`), `${path} HEAD blob`).toBe(expectedBlob);
    const bytes = await readPublishedBytes(DOCS, relative);
    expect.soft(blobId(bytes), `${path} 작업 트리 게시 바이트 blob`).toBe(expectedBlob);
  }
  const baseLock = gitText('rev-parse', `${BASE_COMMIT}:package-lock.json`);
  expect.soft(baseLock, 'package-lock.json a30c8f6 blob').toBe(PACKAGE_LOCK_BLOB);
  expect.soft(gitText('rev-parse', 'HEAD:package-lock.json'), 'package-lock.json HEAD blob').toBe(baseLock);
  const lockBytes = await readFile(resolve(ROOT, 'package-lock.json'));
  expect.soft(
    blobId(normalizePublishedBytes('package-lock.json', lockBytes)),
    'package-lock.json 작업 트리 LF 게시 바이트 blob',
  ).toBe(baseLock);
});

test('(b) 현재 커밋 docs/ 트리 = V2 2경로·index.html·index.html이 참조하는 지문 자산 3개·공개 중인 문서가 부르는 파일, 금지 항목·원본 WebP blob 없음', async () => {
  const files = docsTree('HEAD');
  const html = gitBlob('HEAD:docs/index.html').toString('utf8');
  const assetsOf = (document) => [
    document.match(/<link\b[^>]*\brel="stylesheet"[^>]*\bhref="\.\/(site\.[0-9a-f]{12}\.css)"/)?.[1],
    document.match(/<script\b[^>]*\btype="module"[^>]*\bsrc="\.\/(assets\/v3\/motion\.[0-9a-f]{12}\.js)"/)?.[1],
    document.match(/<meta\b[^>]*\bproperty="og:image"[^>]*\bcontent="https:\/\/seoyoung-like\.github\.io\/homepage\/(assets\/og-image\.[0-9a-f]{12}\.png)"/)?.[1],
  ];
  const soundOf = (document) => document.match(/<script\b[^>]*\bsrc="\.\/(assets\/v3\/sound\.[0-9a-f]{12}\.js)"/)?.[1];
  const required = new Set([...Object.keys(V2_PATHS), 'index.html', ...assetsOf(html), soundOf(html)]);
  // 공개 중인 문서(origin/main)가 부르는 파일은 한 번 더 남긴다. 방금 그 문서를 연 브라우저가 캐시가 끝날 때까지 부른다.
  const published = new Map(docsTree('origin/main').map(({ relative, blob }) => [relative, blob]));
  const committed = new Map(files.map(({ relative, blob }) => [relative, blob]));
  const current = gitBlob('origin/main:docs/index.html').toString('utf8');
  // 배경 음악이 없던 공개본에서는 음악 파일을 찾지 않는다.
  for (const relative of [...assetsOf(current), ...[soundOf(current)].filter(Boolean)]) {
    required.add(relative);
    expect.soft(committed.get(relative), `${relative}: 공개본과 같은 blob`).toBe(published.get(relative));
  }
  // 공개한 적 없는 옛 지문 파일이나 빠진 파일이 있으면 여기서 드러난다.
  expect.soft([...required].filter((relative) => !committed.has(relative)), '빠진 게시 경로').toEqual([]);
  expect.soft(files.map(({ relative }) => relative).filter((relative) => !required.has(relative) && !published.has(relative)), '참조도 공개도 없는 경로').toEqual([]);
  const styles = files.filter(({ relative }) => relative.endsWith('.css')).length;
  expect.soft(styles, 'CSS는 지금 것과 바로 앞 것뿐').toBeLessThanOrEqual(2);
  for (const { relative, blob } of files) {
    const segments = relative.split('/');
    expect.soft(segments.some((part) => part.startsWith('0')), `${relative}: 0으로 시작하는 폴더`).toBe(false);
    expect.soft(/\.md$/i.test(relative), `${relative}: markdown`).toBe(false);
    expect.soft(/\.map$/i.test(relative), `${relative}: 소스맵`).toBe(false);
    expect.soft(/\.spec\./i.test(relative), `${relative}: 검사 파일`).toBe(false);
    expect.soft(/(^|\/)package[^/]*\.json$/i.test(relative), `${relative}: package 파일`).toBe(false);
    expect.soft(segments.includes('src'), `${relative}: src`).toBe(false);
    expect.soft(blob.startsWith(ORIGINAL_WEBP_PREFIX), `${relative}: 원본 WebP blob`).toBe(false);
  }
  console.log(`(b) HEAD docs 파일 ${files.length}개: ${files.map((file) => file.relative).join(', ')}`);
});

test('(d) HTML·CSS 내부 자산은 V2 2경로 또는 지문 이름이고 Git 게시 바이트 지문·쿼리 없음', async ({ request }) => {
  const documentResponse = await request.get(siteURL);
  expect.soft(documentResponse.status(), '현재 문서 응답').toBe(200);
  const html = (await documentResponse.body()).toString('utf8');

  const pending = [];
  for (const tagName of ['link', 'img', 'script', 'source', 'video', 'audio', 'iframe']) {
    for (const element of parseElements(html, tagName)) {
      const ref = element.attrs.href ?? element.attrs.src;
      if (ref !== undefined) pending.push({ ref, base: siteURL });
    }
  }

  const ogMeta = parseElements(html, 'meta').find((element) => (element.attrs.property ?? '').toLowerCase() === 'og:image');
  const ogImage = ogMeta?.attrs.content;
  const shareImage = /^https:\/\/seoyoung-like\.github\.io\/homepage\/(assets\/og-image\.[0-9a-f]{12}\.png)$/;
  const ogMatch = typeof ogImage === 'string' ? ogImage.match(shareImage) : null;
  expect.soft(!!ogMatch, `og:image 주소 형식 ${ogImage}`).toBe(true);

  const checked = new Map();
  const seenUrls = new Set();
  while (pending.length) {
    const { ref, base } = pending.shift();
    if (ref.startsWith('#')) {
      expect.soft(false, `자산 참조에 앵커 ${ref}`).toBe(true);
      continue;
    }
    if (/^(?:https?:)?\/\//i.test(ref)) {
      expect.soft(ref === 'https://seoyoung-like.github.io/homepage/', `허용 밖 절대 자산 참조 ${ref}`).toBe(true);
      continue;
    }
    expect.soft(/[?#]/.test(ref), `쿼리·해시 없는 자산 경로 ${ref}`).toBe(false);
    expect.soft(
      /^(?!\/\/)[A-Za-z0-9._~\-/]+$/.test(ref) && !ref.startsWith('/') && !ref.includes('..'),
      `상대 경로 자산 ${ref}`,
    ).toBe(true);
    if (/[?#]/.test(ref) || ref.startsWith('/') || ref.includes('..')) continue;

    const resolved = new URL(ref, base);
    const pathname = resolved.pathname;
    if (!pathname.startsWith(PAGES_BASE_PATH)) {
      expect.soft(false, `게시 하위 경로 밖 자산 ${ref}`).toBe(true);
      continue;
    }
    const relative = pathname.slice(PAGES_BASE_PATH.length);
    if (!relative || seenUrls.has(resolved.href)) continue;
    seenUrls.add(resolved.href);

    const response = await request.get(resolved.href);
    expect.soft(response.status(), `${relative} 응답`).toBe(200);
    const bytes = await response.body();
    const expected = await readPublishedBytes(DOCS, relative);
    expect.soft(sha256(bytes), `${relative} Git 게시 바이트 SHA-256`).toBe(sha256(expected));
    expect.soft(blobId(bytes), `${relative} Git 게시 바이트 blob`).toBe(blobId(expected));
    const expectedMime = REQUIRED_MIME[extname(relative).toLowerCase()];
    if (expectedMime) expect.soft(response.headers()['content-type'], `${relative} MIME`).toBe(expectedMime);

    if (Object.prototype.hasOwnProperty.call(V2_PATHS, relative)) {
      expect.soft(blobId(bytes), `${relative} V2 2경로 blob`).toBe(V2_PATHS[relative]);
    }
    const baseName = relative.split('/').pop();
    const fingerprint = baseName.match(/^(.+)\.([0-9a-f]{12})\.([a-z0-9]+)$/);
    if (fingerprint) {
      expect.soft(sha256(bytes).slice(0, 12), `${relative} 게시 바이트 SHA-256 앞 12자리`).toBe(fingerprint[2]);
    } else {
      expect.soft(Object.prototype.hasOwnProperty.call(V2_PATHS, relative), `${relative}: V2 2경로도 지문 이름도 아님`).toBe(true);
    }

    if (extname(relative).toLowerCase() === '.css') {
      const cssText = bytes.toString('utf8');
      for (const match of cssText.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)'"\s]+))\s*\)/g)) {
        const nested = (match[1] ?? match[2] ?? match[3] ?? '').trim();
        if (nested) pending.push({ ref: nested, base: resolved.href });
      }
      for (const match of cssText.matchAll(/@import\s+(?:url\(\s*)?(?:"([^"]*)"|'([^']*)')/g)) {
        const nested = (match[1] ?? match[2] ?? '').trim();
        if (nested) pending.push({ ref: nested, base: resolved.href });
      }
    }
    checked.set(relative, sha256(bytes).slice(0, 12));
  }
  expect.soft(checked.size, '검사한 내부 자산 수').toBeGreaterThan(0);

  if (ogMatch) {
    const ogPath = ogMatch[1];
    const response = await request.get(new URL(ogPath, siteURL).href);
    expect.soft(response.status(), 'og:image HTTP 응답').toBe(200);
    const bytes = await response.body();
    expect.soft([...bytes.subarray(0, 8)], 'og:image PNG 서명').toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const digest = sha256(bytes);
    expect.soft(digest.slice(0, 12), 'og:image 파일명 지문').toBe(ogPath.match(/\.([0-9a-f]{12})\.png$/)?.[1]);
    expect.soft(digest, 'og:image 게시 바이트 SHA-256').toBe(sha256(await readPublishedBytes(DOCS, ogPath)));
    if (Object.prototype.hasOwnProperty.call(V2_PATHS, ogPath)) {
      expect.soft(blobId(bytes), 'og:image V2 2경로 blob').toBe(V2_PATHS[ogPath]);
    }
    checked.set(ogPath, digest.slice(0, 12));
  }
  console.log(`(d) 검사 자산 ${checked.size}개: ${[...checked.keys()].join(', ')}`);
});

test('(e) 게시 JS 런타임 참조 0·module 스크립트 허용 목록·검사기 음성 사례', async ({ request }) => {
  const docsFiles = await listFiles(DOCS);
  const availableFiles = new Set(docsFiles);
  const jsFiles = docsFiles.filter((relative) => /\.m?js$/i.test(relative));
  for (const relative of jsFiles) {
    expect.soft(ALLOWED_JS_PATH.test(relative), `${relative}: 허용 JS 경로`).toBe(true);
    const bytes = await readPublishedBytes(DOCS, relative);
    const fingerprint = relative.match(/\.([0-9a-f]{12})\.js$/)?.[1];
    expect.soft(sha256(bytes).slice(0, 12), `${relative} 게시 지문`).toBe(fingerprint);
    const findings = scanRuntimeReferences(bytes.toString('utf8'), { availableFiles });
    expect.soft(findings, `${relative} 런타임 참조 0`).toEqual([]);
    const response = await request.get(new URL(relative, siteURL).href);
    expect.soft(response.status(), `${relative} 응답`).toBe(200);
    expect.soft(response.headers()['content-type'], `${relative} MIME`).toBe(PAGES_MIME['.js']);
  }

  const html = (await (await request.get(siteURL)).body()).toString('utf8');
  const moduleScripts = parseElements(html, 'script').filter((element) => (element.attrs.type ?? '').toLowerCase() === 'module');
  expect.soft(moduleScripts.length, 'HTML module 스크립트 수').toBeLessThanOrEqual(1);
  for (const script of moduleScripts) {
    const src = script.attrs.src;
    expect.soft(typeof src === 'string' && src.length > 0, 'module 스크립트 src 문자열 리터럴').toBe(true);
    if (!src) continue;
    expect.soft(ALLOWED_MODULE_SRC.test(src), `module 스크립트 지문 상대 경로 ${src}`).toBe(true);
    if (!ALLOWED_MODULE_SRC.test(src)) continue;
    const relative = src.replace(/^\.\//, '');
    const bytes = await readPublishedBytes(DOCS, relative);
    const fingerprint = relative.match(/\.([0-9a-f]{12})\.js$/)?.[1];
    expect.soft(sha256(bytes).slice(0, 12), `${relative} 게시 지문`).toBe(fingerprint);
    const response = await request.get(new URL(src, siteURL).href);
    expect.soft(response.status(), `${src} 응답`).toBe(200);
    expect.soft(response.headers()['content-type'], `${src} MIME`).toBe(PAGES_MIME['.js']);
  }
  console.log(
    `(e) JS 파일 ${jsFiles.length}개 [${jsFiles.join(', ') || '없음'}] 런타임 참조 0, module 스크립트 ${moduleScripts.length}개 (a30c8f6 JS 없음 특성화 포함)`,
  );

  const clean = scanRuntimeReferences('const value = 1;\nfunction tick() { return value; }\n');
  expect.soft(clean, '정상 JS 오탐 없음').toEqual([]);
  const negatives = [
    {
      name: '누락 파일 참조',
      source: "import('./assets/v3/missing.0123456789ab.js');\n",
      files: new Set(),
      expected: 'missing-file',
    },
    {
      name: '문자열 연결 경로',
      source: "const name = './assets/v3/motion.' + '0123456789ab.js';\nfetch(name);\n",
      files: new Set(),
      expected: 'unresolved-argument',
    },
    {
      name: '외부 주소',
      source: "fetch('https://example.com/third-party.js');\n",
      files: new Set(),
      expected: 'external-address',
    },
    {
      name: 'setTimeout 지연 참조',
      source: "setTimeout(() => { import('./assets/v3/motion.0123456789ab.js'); }, 10);\n",
      files: new Set(['assets/v3/motion.0123456789ab.js']),
      expected: 'delayed-reference',
    },
  ];
  for (const item of negatives) {
    const findings = scanRuntimeReferences(item.source, { availableFiles: item.files });
    console.log(`(e) NEGATIVE ${item.name}: rejected=${findings.length > 0} kinds=${JSON.stringify([...new Set(findings.map((finding) => finding.kind))])}`);
    expect.soft(findings.length, `${item.name} 검출 실패`).toBeGreaterThan(0);
    expect.soft(findings.some((finding) => finding.kind === item.expected), `${item.name} ${item.expected}`).toBe(true);
  }
});

test('(f) 서버 응답 MIME 표와 .js 로컬 모델', async ({ request }) => {
  for (const [extension, expected] of Object.entries(REQUIRED_MIME)) {
    expect.soft(PAGES_MIME[extension], `Pages MIME 표 ${extension}`).toBe(expected);
  }

  const docsFiles = await listFiles(DOCS);
  const checked = [];
  for (const relative of docsFiles) {
    const extension = extname(relative).toLowerCase();
    const expected = REQUIRED_MIME[extension];
    if (!expected) continue;
    const defaultResponse = await request.get(`/${relative}`);
    expect.soft(defaultResponse.status(), `${relative} 4173 응답`).toBe(200);
    expect.soft(defaultResponse.headers()['content-type'], `${relative} 4173 MIME`).toBe(expected);
    const modelResponse = await request.get(new URL(relative, siteURL).href);
    expect.soft(modelResponse.status(), `${relative} Git 모델 서버 응답`).toBe(200);
    expect.soft(modelResponse.headers()['content-type'], `${relative} Git 모델 서버 MIME`).toBe(expected);
    checked.push(relative);
  }
  expect.soft(checked.length, '현재 docs MIME 검사 파일 수').toBeGreaterThan(0);

  // 실제 .js 응답 MIME 로컬 모델: Git 객체 밖 테스트 소유 임시 디렉터리와 동적 포트 서버.
  const fixtureDir = await mkdtemp(join(tmpdir(), 'v3-publish-mime-'));
  let fixtureServer;
  try {
    await writeFile(join(fixtureDir, 'probe.html'), '<!doctype html>\n');
    await writeFile(join(fixtureDir, 'probe.css'), 'body {}\n');
    await writeFile(join(fixtureDir, 'probe.js'), 'export const value = 1;\n');
    await writeFile(join(fixtureDir, 'probe.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>\n');
    await writeFile(join(fixtureDir, 'probe.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    await writeFile(join(fixtureDir, 'probe.webp'), Buffer.from('RIFFWEBP'));
    fixtureServer = await startPublishedServer({ docsDir: fixtureDir });
    for (const [extension, expected] of Object.entries(REQUIRED_MIME)) {
      const response = await request.get(new URL(`probe${extension}`, fixtureServer.baseURL).href);
      expect.soft(response.status(), `fixture ${extension} 응답`).toBe(200);
      expect.soft(response.headers()['content-type'], `fixture ${extension} MIME`).toBe(expected);
      if (extension === '.js') {
        console.log(`(f) .js 로컬 모델 응답 content-type=${response.headers()['content-type']} (운영 확인은 배포 단계)`);
      }
    }
  } finally {
    if (fixtureServer) await fixtureServer.close();
    await rm(fixtureDir, { recursive: true, force: true });
  }
  console.log(`(f) MIME 확인 현재 docs [${checked.join(', ')}] + .js fixture`);
});

test('(g) 빌드는 공개 중인 문서가 부르는 CSS·JS를 남기고 나머지 옛 파일을 지운다', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'v3-published-'));
  const tempGit = (...args) => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', '-c', 'core.autocrlf=false', ...args], { cwd: temp });
  const hashes = async () => {
    const files = await listFiles(join(temp, 'docs'));
    return new Map(await Promise.all(files.map(async (relative) => [relative, sha256(await readFile(join(temp, 'docs', relative)))])));
  };
  const changeAndBuild = async (mark) => {
    await appendFile(join(temp, 'src/site.css'), `/* ${mark} */\n`);
    await appendFile(join(temp, 'src/motion.js'), `\nconst ${mark} = 1;\n`);
    execFileSync(process.execPath, ['scripts/build.mjs'], { cwd: temp });
    return hashes();
  };
  try {
    for (const path of ['docs', 'src', 'scripts', 'package.json']) await cp(resolve(ROOT, path), join(temp, path), { recursive: true });
    const stale = 'site.aaaaaaaaaaaa.css';
    await writeFile(join(temp, 'docs', stale), 'older release\n');
    execFileSync(process.execPath, ['-e', `const fs=require('node:fs');for(const n of fs.readdirSync('docs'))if(/^site\\.[0-9a-f]{12}\\.css$/.test(n)&&n!=='${stale}'&&!fs.readFileSync('docs/index.html','utf8').includes(n))fs.unlinkSync('docs/'+n)`], { cwd: temp });
    tempGit('init', '-q');
    tempGit('add', '-A');
    tempGit('commit', '-qm', 'published');
    tempGit('update-ref', 'refs/remotes/origin/main', 'HEAD');
    const published = await hashes();
    const draft = await changeAndBuild('draft');
    const final = await changeAndBuild('final');

    for (const [relative, hash] of published) {
      if (relative === stale) expect.soft(final.has(relative), '공개했지만 이제 아무도 부르지 않는 파일').toBe(false);
      else if (relative !== 'index.html') expect.soft(final.get(relative), `공개 중인 파일 ${relative}`).toBe(hash);
    }
    const added = [...final.keys()].filter((relative) => !published.has(relative));
    expect.soft(added.map((relative) => relative.replace(/[0-9a-f]{12}/, '<지문>')), '새로 생긴 파일').toEqual(['assets/v3/motion.<지문>.js', 'site.<지문>.css']);
    expect.soft([...draft.keys()].filter((relative) => added.includes(relative)), '공개한 적 없는 중간 산출물').toEqual([]);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
