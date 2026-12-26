import { createHash } from 'node:crypto';
import { test, expect } from '@playwright/test';
import { waitRunning } from '../v3/helpers/wait-state.mjs';

// V2 브랜드·문구·글자 체계·반응형 검사(FR-001~008·011·012·014(b)(c), US1·US2·US5).
// 기대 문구는 V2 수용 원고 44조각 + C4-A r6 출처표 C-18 단계 번호(01~05, T026 확인 대상)다.

const RESUME = 'https://seoyoung-like.github.io/blueseo-resume/';
const GITHUB = 'https://github.com/SeoYoung-like';
const HERO = 'main#main > section#top';

const COPY = {
  hero: {
    brand: 'BlueSEO',
    role: 'AI-Native Developer',
    intro: [
      '웹 크롤링·Python·AI/AX에 특화된 개발자입니다.',
      '프로토타입을 풀스택·모바일·GUI 앱으로 제품화하며 배포와 운영까지 맡습니다.',
    ],
    links: [
      { href: RESUME, label: 'Resume', accessible: 'Resume (외부 사이트)' },
      { href: GITHUB, label: 'GitHub', accessible: 'GitHub (외부 사이트)' },
    ],
    nav: '공개 링크',
  },
  about: {
    h2: 'About',
    lead: '웹 크롤링·Python·AI/AX 전문성을 바탕으로 제품 개발부터 배포와 운영까지 수행합니다.',
    experience: 'Python, PyQt, Selenium을 활용해 쇼핑몰 라이브 방송 자동화와 실시간 챗봇을 개발했습니다.',
    h3: 'AI를 활용하는 개발 흐름',
    flow: '단계별 AI 에이전트가 작업을 분담하고, 사람이 주요 결정을 내리며 결과를 검증합니다.',
    steps: [
      ['01', '기획', '요구사항·명세'],
      ['02', '디자인', '화면·흐름 설계'],
      ['03', '구현', '테스트 중심 개발'],
      ['04', '리뷰·QA', '품질 검증'],
      ['05', '배포·운영', '확인 후 배포'],
    ],
  },
  areas: {
    h2: 'Development Areas',
    core: [
      ['Web Crawling', '웹 데이터 수집과 크롤링 자동화'],
      ['Python', '자동화 프로그램과 개발 도구 구현'],
      ['AI/AX', 'AI를 활용한 개발과 업무 흐름 개선'],
    ],
    productH3: '제품 구현 역량',
    product: [
      ['풀스택 개발', '웹 서비스의 제품화'],
      ['모바일·GUI 앱 개발', '사용 환경에 맞는 앱 구현'],
      ['배포·운영', '배포 전 검증과 운영 점검'],
    ],
  },
  closing: 'Thank you.',
  footer: {
    brand: 'BlueSEO',
    nav: '페이지 탐색',
    links: [
      ['#top', '맨 위'],
      ['#about', 'About'],
      ['#areas', 'Development Areas'],
    ],
  },
  skip: '본문으로 건너뛰기',
  coreListName: '핵심 개발 분야',
};

// 디자인 v2.1 역할별 계산 토큰 표: [fontSize, fontWeight, lineHeight, letterSpacing] (px, px, px)
const TYPOGRAPHY = {
  '1280x720': {
    '.hero h1': [102.4, 700, 102.4, -5.632],
    '.hero-role': [39.04, 500, 47.6288, -1.3664],
    '.hero-intro p:first-child': [18, 650, 30.6, -0.16],
    '.hero-intro p:last-child': [18, 400, 30.6, -0.16],
    '.panel h2': [40.96, 650, 47.104, -1.8432],
    '.about-intro .lead': [20, 600, 32, -0.5],
    '.about-intro > p:last-child': [16, 400, 27.2, -0.16],
    '.workflow > p': [16, 400, 27.2, -0.16],
    '.workflow h3': [18, 650, 25.2, -0.36],
    '.workflow-list li > span:first-child': [16, 600, 26.4, -0.16],
    '.workflow-list li > span:last-child': [16, 400, 26.4, -0.16],
    '.core-areas h3': [25.6, 650, 30.72, -0.64],
    '.core-areas p': [16, 400, 27.2, -0.16],
    '.product-areas h3': [18, 650, 25.2, -0.36],
    '.product-areas strong': [16, 650, 24, -0.16],
    '.product-areas li span': [16, 400, 27.2, -0.16],
    '.button-primary': [16, 650, 22.4, 'normal'],
    '.button-secondary': [16, 650, 22.4, 'normal'],
    '.external-mark': [18, 650, 18, 'normal'],
    '.footer-brand': [22, 700, 26.4, -0.77],
    '.footer a': [16, 500, 22.4, 'normal'],
  },
  '1440x900': {
    '.hero h1': [115.2, 700, 115.2, -6.336],
    '.hero-role': [40, 500, 48.8, -1.4],
    '.hero-intro p:first-child': [18, 650, 30.6, -0.16],
    '.hero-intro p:last-child': [18, 400, 30.6, -0.16],
    '.panel h2': [44, 650, 50.6, -1.98],
    '.about-intro .lead': [20, 600, 32, -0.5],
    '.about-intro > p:last-child': [16, 400, 27.2, -0.16],
    '.workflow > p': [16, 400, 27.2, -0.16],
    '.workflow h3': [18, 650, 25.2, -0.36],
    '.workflow-list li > span:first-child': [16, 600, 26.4, -0.16],
    '.workflow-list li > span:last-child': [16, 400, 26.4, -0.16],
    '.core-areas h3': [28, 650, 33.6, -0.7],
    '.core-areas p': [16, 400, 27.2, -0.16],
    '.product-areas h3': [18, 650, 25.2, -0.36],
    '.product-areas strong': [16, 650, 24, -0.16],
    '.product-areas li span': [16, 400, 27.2, -0.16],
    '.button-primary': [16, 650, 22.4, 'normal'],
    '.button-secondary': [16, 650, 22.4, 'normal'],
    '.external-mark': [18, 650, 18, 'normal'],
    '.footer-brand': [22, 700, 26.4, -0.77],
    '.footer a': [16, 500, 22.4, 'normal'],
  },
  '360x740': {
    '.hero h1': [56, 700, 56, -3.08],
    '.hero-role': [24, 500, 29.28, -0.84],
    '.hero-intro p:first-child': [16, 650, 27.2, -0.16],
    '.hero-intro p:last-child': [16, 400, 27.2, -0.16],
    '.panel h2': [30, 650, 34.5, -1.35],
    '.about-intro .lead': [18, 600, 28.8, -0.45],
    '.about-intro > p:last-child': [16, 400, 27.2, -0.16],
    '.workflow > p': [16, 400, 27.2, -0.16],
    '.workflow h3': [18, 650, 25.2, -0.36],
    '.workflow-list li > span:first-child': [16, 600, 26.4, -0.16],
    '.workflow-list li > span:last-child': [16, 400, 26.4, -0.16],
    '.core-areas h3': [22, 650, 26.4, -0.55],
    '.core-areas p': [16, 400, 27.2, -0.16],
    '.product-areas h3': [18, 650, 25.2, -0.36],
    '.product-areas strong': [16, 650, 24, -0.16],
    '.product-areas li span': [16, 400, 27.2, -0.16],
    '.button-primary': [16, 650, 22.4, 'normal'],
    '.button-secondary': [16, 650, 22.4, 'normal'],
    '.external-mark': [18, 650, 18, 'normal'],
    '.footer-brand': [22, 700, 26.4, -0.77],
    '.footer a': [16, 500, 22.4, 'normal'],
  },
  '390x844': {
    '.hero h1': [56, 700, 56, -3.08],
    '.hero-role': [24, 500, 29.28, -0.84],
    '.hero-intro p:first-child': [16, 650, 27.2, -0.16],
    '.hero-intro p:last-child': [16, 400, 27.2, -0.16],
    '.panel h2': [30, 650, 34.5, -1.35],
    '.about-intro .lead': [18, 600, 28.8, -0.45],
    '.about-intro > p:last-child': [16, 400, 27.2, -0.16],
    '.workflow > p': [16, 400, 27.2, -0.16],
    '.workflow h3': [18, 650, 25.2, -0.36],
    '.workflow-list li > span:first-child': [16, 600, 26.4, -0.16],
    '.workflow-list li > span:last-child': [16, 400, 26.4, -0.16],
    '.core-areas h3': [22, 650, 26.4, -0.55],
    '.core-areas p': [16, 400, 27.2, -0.16],
    '.product-areas h3': [18, 650, 25.2, -0.36],
    '.product-areas strong': [16, 650, 24, -0.16],
    '.product-areas li span': [16, 400, 27.2, -0.16],
    '.button-primary': [16, 650, 22.4, 'normal'],
    '.button-secondary': [16, 650, 22.4, 'normal'],
    '.external-mark': [18, 650, 18, 'normal'],
    '.footer-brand': [22, 700, 26.4, -0.77],
    '.footer a': [16, 500, 22.4, 'normal'],
  },
};

// 디자인 v2.1 레이아웃 실측 표.
const LAYOUT = {
  '1280x720': { heroHeight: 720, shellWidth: 1120, panelPadding: 51.2, contentGap: 32, contentTop: 24, contentBottom: 64, aboutColumns: [479.016, 479.016], aboutGap: 57.6, workflowTop: 0, workflowLeft: 38.4, h2Margin: 32, heroLinkGap: 16, footerGap: 16 },
  '1440x900': { heroHeight: 900, shellWidth: 1200, panelPadding: 56, contentGap: 32, contentTop: 24, contentBottom: 64, aboutColumns: [511, 511], aboutGap: 64, workflowTop: 0, workflowLeft: 40, h2Margin: 32, heroLinkGap: 16, footerGap: 16 },
  '360x740': { heroHeight: 740, shellWidth: 312, panelPadding: 24, contentGap: 24, contentTop: 16, contentBottom: 48, aboutColumns: [262], aboutGap: 24, workflowTop: 24, workflowLeft: 0, h2Margin: 24, heroLinkGap: 12, footerGap: 8 },
  '390x844': { heroHeight: 844, shellWidth: 341.25, panelPadding: 24, contentGap: 24, contentTop: 16, contentBottom: 48, aboutColumns: [291.25], aboutGap: 24, workflowTop: 24, workflowLeft: 0, h2Margin: 24, heroLinkGap: 12, footerGap: 8 },
};

const COLORS = {
  background: 'rgb(7, 19, 34)',
  text: 'rgb(240, 246, 252)',
  muted: 'rgb(185, 204, 224)',
  accent: 'rgb(181, 227, 244)',
  buttonInk: 'rgb(16, 38, 59)',
  panelSolid: 'rgb(16, 34, 54)',
  line: 'rgb(51, 78, 104)',
  controlBorder: 'rgb(128, 155, 181)',
  panel: 'rgba(16, 34, 54, 0.88)',
};

const viewportKey = (page) => {
  const { width, height } = page.viewportSize();
  return `${width}x${height}`;
};

const px = (value) => parseFloat(value);
const near = (actual, expected, label, tolerance = 1) => {
  if (expected === 'normal') {
    expect.soft(actual === 'normal' || Math.abs(px(actual)) <= tolerance, `${label} letter-spacing ${actual}`).toBe(true);
    return;
  }
  expect.soft(Math.abs(px(actual) - expected), `${label} ${actual} ≈ ${expected}`).toBeLessThanOrEqual(tolerance);
};

test('(a) 영역별 문구가 디자인 인계본 원고와 같고 모든 본문 문장 ID가 페이지에 있다', async ({ page }) => {
  await page.goto('/');
  const hero = page.locator(HERO);
  await expect(hero.getByRole('heading', { level: 1 })).toHaveText(COPY.hero.brand);
  await expect(hero.locator('.hero-role')).toHaveText(COPY.hero.role);
  expect(await hero.locator('.hero-intro p').allInnerTexts(), 'Hero 소개 두 문장').toEqual(COPY.hero.intro);

  const links = hero.getByRole('navigation', { name: COPY.hero.nav }).getByRole('link');
  await expect(hero.getByRole('navigation', { name: COPY.hero.nav })).toHaveCount(1);
  await expect(links).toHaveCount(2);
  for (const [i, item] of COPY.hero.links.entries()) {
    const link = links.nth(i);
    await expect(link).toHaveAttribute('href', item.href);
    await expect(link.locator('span[lang="en"]')).toHaveText(item.label);
    await expect(link.locator('.sr-only')).toHaveText(' (외부 사이트)');
    await expect(link.locator('.external-mark')).toHaveAttribute('aria-hidden', 'true');
    await expect(link.locator('.external-mark')).toHaveText('↗');
  }

  await expect(page.locator('#about h2')).toHaveText(COPY.about.h2);
  await expect(page.locator('#about .about-intro .lead')).toHaveText(COPY.about.lead);
  await expect(page.locator('#about .about-intro > p:last-child')).toHaveText(COPY.about.experience);
  await expect(page.locator('#about .workflow h3')).toHaveText(COPY.about.h3);
  await expect(page.locator('#about .workflow > p')).toHaveText(COPY.about.flow);
  expect(
    await page.locator('#about .workflow-list li').evaluateAll((items) =>
      items.map((li) => [...li.children].map((span) => span.textContent.trim())),
    ),
    'AI 활용 흐름 5단계',
  ).toEqual(COPY.about.steps);

  await expect(page.locator('#areas h2')).toHaveText(COPY.areas.h2);
  expect(
    await page.locator('#areas .core-areas li').evaluateAll((items) =>
      items.map((li) => [li.querySelector('h3').textContent.trim(), li.querySelector('p').textContent.trim()]),
    ),
    '핵심 분야 3개',
  ).toEqual(COPY.areas.core);
  await expect(page.locator('#areas .core-areas')).toHaveAttribute('aria-label', COPY.coreListName);
  await expect(page.locator('#areas .product-areas h3')).toHaveText(COPY.areas.productH3);
  expect(
    await page.locator('#areas .product-areas li').evaluateAll((items) =>
      items.map((li) => [li.querySelector('strong').textContent.trim(), li.querySelector('span').textContent.trim()]),
    ),
    '제품 구현 역량 3개',
  ).toEqual(COPY.areas.product);

  await expect(page.locator('main > .closing')).toHaveText(COPY.closing);
  await expect(page.locator('footer .footer-brand')).toHaveText(COPY.footer.brand);
  await expect(page.locator('footer nav')).toHaveAttribute('aria-label', COPY.footer.nav);
  expect(
    await page.locator('footer nav a').evaluateAll((links) => links.map((a) => [a.getAttribute('href'), a.textContent.trim()])),
    'Footer 탐색 링크',
  ).toEqual(COPY.footer.links);
  await expect(page.locator('a.skip-link')).toHaveText(COPY.skip);
  await expect(page.locator('a.skip-link')).toHaveAttribute('href', '#main');
});

test('(b) stylesheet는 지문 이름 하나이고 Git 게시 바이트 지문과 같으며 구 참조가 없다', async ({ page, request, baseURL }) => {
  const received = [];
  page.on('response', (response) => {
    const url = new URL(response.url());
    if (url.pathname.endsWith('.css')) received.push(`${response.status()} ${url.pathname}${url.search}`);
  });
  await page.goto('/');
  const stylesheet = page.locator('link[rel="stylesheet"]');
  await expect(stylesheet).toHaveCount(1);
  const href = await stylesheet.getAttribute('href');
  const match = (href ?? '').match(/^\.\/site\.([0-9a-f]{12})\.css$/);
  expect(match, `stylesheet href ${href}`).not.toBeNull();
  expect.soft(href, 'V1 CSS 이름과 다름').not.toBe('./site.f641f8f41f65.css');

  const html = await (await request.get('/')).text();
  for (const legacy of ['site.css', 'broadcast-controls.webp', 'site.f641f8f41f65.css']) {
    expect.soft(html, `V2 HTML의 ${legacy} 참조`).not.toContain(legacy);
  }
  const css = await (await request.get(new URL(href, `${baseURL}/`).href)).text();
  const published = css.replaceAll('\r\n', '\n');
  const digest = createHash('sha256').update(published).digest('hex').slice(0, 12);
  expect.soft(digest, 'Git 게시 바이트 지문').toBe(match?.[1]);
  expect.soft(received, '브라우저가 받은 stylesheet').toEqual([`200 /site.${match?.[1]}.css`]);
});

test('(c) 토큰: 네 기준 화면의 글자·색·모양·여백이 인계본 r6 토큰 표와 같다', async ({ page }) => {
  // T005(k) 이관: V2 토큰 표를 C4-A r6 토큰(token-delta-r6.md, r6-token-measurements.json)으로 옮긴다.
  // T005(c)가 전체 인계 토큰·레이아웃 상자를 검사하고, 이 회귀 검사는 같은 값을 네 화면에서 다시 확인한다.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const fonts = [];
  page.on('request', (r) => /\.(?:woff2?|ttf|otf|eot)(?:$|\?)/i.test(r.url()) && fonts.push(r.url()));
  await page.goto('/');
  const key = viewportKey(page);
  const typography = {
    '1280x720': {
      '.hero h1': [103.04, 600, 103.04, -5.56416],
      '.hero-role': [33.28, 600, 40.6016, -1.3312],
      '.hero-intro p:first-child': [18, 730, 32.04, -0.45],
      '.hero-intro p:last-child': [18, 520, 32.04, -0.45],
      '.panel h2': [52.48, 750, 55.104, -3.04384],
      '.workflow > p': [18, 510, 32.04, -0.45],
      '.about-intro .lead': [27.136, 710, 41.2467, -1.13971],
      '.step': [17, 700, 17, 'normal'],
    },
    '1440x900': {
      '.hero h1': [115.92, 600, 115.92, -6.25968],
      '.hero-role': [37.44, 600, 45.6768, -1.4976],
      '.hero-intro p:first-child': [18, 730, 32.04, -0.45],
      '.hero-intro p:last-child': [18, 520, 32.04, -0.45],
      '.panel h2': [59.04, 750, 61.992, -3.42432],
      '.workflow > p': [18, 510, 32.04, -0.45],
      '.about-intro .lead': [30.528, 710, 46.4026, -1.28218],
      '.step': [17, 700, 17, 'normal'],
    },
    '360x740': {
      '.hero h1': [56.88, 600, 56.88, -3.07152],
      '.hero-role': [24, 600, 29.28, -0.96],
      '.hero-intro p:first-child': [16, 730, 26.56, -0.4],
      '.hero-intro p:last-child': [16, 520, 26.56, -0.4],
      '.panel h2': [28.48, 750, 29.904, -1.65184],
      '.workflow > p': [17, 510, 30.26, -0.425],
      '.about-intro .lead': [21.6, 710, 33.48, -0.9072],
      '.step': [17, 700, 17, 'normal'],
    },
    '390x844': {
      '.hero h1': [61.62, 600, 61.62, -3.32748],
      '.hero-role': [24, 600, 29.28, -0.96],
      '.hero-intro p:first-child': [16, 730, 26.56, -0.4],
      '.hero-intro p:last-child': [16, 520, 26.56, -0.4],
      '.panel h2': [30.81, 750, 32.3505, -1.78698],
      '.workflow > p': [17, 510, 30.26, -0.425],
      '.about-intro .lead': [21.6, 710, 33.48, -0.9072],
      '.step': [17, 700, 17, 'normal'],
    },
  }[key];
  expect(typography, `viewport ${key}`).toBeTruthy();
  for (const [selector, [size, weight, lineHeight, letterSpacing]] of Object.entries(typography)) {
    const matches = page.locator(selector);
    const count = await matches.count();
    expect.soft(count, `${key} ${selector} 요소 수`).toBeGreaterThan(0);
    for (let index = 0; index < count; index += 1) {
      const style = await matches.nth(index).evaluate((el) => {
        const s = getComputedStyle(el);
        return { fontSize: s.fontSize, fontWeight: s.fontWeight, lineHeight: s.lineHeight, letterSpacing: s.letterSpacing };
      });
      const label = `${key} ${selector}[${index}]`;
      near(style.fontSize, size, `${label} font-size`, 0.6);
      expect.soft(Number(style.fontWeight), `${label} font-weight ${style.fontWeight}`).toBe(weight);
      near(style.lineHeight, lineHeight, `${label} line-height`, 0.6);
      near(style.letterSpacing, letterSpacing, `${label} letter-spacing`, 0.6);
    }
  }

  const computed = await page.evaluate(() => {
    const prop = (selector, name) => {
      const el = document.querySelector(selector);
      return el ? getComputedStyle(el)[name] : null;
    };
    const all = (selector, name) => [...document.querySelectorAll(selector)].map((el) => getComputedStyle(el)[name]);
    const num = (selector, name) => {
      const value = prop(selector, name);
      return value === null ? null : parseFloat(value);
    };
    const box = (selector) => {
      const el = document.querySelector(selector);
      return el ? el.getBoundingClientRect().toJSON() : null;
    };
    return {
      bodyBg: prop('body', 'backgroundColor'),
      bodyColor: prop('body', 'color'),
      bodyFont: prop('body', 'fontFamily'),
      bodyFontSize: num('body', 'fontSize'),
      heroBg: prop('#top', 'backgroundColor'),
      heroRole: prop('.hero-role', 'color'),
      intro: prop('.hero-intro', 'color'),
      introFirst: prop('.hero-intro p:first-child', 'color'),
      panelCount: document.querySelectorAll('.panel').length,
      panelBgAll: all('.panel', 'backgroundColor'),
      panelBorderWidthAll: all('.panel', 'borderTopWidth'),
      panelRadiusAll: all('.panel', 'borderTopLeftRadius'),
      panelPaddingTopAll: [...document.querySelectorAll('.panel')].map((el) => parseFloat(getComputedStyle(el).paddingTop)),
      panelH2Count: document.querySelectorAll('.panel h2').length,
      panelH2All: all('.panel h2', 'color'),
      h2MarginAll: [...document.querySelectorAll('.panel h2')].map((el) => parseFloat(getComputedStyle(el).marginBottom)),
      lead: prop('.about-intro .lead', 'color'),
      workflowCount: document.querySelectorAll('.workflow-list li').length,
      workflowBg: prop('.workflow', 'backgroundColor'),
      workflowBorderLeft: prop('.workflow', 'borderLeftColor'),
      stepBgAll: all('.step', 'backgroundColor'),
      stepColorAll: all('.step', 'color'),
      coreCount: document.querySelectorAll('.core-areas h3').length,
      coreH3All: all('.core-areas h3', 'color'),
      primaryBg: prop('.button-primary', 'backgroundColor'),
      primaryColor: prop('.button-primary', 'color'),
      primaryRadius: prop('.button-primary', 'borderTopLeftRadius'),
      secondaryBg: prop('.button-secondary', 'backgroundColor'),
      secondaryColor: prop('.button-secondary', 'color'),
      secondaryBorder: prop('.button-secondary', 'borderTopColor'),
      secondaryRadius: prop('.button-secondary', 'borderTopLeftRadius'),
      footerCount: document.querySelectorAll('.footer a').length,
      footerLinkAll: all('.footer a', 'color'),
      closingBg: prop('.closing', 'backgroundColor'),
      closingBorderColors: [prop('.closing', 'borderTopColor'), prop('.closing', 'borderBottomColor')],
      closingBorderWidths: [prop('.closing', 'borderTopWidth'), prop('.closing', 'borderBottomWidth')],
      closingPadding: [num('.closing', 'paddingTop'), num('.closing', 'paddingBottom')],
      closingColor: prop('.closing p', 'color'),
      closingFont: [num('.closing p', 'fontSize'), num('.closing p', 'lineHeight')],
      closingHeight: box('.closing p')?.height ?? null,
      closingWidth: box('.closing')?.width ?? null,
      footerBorderWidth: prop('.footer', 'borderTopWidth'),
      focusVar: getComputedStyle(document.body).getPropertyValue('--focus').trim(),
      heroHeight: box('#top')?.height ?? null,
      shellWidth: box('.content')?.width ?? null,
      contentGap: num('.content', 'rowGap'),
      contentTop: num('.content', 'paddingTop'),
      contentBottom: num('.content', 'paddingBottom'),
      aboutBodyDisplay: prop('.about-body', 'display'),
      workflowPaddingTop: num('.workflow', 'paddingTop'),
      workflowPaddingLeft: num('.workflow', 'paddingLeft'),
      heroLinkGap: num('.hero-links', 'columnGap'),
      footerGap: num('.footer', 'rowGap'),
      fontFaces: [...document.styleSheets].flatMap((sheet) => {
        try { return [...sheet.cssRules].filter((rule) => rule instanceof CSSFontFaceRule).map((rule) => rule.cssText); } catch { return []; }
      }),
    };
  });
  const allEqual = (values, expected, label) => {
    expect.soft(values.length, `${label} 요소 수`).toBeGreaterThan(0);
    values.forEach((value, i) => expect.soft(value, `${label}[${i}]`).toBe(expected));
  };
  expect.soft(computed.bodyBg, '본문 배경 #fff').toBe('rgb(255, 255, 255)');
  expect.soft(computed.bodyColor, '본문 글자 #0d2354').toBe('rgb(13, 35, 84)');
  expect.soft(computed.heroBg, 'Hero 배경 #f2f6ff').toBe('rgb(242, 246, 255)');
  expect.soft(computed.heroRole, '역할 강조색 #153fdc').toBe('rgb(21, 63, 220)');
  expect.soft(computed.intro, '소개 보조색 #203249').toBe('rgb(32, 50, 73)');
  expect.soft(computed.introFirst, '소개 1 색 #0d2354').toBe('rgb(13, 35, 84)');
  expect.soft(computed.panelCount, '패널 수').toBe(2);
  allEqual(computed.panelBgAll, 'rgba(0, 0, 0, 0)', '패널 배경 없음');
  allEqual(computed.panelBorderWidthAll, '0px', '패널 외곽 없음');
  allEqual(computed.panelRadiusAll, '0px', '패널 반경 없음');
  expect.soft(computed.panelH2Count, '패널 h2 수').toBe(2);
  allEqual(computed.panelH2All, 'rgb(7, 23, 46)', 'h2 색');
  expect.soft(computed.lead, 'About lead 색').toBe('rgb(7, 23, 46)');
  expect.soft(computed.workflowCount, 'AI 흐름 단계 수').toBe(5);
  expect.soft(computed.workflowBg, '워크플로 배경 #eef4ff').toBe('rgb(238, 244, 255)');
  expect.soft(computed.workflowBorderLeft, '워크플로 왼쪽 선 #0536bc').toBe('rgb(5, 54, 188)');
  allEqual(computed.stepBgAll, 'rgb(5, 54, 188)', '단계 번호 면');
  allEqual(computed.stepColorAll, 'rgb(255, 255, 255)', '단계 번호 글자');
  expect.soft(computed.coreCount, '핵심 분야 수').toBe(3);
  allEqual(computed.coreH3All, 'rgb(7, 23, 46)', '핵심 h3 색');
  expect.soft(computed.primaryBg, 'Resume 배경').toBe('rgb(21, 63, 220)');
  expect.soft(computed.primaryColor, 'Resume 글자색').toBe('rgb(255, 255, 255)');
  expect.soft(computed.primaryRadius, 'Resume 버튼 반경').toBe('4px');
  expect.soft(computed.secondaryBg, 'GitHub 배경').toBe('rgb(242, 246, 255)');
  expect.soft(computed.secondaryColor, 'GitHub 글자색').toBe('rgb(13, 35, 84)');
  expect.soft(computed.secondaryBorder, 'GitHub 테두리').toBe('rgb(49, 90, 202)');
  expect.soft(computed.secondaryRadius, 'GitHub 버튼 반경').toBe('4px');
  expect.soft(computed.footerCount, 'Footer 링크 수').toBe(3);
  allEqual(computed.footerLinkAll, 'rgb(25, 43, 67)', 'Footer 링크 색');
  // 감사 영역이 바닥 메뉴 바로 위에 온다. 바닥 메뉴 위의 선은 이 영역의 아랫선이 대신한다.
  expect.soft(computed.closingBg, '감사 영역 배경 #f2f6ff').toBe('rgb(242, 246, 255)');
  expect.soft(computed.closingBorderColors, '감사 영역 위아래 선 색').toEqual(['rgb(188, 202, 225)', 'rgb(188, 202, 225)']);
  expect.soft(computed.closingBorderWidths, '감사 영역 위아래 선 폭').toEqual(['1px', '1px']);
  expect.soft(computed.closingColor, '감사 문구 색 #0d2354').toBe('rgb(13, 35, 84)');
  expect.soft(computed.footerBorderWidth, 'Footer 자체 선 없음(감사 영역 아랫선이 대신)').toBe('0px');
  expect.soft(computed.focusVar, '포커스 토큰').toBe('#a43500');
  expect.soft(computed.bodyFont.split(',')[0].trim(), 'font-family 첫 항목').toBe('"Noto Sans KR"');
  expect.soft(computed.fontFaces, '@font-face').toEqual([]);
  expect.soft(fonts, '글꼴 파일 요청').toEqual([]);
  expect.soft(computed.bodyFontSize, '본문 글자 크기').toBeGreaterThanOrEqual(16);

  const layout = {
    '1280x720': { heroHeight: 720, shellWidth: 1120, panelPadding: 71.68, h2Margin: 40, workflowTop: 32, workflowLeft: 36, heroLinkGap: 16, footerGap: 16 },
    '1440x900': { heroHeight: 900, shellWidth: 1200, panelPadding: 80.64, h2Margin: 40, workflowTop: 32, workflowLeft: 36, heroLinkGap: 16, footerGap: 16 },
    '360x740': { heroHeight: 748.92, shellWidth: 312, panelPadding: 48, h2Margin: 25, workflowTop: 24, workflowLeft: 18, heroLinkGap: 12, footerGap: 8 },
    '390x844': { heroHeight: 844, shellWidth: 341.25, panelPadding: 48, h2Margin: 25, workflowTop: 24, workflowLeft: 18, heroLinkGap: 12, footerGap: 8 },
  }[key];
  const closing = {
    '1280x720': { padding: 207.36, font: 103.04 },
    '1440x900': { padding: 233.28, font: 115.92 },
    '360x740': { padding: 129.6, font: 56 },
    '390x844': { padding: 129.6, font: 56 },
  }[key];
  computed.closingPadding.forEach((value, i) => near(value, closing.padding, `${key} 감사 영역 ${i ? '아래' : '위'} 여백`, 0.8));
  computed.closingFont.forEach((value, i) => near(value, closing.font, `${key} 감사 문구 ${i ? '줄 높이' : '글자 크기'}`, 0.6));
  near(computed.closingHeight, closing.font, `${key} 감사 문구 한 줄`, 0.8);
  near(computed.closingWidth, page.viewportSize().width, `${key} 감사 영역 너비(화면 전체)`, 0.8);
  near(computed.heroHeight, layout.heroHeight, `${key} Hero 높이`, 0.8);
  near(computed.shellWidth, layout.shellWidth, `${key} shell 너비`, 0.8);
  // V3 r2: .about 패널은 --section padding, .areas는 edition A의 padding-top 4px를 쓴다.
  near(computed.panelPaddingTopAll[0], layout.panelPadding, `${key} about 패널 padding`, 0.8);
  near(computed.panelPaddingTopAll[1], 4, `${key} areas 패널 padding-top`, 0.8);
  near(computed.contentGap, 0, `${key} 내용 gap`, 0.8);
  near(computed.contentTop, 0, `${key} 내용 padding-top`, 0.8);
  near(computed.contentBottom, 0, `${key} 내용 padding-bottom`, 0.8);
  expect.soft(computed.aboutBodyDisplay, `${key} About 배치`).toBe('block');
  computed.h2MarginAll.forEach((value, i) => near(value, layout.h2Margin, `${key} h2[${i}] 아래 간격`, 0.8));
  near(computed.workflowPaddingTop, layout.workflowTop, `${key} AI 흐름 padding-top`, 0.8);
  near(computed.workflowPaddingLeft, layout.workflowLeft, `${key} AI 흐름 padding-left`, 0.8);
  near(computed.heroLinkGap, layout.heroLinkGap, `${key} Hero 링크 gap`, 0.8);
  near(computed.footerGap, layout.footerGap, `${key} Footer gap`, 0.8);
});

test('(d) 특성화: 첫 화면에 h1·역할·소개·두 링크가 모두 있고 링크가 44×44 이상이며 가려지지 않는다', async ({ page }) => {
  await page.goto('/');
  const { width, height } = page.viewportSize();
  const inside = (box) => box.left >= 0 && box.top >= 0 && box.right <= width + 0.01 && box.bottom <= height + 0.01;
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  const hero = page.locator(HERO);
  const targets = {
    h1: hero.locator('h1'),
    role: hero.locator('.hero-role'),
    intro: hero.locator('.hero-intro'),
    resume: hero.locator(`a[href="${RESUME}"]`),
    github: hero.locator(`a[href="${GITHUB}"]`),
  };
  for (const [name, target] of Object.entries(targets)) {
    await expect(target, name).toHaveCount(1);
    await expect(target, name).toBeVisible();
    const box = await target.evaluate((el) => el.getBoundingClientRect().toJSON());
    expect.soft(inside(box), `${name} 첫 화면 안 ${JSON.stringify(box)}`).toBe(true);
  }
  for (const url of [RESUME, GITHUB]) {
    const link = hero.locator(`a[href="${url}"]`);
    const box = await link.evaluate((el) => el.getBoundingClientRect().toJSON());
    expect.soft(box.width, `${url} 너비`).toBeGreaterThanOrEqual(44);
    expect.soft(box.height, `${url} 높이`).toBeGreaterThanOrEqual(44);
    const hit = await link.evaluate((el) => {
      const b = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2));
    });
    expect.soft(hit, `${url} 중심점`).toBe(true);
  }
});

test('(e) 특성화: 일곱 조건에서 문서 가로 넘침이 0이다', async ({ page }) => {
  const conditions = [
    { width: 1280, height: 720, root: '' },
    { width: 1440, height: 900, root: '' },
    { width: 360, height: 740, root: '' },
    { width: 390, height: 844, root: '' },
    { width: 1280, height: 720, root: '200%' },
    { width: 360, height: 740, root: '200%' },
    { width: 640, height: 360, root: '' },
  ];
  for (const { width, height, root } of conditions) {
    await page.setViewportSize({ width, height });
    await page.goto('/');
    if (root) await page.evaluate((size) => { document.documentElement.style.fontSize = size; }, root);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    console.log(`(e) ${width}x${height} root=${root || '100%'} overflow=${overflow}`);
    expect.soft(overflow, `${width}x${height} ${root || '100%'} 가로 넘침`).toBe(0);
  }
});

test('(f) 특성화: 금지 항목·주소 규칙을 지키고 외부 링크는 정확히 두 개다', async ({ page, request }) => {
  await page.goto('/');
  // T008(i) 조작 보임 분기: 모듈 running 뒤 보이는 모션 조작 1개가 접근성 트리에 이름과 함께 나타난다.
  await waitRunning(page);
  await expect(page.locator('button[aria-pressed]'), 'V3 모션 조작').toHaveCount(1);
  await expect(page.locator('button[aria-pressed]'), 'V3 모션 조작 표시').toBeVisible();
  // 실제 접근성 트리의 링크·버튼 이름을 읽는다(aria-label/innerText 대체가 아닌 계산된 이름).
  const client = await page.context().newCDPSession(page);
  const { nodes } = await client.send('Accessibility.getFullAXTree');
  await client.detach();
  const axInteractive = nodes
    .filter((node) => !node.ignored && ['link', 'button'].includes(node.role?.value))
    .map((node) => ({ role: node.role.value, name: (node.name?.value ?? '').trim() }));
  const data = await page.evaluate(() => ({
    bodyText: document.body.innerText,
    title: document.title,
    metas: [...document.querySelectorAll('meta[content]')].map((m) => m.getAttribute('content')),
    anchors: [...document.querySelectorAll('a[href]')].map((a) => a.getAttribute('href')),
    assetRefs: [...document.querySelectorAll('link[href], img[src], script[src], source[src], video[src], audio[src], iframe[src], [srcset]')].map((el) => ({
      tag: el.tagName,
      attr: el.hasAttribute('href') ? 'href' : el.hasAttribute('src') ? 'src' : 'srcset',
      value: el.getAttribute('href') ?? el.getAttribute('src') ?? el.getAttribute('srcset'),
    })),
    buttons: [...document.querySelectorAll('button')].map((el) => ({
      hidden: el.hasAttribute('hidden'),
      ariaPressed: el.getAttribute('aria-pressed'),
      ariaLabel: el.getAttribute('aria-label'),
      beforeNav: (() => {
        const nav = document.querySelector('nav[aria-label="공개 링크"]');
        return !!(nav && (el.compareDocumentPosition(nav) & Node.DOCUMENT_POSITION_FOLLOWING));
      })(),
      visible: el.checkVisibility({ visibilityProperty: true }),
    })),
    disabled: document.querySelectorAll('[disabled], [aria-disabled="true"]').length,
  }));
  const linkNames = axInteractive.filter((item) => item.role === 'link').map((item) => item.name);
  const buttonNames = axInteractive.filter((item) => item.role === 'button').map((item) => item.name);
  const forbidden = [/blog/i, /tools/i, /준비\s*중/, /coming\s*soon/i, /\bTBD\b/];
  for (const [label, text] of [
    ['본문', data.bodyText],
    ['title', data.title],
    ['meta', data.metas.join('\n')],
    ['주소', [...data.anchors, ...data.assetRefs.map((item) => item.value)].join('\n')],
    ['링크 이름', linkNames.join('\n')],
    ['버튼 이름', buttonNames.join('\n')],
  ]) {
    for (const pattern of forbidden) {
      expect.soft(pattern.test(text), `${label}에 금지 표현 ${pattern}`).toBe(false);
    }
  }

  const allowedAnchors = new Set(['#main', '#top', '#about', '#areas']);
  const allowedAbsolute = new Set([RESUME, GITHUB, 'https://seoyoung-like.github.io/blueseo-homepage/']);
  const shareImage = /^https:\/\/seoyoung-like\.github\.io\/blueseo-homepage\/assets\/og-image\.[0-9a-f]{12}\.png$/;
  for (const anchor of data.anchors) {
    if (/^https?:\/\//i.test(anchor)) {
      expect.soft(allowedAbsolute.has(anchor), `허용 밖 외부 앵커 ${anchor}`).toBe(true);
    } else {
      expect.soft(allowedAnchors.has(anchor), `허용 밖 앵커 ${anchor}`).toBe(true);
    }
  }
  for (const item of data.assetRefs) {
    expect.soft(item.value, `${item.tag} ${item.attr} 값 있음`).toBeTruthy();
    if (/^https?:\/\//i.test(item.value)) {
      expect.soft(allowedAbsolute.has(item.value) || shareImage.test(item.value), `허용 밖 외부 주소 ${item.value}`).toBe(true);
    } else {
      expect.soft(item.attr === 'srcset', `${item.tag} srcset 미사용`).toBe(false);
      expect.soft(/^(?!\/\/|\.\.)[A-Za-z0-9._~\-/]+$/.test(item.value) && !item.value.startsWith('/') && !item.value.includes('..'), `상대 경로 자산 ${item.tag} ${item.value}`).toBe(true);
      expect.soft(/\.(?:css|png|svg|webp|ico|js)$/.test(item.value), `자산 확장자 ${item.value}`).toBe(true);
      expect.soft(/[?#]/.test(item.value), `자산 쿼리·해시 없음 ${item.value}`).toBe(false);
    }
  }
  expect.soft(data.anchors.filter((href) => /^https?:\/\//i.test(href)).sort(), '외부 a[href] 두 개').toEqual([RESUME, GITHUB].sort());
  expect.soft(data.anchors.length, '전체 앵커 수').toBe(6);
  expect.soft(linkNames.slice().sort(), '접근성 트리 링크 이름 전체').toEqual(['About', 'Development Areas', 'GitHub (외부 사이트)', 'Resume (외부 사이트)', '맨 위', '본문으로 건너뛰기'].sort());
  // T008(i) 조작 보임 분기: DOM 버튼 1개·표시, 접근성 트리 버튼 1개(이름 있는 모션 조작), 앵커 6 유지.
  expect.soft(data.buttons.length, 'DOM 버튼 수(보이는 조작 1개)').toBe(1);
  for (const button of data.buttons) {
    expect.soft(!button.hidden && button.visible, '조작 표시 상태').toBe(true);
    expect.soft(button.ariaPressed, '조작 aria-pressed').toBe('false');
    expect.soft(button.ariaLabel, 'C-30 조작 이름').toBe('배경 움직임 정지');
    expect.soft(button.beforeNav, '조작 DOM 위치(링크 목록 앞)').toBe(true);
  }
  expect.soft(buttonNames, '접근성 트리 버튼 이름(보임)').toEqual(['배경 움직임 정지']);
  expect.soft(data.disabled, '비활성 CTA').toBe(0);
  expect.soft(data.assetRefs.map((item) => item.value), 'V3 문서의 구 배경 미참조').not.toContain('./assets/hero-optics.svg');
  await expect(page.locator('#top .art')).toHaveCount(1);

  // HTML 원문의 href/src/content 주소도 같은 규칙과 위험 스킴 금지를 지킨다.
  const html = await (await request.get('/')).text();
  for (const match of html.matchAll(/\b(href|src|srcset|content)="([^"]*)"/g)) {
    const [, attr, value] = match;
    expect.soft(/(?:^|\s)(?:javascript|data|vbscript|file):/i.test(value), `${attr} 위험 스킴 ${value}`).toBe(false);
    if (/^[a-z][a-z0-9+.-]*:/i.test(value) || value.includes('://')) {
      expect.soft(
        /^https:\/\//i.test(value) && (allowedAbsolute.has(value) || shareImage.test(value)),
        `원문 ${attr} 주소 ${value}`,
      ).toBe(true);
    }
  }
});

test('(g) 특성화: 구조·순서·제목 계층과 lang="en" 범위가 계약과 같다', async ({ page }) => {
  await page.goto('/');
  const structure = await page.evaluate(() => {
    const main = document.querySelector('main#main');
    const footer = document.querySelector('footer');
    const sections = [...main.querySelectorAll('section[id]')].map((s) => s.id);
    const footerAfterMain = !!(main.compareDocumentPosition(footer) & Node.DOCUMENT_POSITION_FOLLOWING);
    const areas = document.querySelector('#areas');
    const core = areas.querySelector('.core-areas');
    const product = areas.querySelector('.product-areas');
    const coreBeforeProduct = !!(core.compareDocumentPosition(product) & Node.DOCUMENT_POSITION_FOLLOWING);
    const langEn = [...document.querySelectorAll('[lang="en"]')].map((el) => el.textContent.trim());
    const koreanWithEn = [...document.querySelectorAll('p, .skip-link, .workflow-list li span, .product-areas strong, .product-areas li span, .footer a[href="#top"]')]
      .filter((el) => /[\uac00-\ud7a3]/.test(el.textContent) && (el.closest('[lang="en"]') || el.getAttribute('lang') === 'en'))
      .map((el) => el.textContent.trim());
    return {
      sections,
      footerAfterMain,
      h1: document.querySelectorAll('h1').length,
      h2: [...document.querySelectorAll('h2')].map((h) => h.textContent.trim()),
      aboutSteps: document.querySelectorAll('#about ol > li').length,
      coreCount: core.querySelectorAll('li').length,
      productCount: product.querySelectorAll('li').length,
      coreBeforeProduct,
      hasOperations: areas.innerText.includes('운영'),
      navNames: [...document.querySelectorAll('nav')].map((n) => n.getAttribute('aria-label')),
      langEn,
      koreanWithEn,
      h1Lang: document.querySelector('h1').getAttribute('lang'),
      roleLang: document.querySelector('.hero-role').getAttribute('lang'),
      aboutH2Lang: document.querySelector('#about h2').getAttribute('lang'),
      areasH2Lang: document.querySelector('#areas h2').getAttribute('lang'),
      coreH3Lang: [...document.querySelectorAll('.core-areas h3')].map((h) => h.getAttribute('lang')),
      heroLinkLang: [...document.querySelectorAll('nav[aria-label="공개 링크"] a span[lang="en"]')].map((s) => s.textContent.trim()),
      closingLang: document.querySelector('.closing p').getAttribute('lang'),
      closingAfterAreas: main.lastElementChild === document.querySelector('.closing')
        && !!(areas.compareDocumentPosition(main.lastElementChild) & Node.DOCUMENT_POSITION_FOLLOWING),
      footerBrandLang: document.querySelector('.footer-brand').getAttribute('lang'),
      footerAboutLang: [...document.querySelectorAll('footer a')].map((a) => [a.getAttribute('href'), a.getAttribute('lang')]),
      langEnCount: document.querySelectorAll('[lang="en"]').length,
    };
  });

  expect(structure.sections, 'Hero→About→Areas 순서').toEqual(['top', 'about', 'areas']);
  expect.soft(structure.footerAfterMain, 'footer가 main 뒤').toBe(true);
  expect.soft(structure.h1, 'h1 개수').toBe(1);
  expect.soft(structure.h2, 'h2 문구').toEqual(['About', 'Development Areas']);
  expect.soft(structure.aboutSteps >= 3 && structure.aboutSteps <= 5, 'About 순서 목록 3~5단계').toBe(true);
  expect.soft(structure.coreCount, '핵심 분야 3개').toBe(3);
  expect.soft(structure.productCount, '제품 구현 역량 3개').toBe(3);
  expect.soft(structure.coreBeforeProduct, '핵심 분야가 역량보다 먼저').toBe(true);
  expect.soft(structure.hasOperations, 'Areas "운영" 텍스트').toBe(true);
  expect.soft(structure.navNames.sort(), 'nav 이름 2개').toEqual(['공개 링크', '페이지 탐색'].sort());

  // 따로 선 영문 표기(브랜드명·역할·h2·핵심 h3·영문 링크 이름·감사 문구·Footer 브랜드)에만 lang="en".
  expect.soft(structure.h1Lang, 'h1 lang=en').toBe('en');
  expect.soft(structure.roleLang, '역할 lang=en').toBe('en');
  expect.soft(structure.aboutH2Lang, 'About h2 lang=en').toBe('en');
  expect.soft(structure.areasH2Lang, 'Development Areas h2 lang=en').toBe('en');
  expect.soft(structure.coreH3Lang, '핵심 분야 h3 lang=en').toEqual(['en', 'en', 'en']);
  expect.soft(structure.heroLinkLang, 'Hero 영문 링크 이름 lang=en').toEqual(['Resume', 'GitHub']);
  expect.soft(structure.footerBrandLang, 'Footer 브랜드 lang=en').toBe('en');
  expect.soft(structure.footerAboutLang, 'Footer 링크 lang').toEqual([['#top', null], ['#about', 'en'], ['#areas', 'en']]);
  expect.soft(structure.closingLang, '감사 문구 lang=en').toBe('en');
  expect.soft(structure.closingAfterAreas, '감사 문구는 main의 마지막, Development Areas 뒤').toBe(true);
  expect.soft(structure.langEnCount, 'lang=en 요소 수').toBe(13);
  expect.soft(structure.koreanWithEn, '한국어 문장 요소에 lang=en 없음').toEqual([]);
  for (const text of structure.langEn) {
    expect.soft(/[\uac00-\ud7a3]/.test(text), `lang=en 요소에 한글 없음: ${text}`).toBe(false);
  }
});

test('(i) 접근성 트리: 링크 이름 전체·장식 숨김·랜드마크·제목 계층이 맞다', async ({ page }) => {
  await page.goto('/');
  for (const item of COPY.hero.links) {
    const link = page.getByRole('link', { name: item.accessible, exact: true });
    await expect(link, `접근 가능한 이름 "${item.accessible}"`).toHaveCount(1);
    await expect(link).toHaveAttribute('href', item.href);
    expect(await link.getAttribute('aria-label')).toBeNull();
  }
  await expect(page.locator(HERO).locator('img')).toHaveCount(0);
  await expect(page.locator(HERO).locator('.external-mark')).toHaveCount(2);
  for (const mark of await page.locator(HERO).locator('.external-mark').all()) {
    await expect(mark).toHaveAttribute('aria-hidden', 'true');
  }
  await expect(page.getByRole('main')).toHaveCount(1);
  await expect(page.getByRole('contentinfo')).toHaveCount(1);
  await expect(page.getByRole('navigation', { name: '공개 링크' })).toHaveCount(1);
  await expect(page.getByRole('navigation', { name: '페이지 탐색' })).toHaveCount(1);
  await expect(page.getByRole('navigation')).toHaveCount(2);

  const headings = await page.locator('h1, h2, h3').evaluateAll((list) => list.map((h) => [h.tagName, h.textContent.trim()]));
  expect(headings.filter(([tag]) => tag === 'H1')).toHaveLength(1);
  expect(headings.filter(([tag]) => tag === 'H2').map(([, text]) => text)).toEqual(['About', 'Development Areas']);
  expect(headings.filter(([tag]) => tag === 'H3').length, 'h3 개수').toBeGreaterThanOrEqual(3);
  // h1 뒤에 h2 2개가 순서대로, 각 h3는 h2 뒤에 온다(h1 1 → h2 2 → h3).
  const firstH2 = headings.findIndex(([tag]) => tag === 'H2');
  const secondH2 = headings.findIndex(([tag], i) => tag === 'H2' && i > firstH2);
  const h3Indexes = headings.map(([tag], i) => (tag === 'H3' ? i : -1)).filter((i) => i >= 0);
  expect.soft(firstH2, 'h1 다음 첫 h2').toBeGreaterThan(headings.findIndex(([tag]) => tag === 'H1'));
  expect.soft(secondH2, '두 번째 h2').toBeGreaterThan(firstH2);
  expect.soft(h3Indexes.every((i) => i > firstH2), '모든 h3가 h2 뒤').toBe(true);
});
