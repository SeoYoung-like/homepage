import { createHash } from 'node:crypto';
import { test, expect } from '@playwright/test';
import { createTestContext } from '../v3/helpers/context-mode.mjs';

// V2 메타데이터·공유 미리보기 검사(FR-010·FR-012·FR-003, US3, SC-006).
// 기대 문구는 디자인 인계 v2.1(design.md) 메타데이터 표에서 가져온 고정 상수다. 대체 텍스트는 V3 공유 이미지에 맞췄다(D-22 r4).

const BASE = 'https://seoyoung-like.github.io/blueseo-homepage/';
const TITLE = 'BlueSEO · AI-Native Developer';
const DESCRIPTION =
  '웹 크롤링·Python·AI/AX에 특화된 AI-Native Developer BlueSEO입니다. 풀스택·모바일·GUI 앱 개발부터 배포·운영까지 수행합니다.';
const OG_ALT = '밝은 모눈 배경에 BlueSEO, AI-Native Developer 문구와 세 층으로 나뉜 파란 AI 칩 그림이 있습니다.';
const SHARE_IMAGE = /^https:\/\/seoyoung-like\.github\.io\/blueseo-homepage\/assets\/og-image\.([0-9a-f]{12})\.png$/;

const FORBIDDEN = [/blog/i, /tools/i, /준비\s*중/, /coming\s*soon/i, /\bTBD\b/];

test('(a) head에 FR-010 메타데이터가 하나씩 있고 값이 인계본 문구와 같다', async ({ page }) => {
  await page.goto('/');
  const head = await page.evaluate(() => {
    const metas = (selector) => [...document.querySelectorAll(selector)].map((m) => m.getAttribute('content'));
    return {
      title: document.title,
      description: metas('meta[name="description"]'),
      canonical: [...document.querySelectorAll('link[rel="canonical"]')].map((l) => l.getAttribute('href')),
      og: {
        type: metas('meta[property="og:type"]'),
        siteName: metas('meta[property="og:site_name"]'),
        title: metas('meta[property="og:title"]'),
        description: metas('meta[property="og:description"]'),
        url: metas('meta[property="og:url"]'),
        locale: metas('meta[property="og:locale"]'),
        image: metas('meta[property="og:image"]'),
        imageType: metas('meta[property="og:image:type"]'),
        imageWidth: metas('meta[property="og:image:width"]'),
        imageHeight: metas('meta[property="og:image:height"]'),
        imageAlt: metas('meta[property="og:image:alt"]'),
      },
      twitterCard: metas('meta[name="twitter:card"]'),
      allMetaValues: metas('meta[content]'),
      allHeadAddresses: [
        ...[...document.querySelectorAll('link[href]')].map((l) => l.getAttribute('href')),
        ...[...document.querySelectorAll('meta[content]')].map((m) => m.getAttribute('content')),
      ],
    };
  });

  expect.soft(head.title, 'title').toBe(TITLE);
  expect.soft(head.description, 'meta description 개수').toHaveLength(1);
  expect.soft(head.description[0], 'meta description').toBe(DESCRIPTION);
  expect.soft(head.canonical, 'canonical 하나').toHaveLength(1);
  expect.soft(head.canonical[0], 'canonical').toBe(BASE);
  const expectedOg = {
    type: 'website',
    siteName: 'BlueSEO',
    title: TITLE,
    description: DESCRIPTION,
    url: BASE,
    locale: 'ko_KR',
    imageType: 'image/png',
    imageWidth: '1200',
    imageHeight: '630',
    imageAlt: OG_ALT,
  };
  for (const [key, value] of Object.entries(expectedOg)) {
    expect.soft(head.og[key], `og:${key} 개수`).toHaveLength(1);
    expect.soft(head.og[key][0], `og:${key}`).toBe(value);
  }
  expect.soft(head.og.image, 'og:image 개수').toHaveLength(1);
  expect.soft(head.og.image[0], 'og:image 형식').toMatch(SHARE_IMAGE);
  expect.soft(head.twitterCard, 'twitter:card').toEqual(['summary_large_image']);

  // 메타 값에도 T004(f) 금지 항목·주소 허용 규칙을 적용한다.
  for (const pattern of FORBIDDEN) {
    expect.soft(pattern.test(head.allMetaValues.join('\n')), `메타 값 금지 표현 ${pattern}`).toBe(false);
    expect.soft(pattern.test(head.title), `title 금지 표현 ${pattern}`).toBe(false);
  }
  for (const value of head.allHeadAddresses) {
    if (/^https?:\/\//i.test(value)) {
      expect.soft(
        value === BASE || value === 'https://seoyoung-like.github.io/blueseo-resume/' || value === 'https://github.com/SeoYoung-like' || SHARE_IMAGE.test(value),
        `허용 밖 주소 ${value}`,
      ).toBe(true);
    }
  }
});

test('(b) 공유 이미지는 200·PNG·1200×630·300 KB 이하·지문 일치이며 텍스트 메타데이터가 없다', async ({ page, request, baseURL }) => {
  await page.goto('/');
  const ogImage = await page.evaluate(() => document.querySelector('meta[property="og:image"]')?.getAttribute('content') ?? null);
  const match = (ogImage ?? '').match(SHARE_IMAGE);
  expect(match, `og:image ${ogImage}`).not.toBeNull();

  // 기준 주소를 로컬 서버 주소로 바꿔 요청한다.
  const local = new URL(ogImage.replace(BASE, `${baseURL}/`));
  const response = await request.get(local.href);
  expect.soft(response.status(), '공유 이미지 응답').toBe(200);
  expect.soft(response.headers()['content-type'], '공유 이미지 MIME').toContain('image/png');
  const bytes = await response.body();

  expect.soft(bytes.length, '공유 이미지 크기').toBeLessThanOrEqual(300_000);
  expect.soft(bytes.subarray(0, 8).toString('hex'), 'PNG 시그니처').toBe('89504e470d0a1a0a');
  expect.soft(bytes.readUInt32BE(16), 'PNG 너비').toBe(1200);
  expect.soft(bytes.readUInt32BE(20), 'PNG 높이').toBe(630);
  expect.soft(createHash('sha256').update(bytes).digest('hex').slice(0, 12), '파일 지문').toBe(match[1]);

  // 청크 구조: 이미지 구조 청크만 허용(EXIF·XMP·tEXt·zTXt·iTXt 등 메타데이터 없음).
  const chunks = [];
  for (let at = 8; at + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(at);
    const type = bytes.toString('latin1', at + 4, at + 8);
    chunks.push(type);
    at += 12 + length;
  }
  console.log(`(b) PNG ${bytes.length} bytes chunks=${[...new Set(chunks)].join(',')} sha256=${createHash('sha256').update(bytes).digest('hex')}`);
  const metadataChunks = chunks.filter((type) => !['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS'].includes(type));
  expect.soft(metadataChunks, '텍스트·EXIF 메타데이터 청크').toEqual([]);
  expect.soft(chunks[0], '첫 청크').toBe('IHDR');
  expect.soft(chunks.at(-1), '마지막 청크').toBe('IEND');

  // 브라우저가 실제로 디코딩한다.
  const decoded = await page.evaluate(async (src) => {
    const image = new Image();
    image.src = src;
    await image.decode();
    return [image.naturalWidth, image.naturalHeight];
  }, local.href);
  expect.soft(decoded, '디코딩 치수').toEqual([1200, 630]);
});

test('(c) 첫 탐색은 공유 이미지·절대 주소를 요청하지 않고, 이관된 V1 자산 검사도 통과한다', async ({ browser, baseURL }, testInfo) => {
  const context = await createTestContext(browser, testInfo, { mode: 'motion', baseURL });
  const page = await context.newPage();
  const requests = [];
  const failed = [];
  page.on('request', (r) => requests.push(r.url()));
  page.on('response', (r) => r.status() >= 400 && failed.push(`${r.status()} ${r.url()}`));
  await page.goto('/');
  await page.waitForLoadState('networkidle');

  const shareRequests = requests.filter((url) => url.includes('og-image'));
  const absoluteRequests = requests.filter((url) => new URL(url).hostname !== '127.0.0.1');
  const html = await (await context.request.get('/')).text();
  const assetHtml = html.replace(/<link\b[^>]*\brel="canonical"[^>]*>/gi, '');
  const htmlRefs = [...assetHtml.matchAll(/<(?:link|img|script|source|video|audio|iframe)\b[^>]*?\b(?:href|src)="([^"]*)"/g)].map((m) => m[1]);
  const href = await page.locator('link[rel="stylesheet"]').getAttribute('href');
  const css = await (await context.request.get(new URL(href, `${baseURL}/`).href)).text();
  const cssRefs = [...css.matchAll(/url\(\s*["']?([^"')]+)/g)].map((m) => m[1]);
  const assetRefs = [...htmlRefs, ...cssRefs];
  console.log(`(c) 요청 ${requests.length} 공유이미지 ${shareRequests.length} 절대주소 ${absoluteRequests.length} 자산 ${assetRefs.join(',')}`);

  expect.soft(shareRequests, '첫 탐색 공유 이미지 요청').toEqual([]);
  expect.soft(absoluteRequests, '첫 탐색 절대 주소 요청').toEqual([]);
  expect.soft(failed, '첫 탐색 4xx').toEqual([]);
  expect.soft(assetRefs, 'canonical 제외 자산 목록').toEqual(expect.arrayContaining(['./brand.png', href]));
  expect.soft(assetRefs, 'V3 문서의 구 배경 미참조').not.toContain('./assets/hero-optics.svg');
  await context.close();
});

test('(d) 특성화: lang="ko"·theme-color·favicon ./brand.png', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('lang', 'ko');
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#f2f6ff');
  await expect(page.locator('link[rel="icon"]')).toHaveAttribute('href', './brand.png');
});
