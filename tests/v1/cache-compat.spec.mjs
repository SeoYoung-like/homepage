import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect } from '@playwright/test';

// 게시 구조(C-F06, FR-013·FR-015). 현재 문서는 지문 이름의 자산만 받는다. 옛 판(V1·V2)의 자산은
// 2026-12-26에 주소를 바꾸며 뺐다(새 주소로 공개한 적이 없다). 바이트·지문 비교에는 Git이 게시하는 바이트(LF)가 필요하므로, docs/를
// 그 바이트로 바꿔 GitHub Pages와 같은 하위 경로에 따로 띄운다. 공개 기준 바이트는 Git 객체에서 읽는다.

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const DOCS = resolve(ROOT, 'docs');
const BASE_PATH = '/homepage/';
const PUBLIC_BASELINE = 'e045c87589e8419e69066fbbae8817148c01094f';

const git = (...args) => execFileSync('git', args, { cwd: ROOT });
const baseline = (path) => git('cat-file', 'blob', `${PUBLIC_BASELINE}:${path}`);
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

test('(a) brand.png·.nojekyll은 공개 기준 바이트 그대로 준다', async ({ request }) => {
  for (const name of ['brand.png', '.nojekyll']) {
    const response = await request.get(`${siteURL}${name}`);
    expect(response.status(), name).toBe(200);
    expect.soft(sha256(await response.body()), `docs/${name} SHA-256`).toBe(sha256(baseline(`docs/${name}`)));
  }
});

test('(b) 현재 V3 문서는 지문 stylesheet 하나와 인라인 칩을 쓰고 구 SVG·구 자산을 요청하지 않는다', async ({ page }) => {
  const requested = [];
  page.on('response', (response) => requested.push(`${response.status()} ${response.url().replace(siteURL, '')}`));
  const stylesheetResponse = page.waitForResponse((response) => /\/site\.[0-9a-f]{12}\.css$/.test(new URL(response.url()).pathname));
  await page.goto(siteURL);
  const stylesheet = await stylesheetResponse;
  expect(stylesheet.status(), 'stylesheet 응답').toBe(200);

  const stylesheetLink = page.locator('link[rel="stylesheet"]');
  await expect(stylesheetLink).toHaveCount(1);
  const href = await stylesheetLink.getAttribute('href');
  const url = new URL(href, siteURL);
  const css = await (await page.request.get(url.href)).body();
  const file = url.pathname.slice(BASE_PATH.length);
  // 검사 서버가 내보낸 바이트가 Git이 이 파일에 붙일 blob과 같아야 지문 비교가 게시 결과를 말한다.
  expect(blobId(css), `${file} 게시 blob`).toBe(git('hash-object', `docs/${file}`).toString().trim());

  const name = `site.${sha256(css).slice(0, 12)}.css`;
  expect.soft(href, '쿼리 없는 상대 경로의 지문 이름').toBe(`./${name}`);
  expect.soft(requested.filter((line) => line.includes('.css')), '브라우저가 받은 stylesheet').toEqual([`200 ${name}`]);

  const html = (await (await page.request.get(siteURL)).body()).toString('utf8');
  for (const legacy of ['site.css', 'broadcast-controls.webp', 'site.f641f8f41f65.css', 'site.180c7ddd8cf2.css', 'assets/hero-optics.svg']) {
    expect.soft(html, `V3 문서의 ${legacy} 참조`).not.toContain(legacy);
    expect.soft(requested.filter((line) => line.includes(legacy)), `V3 화면의 ${legacy} 요청`).toEqual([]);
  }
  const chip = await page.evaluate(() => {
    const art = document.querySelector('#top .art');
    return art ? { hidden: art.getAttribute('aria-hidden'), pointer: getComputedStyle(art).pointerEvents, svgs: art.querySelectorAll('svg').length } : null;
  });
  expect.soft(chip, '인라인 칩 .art 존재').not.toBeNull();
  if (chip) {
    expect.soft(chip.hidden, '.art aria-hidden').toBe('true');
    expect.soft(chip.pointer, '.art pointer-events').toBe('none');
    expect.soft(chip.svgs, '.art SVG 수').toBe(3);
  }
  await expect(page.locator('#top')).not.toHaveCSS('background-image', /hero-optics/);
});
