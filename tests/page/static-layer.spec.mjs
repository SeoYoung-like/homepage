import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect } from '@playwright/test';
import { createTestContext } from '../helpers/context-mode.mjs';

// T005 정적 칩 레이어·화면 검사(FR-001~003·006·011~014·017(b)(d), SC-001·002·003·005·006·011).
// 사례 (a)~(l)는 tasks.md T005와 design-handoff r2 / C4-A r6 / r6-reference-measurements.json에서 고정한다.
// 모드 태그: 공통=두 모드 공통, NOJS=JS 비활성 전용, 주입=미디어·route 주입.
// T006 이전에는 정적 칩·V3 CSS·지문 스크립트가 없어 (a)(b)(c)(g)(j)(l)가 Red, (d)(e)(f)(h)(i)는 특성화다.

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const RESUME = 'https://seoyoung-like.github.io/blueseo-resume/';
const GITHUB = 'https://github.com/SeoYoung-like';
const HERO = 'main#main > section#top';
const V1_CSS = 'site.f641f8f41f65.css';
const V2_CSS = 'site.180c7ddd8cf2.css';

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
// 인계본 r6-reference-measurements.json layouts (box_tolerance_css_px = 2).
// 390x844는 2026-12-26에 소개 문구가 길어진 만큼 옮긴 값이다. 조작 상자는 T008(b)에서 잰다.
const LAYOUT = {
  '1440x900': {
    art: [705.609375, 96.703125, 705.59375, 705.59375],
    copy: [120, 250.65625, 576, 397.6875],
    resume: [120, 596.34375, 144, 52],
    github: [280, 596.34375, 144, 52],
  },
  '1280x720': {
    art: [627.21875, 45.90625, 627.1875, 627.1875],
    copy: [80, 169.625, 550.390625, 379.734375],
    resume: [80, 497.359375, 144, 52],
    github: [240, 497.359375, 144, 52],
  },
  '390x844': {
    art: [7.796875, 439.109375, 374.390625, 374.390625],
    copy: [24.375, 91.484375, 341.25, 335.625],
    resume: [24.375, 379.109375, 130.25, 48],
    github: [166.625, 379.109375, 128, 48],
  },
  '360x740': {
    art: [7.203125, 390.328125, 345.59375, 345.59375],
    copy: [24, 74, 312, 304.328125],
    resume: [24, 330.328125, 130.25, 48],
    github: [166.25, 330.328125, 128, 48],
  },
};

// 인계본 r6-token-measurements.json r6 결과: [fontSize, fontWeight, lineHeight, letterSpacing].
const TYPOGRAPHY = {
  '1440x900': {
    title: [115.92, 600, 115.92, -6.25968],
    role: [37.44, 600, 45.6768, -1.4976],
    heroLead: [18, 730, 32.04, -0.45],
    heroText: [18, 520, 32.04, -0.45],
    panelTitle: [59.04, 750, 61.992, -3.42432],
    panelText: [18, 510, 32.04, -0.45],
    aboutLead: [30.528, 710, 46.4026, -1.28218],
    step: [17, 700, 17, 'normal'],
  },
  '1280x720': {
    title: [103.04, 600, 103.04, -5.56416],
    role: [33.28, 600, 40.6016, -1.3312],
    heroLead: [18, 730, 32.04, -0.45],
    heroText: [18, 520, 32.04, -0.45],
    panelTitle: [52.48, 750, 55.104, -3.04384],
    panelText: [18, 510, 32.04, -0.45],
    aboutLead: [27.136, 710, 41.2467, -1.13971],
    step: [17, 700, 17, 'normal'],
  },
  '390x844': {
    title: [61.62, 600, 61.62, -3.32748],
    role: [24, 600, 29.28, -0.96],
    heroLead: [16, 730, 26.56, -0.4],
    heroText: [16, 520, 26.56, -0.4],
    panelTitle: [30.81, 750, 32.3505, -1.78698],
    panelText: [17, 510, 30.26, -0.425],
    aboutLead: [21.6, 710, 33.48, -0.9072],
    step: [17, 700, 17, 'normal'],
  },
  '360x740': {
    title: [56.88, 600, 56.88, -3.07152],
    role: [24, 600, 29.28, -0.96],
    heroLead: [16, 730, 26.56, -0.4],
    heroText: [16, 520, 26.56, -0.4],
    panelTitle: [28.48, 750, 29.904, -1.65184],
    panelText: [17, 510, 30.26, -0.425],
    aboutLead: [21.6, 710, 33.48, -0.9072],
    step: [17, 700, 17, 'normal'],
  },
};

// 인계본 base.css·edition.css의 상태 규칙을 두 엔진에서 읽은 값. 기본 모습은 (c)(o)가 본다.
const FILLED = { color: 'rgb(242, 246, 255)', backgroundColor: 'rgb(13, 35, 84)', borderTopColor: 'rgb(13, 35, 84)' };
const UNDERLINED = { color: 'rgb(5, 54, 188)', textDecorationLine: 'underline', textUnderlineOffset: '0.25em' };
const PRESSED = { color: 'rgb(255, 255, 255)', backgroundColor: 'rgb(21, 63, 220)' };
const STATES = [
  { selector: '.hero-links a', count: 2, states: ['hover', 'active'], style: FILLED },
  { selector: '.footer a', count: 3, states: ['hover', 'active'], style: UNDERLINED },
  { selector: '.footer a', count: 3, states: ['focus-visible'], style: { textDecorationLine: 'none' } },
  { selector: '.motion-toggle', count: 1, states: ['hover'], style: PRESSED },
  { selector: '.motion-toggle', count: 1, states: ['focus-visible'], style: { boxShadow: 'rgb(242, 246, 255) 0px 0px 0px 7px' } },
  { selector: '.motion-toggle', count: 1, states: [null], pressed: true, style: PRESSED },
];

// 인계본 실행본(C4-A r6)을 같은 창으로 열어 읽은 값. 네 기준 화면 밖의 폭과 낮은 창에서만 바뀌는 규칙이 있어
// 경계(높이 650, 폭 760·1050) 양쪽을 모두 적는다.
const GRID_FADE = {
  right: 'linear-gradient(90deg, rgba(0, 0, 0, 0) 30%, rgb(0, 0, 0) 70%)',
  up: 'linear-gradient(0deg, rgb(0, 0, 0), rgba(0, 0, 0, 0) 60%)',
};
const RESPONSIVE = [
  { size: [1440, 900], grid: 'right', title: 115.92, role: 37.44, intro: 18, linkGap: 16, button: 144, heroTop: 90, toggleTop: 37.8 },
  { size: [1280, 651], grid: 'right', title: 103.04, role: 33.28, intro: 18, linkGap: 16, button: 144, heroTop: 65.1, toggleTop: 27.342 },
  { size: [1280, 650], grid: 'right', title: 103.04, role: 33.28, intro: 18, linkGap: 16, button: 144, heroTop: 74, toggleTop: 15 },
  { size: [1051, 800], grid: 'right', title: 84.6055, role: 27.326, intro: 18, linkGap: 16, button: 144, heroTop: 80, toggleTop: 33.6 },
  { size: [1050, 800], grid: 'right', title: 79.8, role: 27.3, intro: 16.4, linkGap: 10, button: 130, heroTop: 80, toggleTop: 33.6 },
  { size: [1024, 576], grid: 'right', title: 77.824, role: 26.624, intro: 16.4, linkGap: 10, button: 130, heroTop: 74, toggleTop: 15 },
  { size: [761, 900], grid: 'right', title: 57.836, role: 24, intro: 16.4, linkGap: 10, button: 130, heroTop: 90, toggleTop: 37.8 },
  { size: [760, 900], grid: 'up', title: 88, role: 24, intro: 16, linkGap: 12, button: 128, heroTop: 74, toggleTop: 14 },
  { size: [640, 360], grid: 'up', title: 67.2, role: 24, intro: 16, linkGap: 12, button: 128, heroTop: 26, toggleTop: 14 },
  { size: [390, 844], grid: 'up', title: 61.62, role: 24, intro: 16, linkGap: 12, button: 128, heroTop: 74, toggleTop: 14 },
];

const SELECTORS = {
  title: '.hero h1',
  role: '.hero-role',
  heroLead: '.hero-intro p:first-child',
  heroText: '.hero-intro p:last-child',
  panelTitle: '.panel h2',
  panelText: '.workflow > p',
  aboutLead: '.about-intro .lead',
  step: '.workflow-list .step',
};

const viewportKey = (page) => {
  const { width, height } = page.viewportSize();
  return `${width}x${height}`;
};
const px = (value) => parseFloat(value);
const near = (actual, expected, label, tolerance = 0.6) => {
  if (expected === 'normal') {
    expect.soft(actual === 'normal' || Math.abs(px(actual)) <= tolerance, `${label} letter-spacing ${actual}`).toBe(true);
    return;
  }
  expect.soft(Math.abs(px(actual) - expected), `${label} ${actual} ≈ ${expected}`).toBeLessThanOrEqual(tolerance);
};
const rgba = (css) => {
  const parts = (css.match(/[\d.]+/g) ?? []).map(Number);
  return { rgb: parts.slice(0, 3), alpha: parts[3] ?? 1 };
};
const channel = (value) => {
  const c = value / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const luminance = ([r, g, b]) => 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
const contrast = (a, b) => {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
};

// 사례 (a) NOJS: 정적 칩 구조·정적 자세·숨김 조작·탭 순서.
test('(a) 정적 칩 구조·정적 자세·숨김 조작 마크업과 DOM 위치·탭 제외 (NOJS)', async ({ browser, baseURL }, testInfo) => {
  const context = await createTestContext(browser, testInfo, { mode: 'nojs', baseURL });
  const page = await context.newPage();
  await page.goto('/');
  const { width, height } = page.viewportSize();
  const info = await page.evaluate(() => {
    const hero = document.querySelector('main#main > section#top');
    const art = hero?.querySelector('.art');
    const split = art ? [...art.querySelectorAll('svg[data-cue="split"]')] : [];
    const button = document.querySelector('button[aria-pressed]');
    const nav = document.querySelector('nav[aria-label="공개 링크"]');
    const rect = art?.getBoundingClientRect();
    const svgText = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
    return {
      scrollY: window.scrollY,
      artCount: document.querySelectorAll('.art').length,
      heroArtCount: hero?.querySelectorAll('.art').length ?? 0,
      artHidden: art?.getAttribute('aria-hidden') ?? null,
      artTabindex: art?.getAttribute('tabindex') ?? null,
      artPointer: art ? getComputedStyle(art).pointerEvents : null,
      artFocusables: art ? art.querySelectorAll('a, button, input, select, textarea, [tabindex]').length : 0,
      artBox: rect ? [rect.x, rect.y, rect.width, rect.height] : null,
      artSvgCount: art?.querySelectorAll('svg').length ?? 0,
      splitCount: split.length,
      splitLayers: split.map((svg) => svg.getAttribute('data-a')),
      splitTransforms: split.map((svg) => getComputedStyle(svg).transform),
      artLabels: art ? svgText(art) : '',
      baseSvgLabels: art ? svgText(art.querySelector('svg:not([data-cue])')) : '',
      busLabels: svgText(art?.querySelector('svg[data-a="1"]')),
      coreLabels: svgText(art?.querySelector('svg[data-a="2"]')),
      canvasCount: document.querySelectorAll('canvas').length,
      animations: document.getAnimations().length,
      dataBg: document.documentElement.getAttribute('data-bg'),
      dataFps: document.documentElement.getAttribute('data-fps'),
      dataPeriod: document.documentElement.getAttribute('data-period'),
      buttons: [...document.querySelectorAll('button')].map((el) => ({
        className: el.className,
        type: el.getAttribute('type'),
        hidden: el.hasAttribute('hidden'),
        ariaPressed: el.getAttribute('aria-pressed'),
        ariaLabel: el.getAttribute('aria-label'),
        title: el.getAttribute('title'),
        insideHero: hero?.contains(el) ?? false,
        beforeNav: !!(button && nav && (button.compareDocumentPosition(nav) & Node.DOCUMENT_POSITION_FOLLOWING)),
        visible: el.checkVisibility({ visibilityProperty: true }),
        rect: (() => { const r = el.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; })(),
      })),
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
    };
  });

  expect.soft(info.scrollY, '첫 화면 scrollY').toBe(0);
  expect.soft(info.artCount, '.art 개수').toBe(1);
  expect.soft(info.heroArtCount, 'Hero 안 .art').toBe(1);
  expect.soft(info.artHidden, '.art aria-hidden').toBe('true');
  expect.soft(info.artTabindex, '.art tabindex 없음').toBeNull();
  expect.soft(info.artPointer, '.art pointer-events').toBe('none');
  expect.soft(info.artFocusables, '.art 내부 포커스 가능 요소').toBe(0);
  expect.soft(info.artSvgCount, '.art 인라인 SVG 수').toBe(3);
  expect.soft(info.splitCount, 'BUS·CORE 이동 SVG 수').toBe(2);
  expect.soft(info.splitLayers.sort(), '이동 SVG data-a').toEqual(['1', '2']);
  for (const transform of info.splitTransforms) {
    expect.soft(transform === 'none' || transform === 'matrix(1, 0, 0, 1, 0, 0)', `정적 자세 transform ${transform}`).toBe(true);
  }
  expect.soft(info.baseSvgLabels, '고정 I/O 판·치수 라벨').toContain('I/O');
  expect.soft(info.baseSvgLabels, '치수 표기 03 / 03').toContain('03 / 03');
  expect.soft(info.baseSvgLabels, '치수 표기 256 × 256').toContain('256 × 256');
  expect.soft(info.busLabels, 'BUS 판 라벨').toContain('BUS');
  expect.soft(info.coreLabels, 'CORE 판 라벨').toContain('CORE');
  expect.soft(info.canvasCount, 'canvas 개수').toBe(0);
  expect.soft(info.animations, 'NOJS 정적 애니메이션 객체').toBe(0);
  expect.soft(info.dataBg, 'NOJS data-bg 속성 없음').toBeNull();
  expect.soft(info.dataFps, '제품 data-fps 없음').toBeNull();
  expect.soft(info.dataPeriod, '제품 data-period 없음').toBeNull();
  expect.soft(info.artBox, '.art 첫 화면 상자').not.toBeNull();
  if (info.artBox) {
    const [x, y, w, h] = info.artBox;
    expect.soft(w, '.art 폭').toBeGreaterThan(0);
    expect.soft(h, '.art 높이').toBeGreaterThan(0);
    expect.soft(x >= -0.5 && y >= -0.5 && x + w <= info.innerWidth + 0.5 && y + h <= info.innerHeight + 0.5,
      `.art 첫 화면 안 ${JSON.stringify(info.artBox)} / ${width}x${height}`).toBe(true);
  }

  // 버튼은 음악(BGM)과 움직임 정지 두 개다. JavaScript가 없으면 둘 다 숨는다.
  expect.soft(info.buttons.map((item) => item.className), '조작 버튼 둘').toEqual(['sound-toggle', 'motion-toggle']);
  for (const sound of info.buttons.filter((item) => item.className === 'sound-toggle')) {
    expect.soft([sound.type, sound.hidden, sound.ariaPressed], '음악 버튼 type·hidden·aria-pressed 없음').toEqual(['button', true, null]);
  }
  const button = info.buttons.find((item) => item.className === 'motion-toggle');
  if (button) {
    expect.soft(button.className, '조작 클래스').toContain('motion-toggle');
    expect.soft(button.type, '조작 type').toBe('button');
    expect.soft(button.hidden, '조작 hidden').toBe(true);
    expect.soft(button.ariaPressed, '조작 aria-pressed').toBe('false');
    expect.soft(button.ariaLabel, 'C-30 조작 이름').toBe('배경 움직임 정지');
    expect.soft(button.title, 'C-31 초기 tooltip').toBe('움직임 정지');
    expect.soft(button.insideHero, '조작 Hero 안').toBe(true);
    expect.soft(button.beforeNav, '조작 DOM 위치: 공개 링크 목록 앞').toBe(true);
    expect.soft(button.visible, '숨김 조작 비표시').toBe(false);
  }

  // Tab 순서: 건너뛰기 → Resume → GitHub → Footer 3. 숨김 조작은 포커스 대상이 아니다.
  const order = [];
  for (let i = 0; i < 8; i += 1) {
    await page.keyboard.press('Tab');
    order.push(await page.evaluate(() => {
      const el = document.activeElement;
      return {
        className: el?.className ?? '',
        ariaPressed: el?.getAttribute?.('aria-pressed') ?? null,
        href: el?.getAttribute?.('href') ?? null,
      };
    }));
  }
  const firstSix = order.slice(0, 6).map((item) => item.className === 'skip-link' ? 'skip-link' : item.href);
  expect.soft(firstSix, '숨김 조작 제외 Tab 순서').toEqual(['skip-link', RESUME, GITHUB, '#top', '#about', '#areas']);
  expect.soft(order.some((item) => item.className.includes('motion-toggle') || item.ariaPressed !== null), '조작 Tab 진입 없음').toBe(false);
  console.log(`(a) ${width}x${height} art=${JSON.stringify(info.artBox)} buttons=${info.buttons.length} tab=${firstSix.join('>')}`);
  await context.close();
});

// 사례 (b) 공통: stylesheet 지문 하나·Git 게시 바이트·구 참조 없음.
test('(b) stylesheet는 site.<12hex>.css 하나이고 지문이 게시 바이트와 같으며 V1·V2 자산 참조가 없다', async ({ page, request, baseURL }) => {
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
  expect.soft(href, 'V1 CSS와 다름').not.toBe(`./${V1_CSS}`);
  expect.soft(href, 'V2 CSS와 다름').not.toBe(`./${V2_CSS}`);

  const cssResponse = await request.get(new URL(href, `${baseURL}/`).href);
  expect.soft(cssResponse.status(), 'stylesheet 응답').toBe(200);
  const served = await cssResponse.body();
  const fp = sha256(served).slice(0, 12);
  expect.soft(match?.[1], '응답 CSS LF SHA-256 앞 12자리').toBe(fp);
  expect.soft(received, '브라우저 stylesheet 요청 하나').toEqual([`200 /site.${match?.[1]}.css`]);

  // 작업 트리 원본도 LF이며, 커밋된 경우 Git blob 바이트와도 같아야 한다.
  const file = `docs/site.${match?.[1]}.css`;
  const worktree = readFileSync(resolve(ROOT, file));
  expect.soft(worktree.includes(Buffer.from('\r')), '게시 파일 CR 없음').toBe(false);
  expect.soft(sha256(worktree).slice(0, 12), '작업 트리 LF 지문').toBe(match?.[1]);
  try {
    const blob = execFileSync('git', ['cat-file', 'blob', `HEAD:${file}`], { cwd: ROOT });
    expect.soft(sha256(blob).slice(0, 12), '커밋 Git blob 지문').toBe(match?.[1]);
  } catch {
    console.log(`(b) ${file} 미커밋: 작업 트리 LF 바이트로 판정`);
  }

  const html = await (await request.get('/')).text();
  for (const legacy of ['site.css', 'broadcast-controls.webp', V1_CSS, V2_CSS, 'assets/hero-optics.svg']) {
    expect.soft(html, `V3 HTML의 구 참조 ${legacy}`).not.toContain(legacy);
    expect.soft(served.toString('utf8'), `V3 CSS의 구 참조 ${legacy}`).not.toContain(legacy);
  }
  expect.soft(served.toString('utf8').match(/url\(\s*["']?([^"')]+)/g) ?? [], 'V3 CSS url() 참조').toEqual([]);
  console.log(`(b) ${viewportKey(page)} stylesheet=./site.${match?.[1]}.css sha256=${fp} bytes=${served.length}`);
});

// 사례 (c) 공통: 인계 토큰·바뀐 문구·레이아웃 상자 ±2 CSS px.
// 사례 (c) 공통: 정적 단계 검사는 모듈 실행 전 상태를 고정하기 위해 NOJS context로 잰다(T008 모듈 도입 뒤에도 정적 계약 보존).
test('(c) 인계본 토큰·바뀐 문구(출처 ID)와 art·copy·CTA 상자가 ±2 CSS px 안이다', async ({ browser, baseURL }, testInfo) => {
  const context = await createTestContext(browser, testInfo, { mode: 'nojs', baseURL });
  const page = await context.newPage();
  await page.goto('/');
  const key = viewportKey(page);
  const layout = LAYOUT[key];
  const typography = TYPOGRAPHY[key];
  expect(layout, `viewport ${key}`).toBeTruthy();

  const boxes = await page.evaluate(() => {
    const box = (selector) => {
      const el = document.querySelector(selector);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return [r.x, r.y, r.width, r.height];
    };
    return {
      scrollY: window.scrollY,
      art: box('#top .art'),
      copy: box('#top .hero-copy'),
      resume: box(`#top a[href="https://seoyoung-like.github.io/blueseo-resume/"]`),
      github: box(`#top a[href="https://github.com/SeoYoung-like"]`),
    };
  });
  expect.soft(boxes.scrollY, '첫 화면 scrollY').toBe(0);
  for (const name of ['art', 'copy', 'resume', 'github']) {
    expect.soft(boxes[name], `${key} ${name} 상자 존재`).not.toBeNull();
    if (boxes[name] && layout[name]) {
      layout[name].forEach((expected, i) => {
        expect.soft(Math.abs(boxes[name][i] - expected), `${key} ${name}[${i}] ${boxes[name][i]} ≈ ${expected}`).toBeLessThanOrEqual(2);
      });
    }
  }

  for (const [role, selector] of Object.entries(SELECTORS)) {
    const [size, weight, lineHeight, letterSpacing] = typography[role];
    const matches = page.locator(selector);
    const count = await matches.count();
    expect.soft(count, `${key} ${selector} 요소 수`).toBeGreaterThan(0);
    for (let i = 0; i < count; i += 1) {
      const style = await matches.nth(i).evaluate((el) => {
        const s = getComputedStyle(el);
        return {
          fontSize: s.fontSize,
          fontWeight: s.fontWeight,
          lineHeight: s.lineHeight,
          letterSpacing: s.letterSpacing,
          color: s.color,
          fontFamily: s.fontFamily,
        };
      });
      const label = `${key} ${role}[${i}]`;
      near(style.fontSize, size, `${label} font-size`);
      expect.soft(Number(style.fontWeight), `${label} font-weight ${style.fontWeight}`).toBe(weight);
      near(style.lineHeight, lineHeight, `${label} line-height`);
      near(style.letterSpacing, letterSpacing, `${label} letter-spacing`);
    }
  }

  const tokens = await page.evaluate(() => {
    const style = (selector) => {
      const el = document.querySelector(selector);
      if (!el) return null;
      const s = getComputedStyle(el);
      return {
        color: s.color,
        background: s.backgroundColor,
        borderTopColor: s.borderTopColor,
        borderTopWidth: s.borderTopWidth,
        borderBottomColor: s.borderBottomColor,
        borderBottomWidth: s.borderBottomWidth,
        borderLeftColor: s.borderLeftColor,
        radius: s.borderTopLeftRadius,
        fontFamily: s.fontFamily,
      };
    };
    return {
      body: style('body'),
      hero: style('#top'),
      title: style('.hero h1'),
      role: style('.hero-role'),
      heroLead: style('.hero-intro p:first-child'),
      heroText: style('.hero-intro p:last-child'),
      primary: style('.button-primary'),
      secondary: style('.button-secondary'),
      panel: style('.panel'),
      panelTitle: style('.panel h2'),
      panelText: style('.about-intro > p:last-child'),
      aboutLead: style('.about-intro .lead'),
      workflow: style('.workflow'),
      step: style('.workflow-list .step'),
      focusVar: getComputedStyle(document.body).getPropertyValue('--focus').trim(),
      fontFaces: [...document.styleSheets].flatMap((sheet) => {
        try { return [...sheet.cssRules].filter((rule) => rule instanceof CSSFontFaceRule).map((rule) => rule.cssText); } catch { return []; }
      }),
      steps: [...document.querySelectorAll('.workflow-list .step')].map((el) => ({ text: el.textContent.trim(), hidden: el.getAttribute('aria-hidden') })),
      toggle: (() => {
        const el = document.querySelector('button[aria-pressed]');
        return el ? { label: el.getAttribute('aria-label'), title: el.getAttribute('title'), pressed: el.getAttribute('aria-pressed'), hidden: el.hasAttribute('hidden') } : null;
      })(),
      chipText: document.querySelector('#top .art')?.textContent.replace(/\s+/g, ' ').trim() ?? null,
      themeColor: document.querySelector('meta[name="theme-color"]')?.getAttribute('content') ?? null,
    };
  });

  expect.soft(tokens.body?.background, '본문 배경 #fff').toBe('rgb(255, 255, 255)');
  expect.soft(tokens.body?.color, '본문 글자 #0d2354').toBe('rgb(13, 35, 84)');
  expect.soft(tokens.body?.fontFamily.split(',')[0].trim(), '본문 글꼴').toBe('"Noto Sans KR"');
  expect.soft(tokens.hero?.background, 'Hero 배경 #f2f6ff').toBe('rgb(242, 246, 255)');
  expect.soft(tokens.hero?.borderBottomColor, 'Hero 아래 선 #bccae1').toBe('rgb(188, 202, 225)');
  expect.soft(tokens.hero?.borderBottomWidth, 'Hero 아래 선 폭').toBe('1px');
  expect.soft(tokens.title?.fontFamily.startsWith('Arial'), '제목 글꼴 Arial').toBe(true);
  expect.soft(tokens.role?.color, '역할 강조색 #153fdc').toBe('rgb(21, 63, 220)');
  expect.soft(tokens.role?.fontFamily.startsWith('Consolas'), '역할 글꼴 Consolas').toBe(true);
  expect.soft(tokens.heroLead?.color, 'Hero 첫 소개 #0d2354').toBe('rgb(13, 35, 84)');
  expect.soft(tokens.heroText?.color, 'Hero 보조 소개 #203249').toBe('rgb(32, 50, 73)');
  expect.soft(tokens.primary?.background, 'Resume 배경 #153fdc').toBe('rgb(21, 63, 220)');
  expect.soft(tokens.primary?.color, 'Resume 글자 #fff').toBe('rgb(255, 255, 255)');
  expect.soft(tokens.primary?.radius, 'Resume 반경 4px').toBe('4px');
  expect.soft(tokens.primary?.fontFamily.startsWith('Arial'), '버튼 글꼴 Arial').toBe(true);
  expect.soft(tokens.secondary?.background, 'GitHub 배경 #f2f6ff').toBe('rgb(242, 246, 255)');
  expect.soft(tokens.secondary?.color, 'GitHub 글자 #0d2354').toBe('rgb(13, 35, 84)');
  expect.soft(tokens.secondary?.borderTopColor, 'GitHub 테두리 #315aca').toBe('rgb(49, 90, 202)');
  expect.soft(tokens.secondary?.radius, 'GitHub 반경 4px').toBe('4px');
  expect.soft(tokens.panel?.background, '패널 배경 없음').toBe('rgba(0, 0, 0, 0)');
  expect.soft(tokens.panel?.borderTopWidth, '패널 외곽 없음').toBe('0px');
  expect.soft(tokens.panel?.radius, '패널 반경 없음').toBe('0px');
  expect.soft(tokens.panelTitle?.color, '하단 h2 #07172e').toBe('rgb(7, 23, 46)');
  expect.soft(tokens.panelTitle?.fontFamily.startsWith('Arial'), '하단 h2 글꼴').toBe(true);
  expect.soft(tokens.panelText?.color, '하단 보조 글자 #192b43').toBe('rgb(25, 43, 67)');
  expect.soft(tokens.aboutLead?.color, 'About lead #07172e').toBe('rgb(7, 23, 46)');
  expect.soft(tokens.workflow?.background, '워크플로 배경 #eef4ff').toBe('rgb(238, 244, 255)');
  expect.soft(tokens.workflow?.borderLeftColor, '워크플로 왼쪽 선 #0536bc').toBe('rgb(5, 54, 188)');
  expect.soft(tokens.step?.background, '단계 번호 면 #0536bc').toBe('rgb(5, 54, 188)');
  expect.soft(tokens.step?.color, '단계 번호 글자 #fff').toBe('rgb(255, 255, 255)');
  expect.soft(tokens.focusVar, '포커스 토큰 #a43500').toBe('#a43500');
  expect.soft(tokens.fontFaces, '@font-face 없음').toEqual([]);

  // 바뀐 문구: C-18(단계 번호), C-30/C-31(조작), C-32(칩 장식), C-34(theme-color). V2 수용 문구 44조각은 brand-layout (a)가 검사한다.
  expect.soft(tokens.steps, 'C-18 단계 번호 01~06').toEqual([
    { text: '01', hidden: 'true' }, { text: '02', hidden: 'true' }, { text: '03', hidden: 'true' },
    { text: '04', hidden: 'true' }, { text: '05', hidden: 'true' }, { text: '06', hidden: 'true' },
  ]);
  expect.soft(tokens.toggle, 'C-30/C-31 조작 문구·상태').toEqual({
    label: '배경 움직임 정지', title: '움직임 정지', pressed: 'false', hidden: true,
  });
  expect.soft(tokens.chipText, 'C-32 칩 장식 라벨').toContain('CORE');
  expect.soft(tokens.chipText, 'C-32 칩 장식 라벨').toContain('BUS');
  expect.soft(tokens.chipText, 'C-32 칩 장식 라벨').toContain('I/O');
  expect.soft(tokens.themeColor, 'C-34 theme-color').toBe('#f2f6ff');
  console.log(`(c) ${key} boxes=${JSON.stringify({ art: boxes.art, copy: boxes.copy, resume: boxes.resume, github: boxes.github })}`);
  await context.close();
});

// 사례 (d) 공통 특성화: 첫 화면 문구·두 링크 경계·중심점·44×44.
test('(d) 특성화: 첫 화면 문구와 두 링크가 화면 안·중심점 판정·44×44을 지킨다', async ({ page }) => {
  await page.goto('/');
  const { width, height } = page.viewportSize();
  expect.soft(await page.evaluate(() => window.scrollY), '첫 화면 scrollY').toBe(0);
  const inside = (box) => box.x >= 0 && box.y >= 0 && box.x + box.width <= width + 0.01 && box.y + box.height <= height + 0.01;
  const hero = page.locator(HERO);
  const targets = {
    h1: hero.locator('h1'),
    role: hero.locator('.hero-role'),
    intro: hero.locator('.hero-intro'),
    resume: hero.locator(`a[href="${RESUME}"]`),
    github: hero.locator(`a[href="${GITHUB}"]`),
  };
  for (const [name, target] of Object.entries(targets)) {
    await expect.soft(target, `${name} 요소 수`).toHaveCount(1);
    await expect.soft(target, `${name} 표시`).toBeVisible();
    const box = await target.evaluate((el) => el.getBoundingClientRect().toJSON());
    expect.soft(inside(box), `${name} 첫 화면 안 ${JSON.stringify(box)}`).toBe(true);
  }
  for (const url of [RESUME, GITHUB]) {
    const link = hero.locator(`a[href="${url}"]`);
    const box = await link.evaluate((el) => el.getBoundingClientRect().toJSON());
    expect.soft(box.width, `${url} 폭`).toBeGreaterThanOrEqual(44);
    expect.soft(box.height, `${url} 높이`).toBeGreaterThanOrEqual(44);
    const hit = await link.evaluate((el) => {
      const b = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2));
    });
    expect.soft(hit, `${url} 중심점`).toBe(true);
  }
  expect.soft(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), '가로 넘침').toBe(0);
});

// 사례 (e) 공통 특성화: 일곱 확대 조건 넘침 0(칩 장식 포함).
test('(e) 특성화: 일곱 확대·화면 조건에서 문서 가로 넘침이 0이다(칩 포함)', async ({ page }) => {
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

// 사례 (f) 공통 특성화: FR-003 금지 항목·주소 규칙·버튼은 이름 있는 숨김 조작만.
test('(f) 특성화: 금지 항목·주소 규칙을 지키고 버튼은 이름·상태가 있는 숨김 조작만 허용한다', async ({ browser, baseURL, request }, testInfo) => {
  const context = await createTestContext(browser, testInfo, { mode: 'nojs', baseURL });
  const page = await context.newPage();
  await page.goto('/');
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
      className: el.className,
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
  const allowedAbsolute = new Set([RESUME, GITHUB, 'https://seoyoung-like.github.io/homepage/']);
  const shareImage = /^https:\/\/seoyoung-like\.github\.io\/homepage\/assets\/og-image\.[0-9a-f]{12}\.png$/;
  for (const anchor of data.anchors) {
    if (/^https?:\/\//i.test(anchor)) expect.soft(allowedAbsolute.has(anchor), `허용 밖 외부 앵커 ${anchor}`).toBe(true);
    else expect.soft(allowedAnchors.has(anchor), `허용 밖 앵커 ${anchor}`).toBe(true);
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
  expect.soft(buttonNames, '숨김 조작은 접근성 트리 버튼에 없음').toEqual([]);
  expect.soft(data.buttons.length <= 2, '허용 버튼 최대 2개(음악·움직임)').toBe(true);
  for (const button of data.buttons) {
    expect.soft(button.hidden && !button.visible, '조작 숨김 상태').toBe(true);
    if (button.className === 'sound-toggle') continue;
    expect.soft(button.ariaPressed, '조작 aria-pressed').toBe('false');
    expect.soft(button.ariaLabel, '조작 이름').toBe('배경 움직임 정지');
    expect.soft(button.beforeNav, '조작 DOM 위치').toBe(true);
  }
  expect.soft(data.disabled, '비활성 CTA').toBe(0);

  const html = await (await request.get('/')).text();
  for (const match of html.matchAll(/\b(href|src|srcset|content)="([^"]*)"/g)) {
    const [, attr, value] = match;
    expect.soft(/(?:^|\s)(?:javascript|data|vbscript|file):/i.test(value), `${attr} 위험 스킴 ${value}`).toBe(false);
    if (/^[a-z][a-z0-9+.-]*:/i.test(value) || value.includes('://')) {
      expect.soft(/^https:\/\//i.test(value) && (allowedAbsolute.has(value) || shareImage.test(value)), `원문 ${attr} 주소 ${value}`).toBe(true);
    }
  }
  await context.close();
});

// 사례 (g) NOJS + 주입: 정적 칩 위 대비·포커스 선·강제 색상·F2 기록.
async function textBoxesAll(page) {
  return page.evaluate(() => {
    const boxes = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      const element = node.parentElement;
      const text = node.textContent.trim();
      if (!text || !element) continue;
      if (element.closest('.art, svg, .sr-only, .skip-link, script, style, [hidden]')) continue;
      if (!element.checkVisibility({ visibilityProperty: true })) continue;
      const own = element.getBoundingClientRect();
      if (own.width <= 1 || own.height <= 1) continue;
      const style = getComputedStyle(element);
      if (rgbaCheck(style.color) === 0) continue;
      const size = parseFloat(style.fontSize);
      const large = size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700);
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const r of range.getClientRects()) {
        if (r.width <= 1 || r.height <= 1) continue;
        boxes.push({
          text,
          color: style.color,
          large,
          left: r.left + window.scrollX,
          top: r.top + window.scrollY,
          right: r.right + window.scrollX,
          bottom: r.bottom + window.scrollY,
        });
      }
    }
    return boxes;
    function rgbaCheck(css) {
      const parts = (css.match(/[\d.]+/g) ?? []).map(Number);
      return parts[3] ?? 1;
    }
  });
}

async function injectProbeStyle(page, css) {
  await page.evaluate((value) => {
    let style = document.getElementById('__probe_style');
    if (!style) {
      style = document.createElement('style');
      style.id = '__probe_style';
      document.head.appendChild(style);
    }
    style.textContent = value;
  }, css);
}
async function removeProbeStyle(page) {
  await page.evaluate(() => document.getElementById('__probe_style')?.remove());
}

async function expectStaticTextContrast(page, state) {
  const boxes = await textBoxesAll(page);
  const texts = boxes.map((box) => box.text).join(' ');
  for (const word of ['BlueSEO', 'AI-Native Developer', 'WebCrawling', 'Resume', 'GitHub']) {
    expect.soft(texts, `${state} 측정 대상에 "${word}"`).toContain(word);
  }
  await injectProbeStyle(page, 'body, body *:not(svg):not(svg *) { color: transparent !important; -webkit-text-fill-color: transparent !important; text-shadow: none !important; }');
  const png = (await page.screenshot({ fullPage: true, scale: 'css', animations: 'disabled' })).toString('base64');
  await removeProbeStyle(page);
  const behind = await page.evaluate(async ({ boxes, png }) => {
    const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob());
    const canvas = new OffscreenCanvas(image.width, image.height);
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0);
    return boxes.map(({ left, top, right, bottom }) => {
      const x = Math.max(0, Math.floor(left));
      const y = Math.max(0, Math.floor(top));
      const w = Math.max(1, Math.min(image.width - x, Math.ceil(right) - x));
      const h = Math.max(1, Math.min(image.height - y, Math.ceil(bottom) - y));
      const { data } = context.getImageData(x, y, w, h);
      const colors = new Set();
      for (let i = 0; i < data.length; i += 4) colors.add((data[i] << 16) | (data[i + 1] << 8) | data[i + 2]);
      return [...colors];
    });
  }, { boxes, png });
  let lowest = Infinity;
  let lowestText = '';
  const measured = boxes.map((box, i) => {
    const { rgb, alpha } = rgba(box.color);
    expect.soft(alpha, `${state} "${box.text}" 불투명 글자색`).toBe(1);
    const ratio = Math.min(...behind[i].map((n) => contrast(rgb, [n >> 16, (n >> 8) & 255, n & 255])));
    const minimum = box.large ? 3 : 4.5;
    if (ratio < lowest) { lowest = ratio; lowestText = box.text; }
    expect.soft(ratio, `${state} "${box.text.slice(0, 24)}" 대비 ${ratio.toFixed(2)}/${minimum}`).toBeGreaterThanOrEqual(minimum);
    return { text: box.text.slice(0, 12), ratio, minimum };
  });
  console.log(`STATIC_CONTRAST ${state} boxes=${measured.length} lowest=${lowest.toFixed(3)} "${lowestText.slice(0, 20)}"`);
  return { lowest, count: measured.length };
}

// 한 요소의 글자만 검정으로 그려, 칠해진 가장 왼쪽 자리(CSS px)를 찾는다.
async function paintedLeft(page, selector) {
  await injectProbeStyle(page, `
    * { color: transparent !important; background: none !important; border-color: transparent !important; box-shadow: none !important; }
    *::before, *::after, svg { visibility: hidden !important; }
    html { background: #fff !important; }
    ${selector} { color: #000 !important; }
  `);
  const box = await page.locator(selector).evaluate((element) => element.getBoundingClientRect().toJSON());
  const clip = { x: Math.max(0, Math.floor(box.left) - 20), y: Math.floor(box.top), width: 120, height: Math.ceil(box.height) };
  const png = (await page.screenshot({ clip, animations: 'disabled' })).toString('base64');
  await removeProbeStyle(page);
  const left = await page.evaluate(async ([source, width]) => {
    const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${source}`)).blob());
    const context = new OffscreenCanvas(image.width, image.height).getContext('2d');
    context.drawImage(image, 0, 0);
    const { data } = context.getImageData(0, 0, image.width, image.height);
    for (let x = 0; x < image.width; x += 1) {
      for (let y = 0; y < image.height; y += 1) if (data[(y * image.width + x) * 4] < 128) return x * (width / image.width);
    }
    return null;
  }, [png, clip.width]);
  expect(left, `${selector} 글자가 그려짐`).not.toBeNull();
  return clip.x + left;
}

async function focusedState(page) {
  return page.evaluate(() => {
    const el = document.activeElement;
    const s = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return {
      className: el.className,
      href: el.getAttribute('href'),
      focusVisible: el.matches(':focus-visible'),
      outlineStyle: s.outlineStyle,
      outlineWidth: parseFloat(s.outlineWidth),
      outlineColor: s.outlineColor,
      outlineOffset: parseFloat(s.outlineOffset),
      box: { left: r.left, top: r.top, right: r.right, bottom: r.bottom },
    };
  });
}

async function paintedRing(page) {
  const shotWith = async (color) => {
    await injectProbeStyle(page, `:focus-visible { outline-color: ${color} !important; }`);
    const png = (await page.screenshot({ scale: 'css', animations: 'disabled' })).toString('base64');
    await removeProbeStyle(page);
    return png;
  };
  const sources = [await shotWith('transparent'), await shotWith('#000'), await shotWith('#fff')];
  return page.evaluate(async (pngs) => {
    const [bare, black, white] = await Promise.all(pngs.map(async (png) => {
      const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob());
      const context = new OffscreenCanvas(image.width, image.height).getContext('2d');
      context.drawImage(image, 0, 0);
      return context.getImageData(0, 0, image.width, image.height);
    }));
    const ring = { count: 0, left: Infinity, top: Infinity, right: -1, bottom: -1 };
    const behind = new Set();
    for (let i = 0; i < bare.data.length; i += 4) {
      const delta = Math.max(...[0, 1, 2].map((c) => Math.abs(black.data[i + c] - white.data[i + c])));
      if (delta <= 16) continue;
      const x = (i / 4) % bare.width;
      const y = Math.floor(i / 4 / bare.width);
      ring.count += 1;
      ring.left = Math.min(ring.left, x);
      ring.top = Math.min(ring.top, y);
      ring.right = Math.max(ring.right, x);
      ring.bottom = Math.max(ring.bottom, y);
      behind.add((bare.data[i] << 16) | (bare.data[i + 1] << 8) | bare.data[i + 2]);
    }
    return { ...ring, behind: [...behind] };
  }, sources);
}

test('(g) 정적 칩 위 대비·포커스 선 3:1·강제 색상 가시/숨김·넘침 0과 F2 기록 (NOJS/주입)', async ({ browser, baseURL }, testInfo) => {
  const nojs = await createTestContext(browser, testInfo, { mode: 'nojs', baseURL });
  const page = await nojs.newPage();
  await page.goto('/');
  const key = viewportKey(page);
  const art = page.locator('#top .art');
  expect.soft(await art.count(), '정적 칩 .art').toBe(1);
  expect.soft(await art.isVisible().catch(() => false), '정적 칩 표시').toBe(true);
  const transforms = await page.locator('#top .art svg[data-cue="split"]').evaluateAll((els) => els.map((el) => getComputedStyle(el).transform));
  for (const transform of transforms) {
    expect.soft(transform === 'none' || transform === 'matrix(1, 0, 0, 1, 0, 0)', `정적 자세 ${transform}`).toBe(true);
  }
  expect.soft(await page.evaluate(() => document.getAnimations().length), 'NOJS 애니메이션 0').toBe(0);
  await expectStaticTextContrast(page, `정적칩 ${key}`);

  // 포커스 선: 건너뛰기·Resume·GitHub (조작 숨김 상태).
  const targets = [
    { name: 'skip', expected: 'skip-link', key: 'className' },
    { name: 'Resume', expected: RESUME, key: 'href' },
    { name: 'GitHub', expected: GITHUB, key: 'href' },
  ];
  await page.goto('/');
  for (const target of targets) {
    await page.keyboard.press('Tab');
    const state = await focusedState(page);
    expect.soft(state[target.key], `${target.name} 포커스`).toBe(target.expected);
    expect.soft(state.focusVisible, `${target.name} :focus-visible`).toBe(true);
    expect.soft(state.outlineStyle, `${target.name} outline-style`).toBe('solid');
    expect.soft(state.outlineWidth, `${target.name} outline-width`).toBeGreaterThanOrEqual(2);
    expect.soft(state.outlineColor, `${target.name} outline 색 #a43500`).toBe('rgb(164, 53, 0)');
    expect.soft(state.outlineOffset, `${target.name} outline-offset`).toBe(4);
    const { rgb, alpha } = rgba(state.outlineColor);
    expect.soft(alpha, `${target.name} outline 불투명`).toBe(1);
    const ring = await paintedRing(page);
    expect.soft(ring.count, `${target.name} 칠해진 outline 픽셀`).toBeGreaterThan(0);
    expect.soft(ring.left <= state.box.left + 8 && ring.top <= state.box.top + 8 && ring.right >= state.box.right - 8 && ring.bottom >= state.box.bottom - 8,
      `${target.name} outline 둘레`).toBe(true);
    const lowest = Math.min(...ring.behind.map((n) => contrast(rgb, [n >> 16, (n >> 8) & 255, n & 255])));
    expect.soft(lowest, `${target.name} outline 인접 배경 대비 ${lowest.toFixed(2)}`).toBeGreaterThanOrEqual(3);
    console.log(`FOCUS_STATIC ${key} ${target.name} ring=${ring.count}px lowest=${lowest.toFixed(3)}`);
  }

  // 강제 색상: 칩·조작 숨김, 원고·링크·건너뛰기·포커스 표시 가시, 비율 판정 없음.
  const forced = await createTestContext(browser, testInfo, { mode: 'motion', baseURL, media: { forcedColors: 'active' } });
  const forcedPage = await forced.newPage();
  await forcedPage.goto('/');
  expect.soft(await forcedPage.evaluate(() => matchMedia('(forced-colors: active)').matches), 'forced-colors 활성').toBe(true);
  const forcedState = await forcedPage.evaluate(() => {
    const style = (selector) => {
      const el = document.querySelector(selector);
      if (!el) return null;
      const s = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return {
        display: s.display,
        color: s.color,
        background: s.backgroundColor,
        borderColor: s.borderTopColor,
        outlineColor: s.outlineColor,
        outlineStyle: s.outlineStyle,
        outlineWidth: parseFloat(s.outlineWidth),
        visible: el.checkVisibility({ visibilityProperty: true }),
        box: { x: r.x, y: r.y, width: r.width, height: r.height },
      };
    };
    return {
      artCount: document.querySelectorAll('#top .art').length,
      art: style('#top .art'),
      toggleCount: document.querySelectorAll('button[aria-pressed]').length,
      toggle: style('button[aria-pressed]'),
      body: style('body'),
      hero: style('#top'),
      h1: style('#top h1'),
      role: style('.hero-role'),
      intro: style('.hero-intro p:last-child'),
      resume: style(`#top a[href="https://seoyoung-like.github.io/blueseo-resume/"]`),
      github: style(`#top a[href="https://github.com/SeoYoung-like"]`),
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
    };
  });
  expect.soft(forcedState.artCount, '강제 색상 칩 존재').toBe(1);
  expect.soft(forcedState.art?.display, '강제 색상 칩 숨김').toBe('none');
  expect.soft(forcedState.toggleCount, '강제 색상 조작 존재').toBe(1);
  expect.soft(forcedState.toggle?.display, '강제 색상 조작 숨김').toBe('none');
  expect.soft(forcedState.overflow, '강제 색상 가로 넘침').toBe(0);
  for (const name of ['h1', 'role', 'intro', 'resume', 'github']) {
    const item = forcedState[name];
    expect.soft(item?.visible, `강제 색상 ${name} 가시`).toBe(true);
    const fg = rgba(item.color);
    const ownBg = rgba(item.background);
    const parentBg = name === 'resume' || name === 'github' ? ownBg : rgba(forcedState.hero.background);
    const bg = ownBg.alpha > 0 ? ownBg : parentBg.alpha > 0 ? parentBg : rgba(forcedState.body.background);
    expect.soft(fg.alpha, `강제 색상 ${name} 글자색 비투명`).toBeGreaterThan(0);
    expect.soft(bg.alpha, `강제 색상 ${name} 배경색 비투명`).toBeGreaterThan(0);
    expect.soft(fg.rgb.join(',') !== bg.rgb.join(','), `강제 색상 ${name} 글자·배경 구분`).toBe(true);
  }
  for (const name of ['resume', 'github']) {
    const item = forcedState[name];
    expect.soft(item.box.width, `강제 색상 ${name} 폭`).toBeGreaterThanOrEqual(44);
    expect.soft(item.box.height, `강제 색상 ${name} 높이`).toBeGreaterThanOrEqual(44);
    expect.soft(item.box.x >= 0 && item.box.y >= 0 && item.box.x + item.box.width <= forcedState.innerWidth + 0.01 && item.box.y + item.box.height <= forcedState.innerHeight + 0.01,
      `강제 색상 ${name} 첫 화면 안`).toBe(true);
  }
  await forcedPage.keyboard.press('Tab');
  const forcedFocus = await focusedState(forcedPage);
  expect.soft(forcedFocus.className, '강제 색상 skip 포커스').toBe('skip-link');
  expect.soft(forcedFocus.focusVisible, '강제 색상 skip :focus-visible').toBe(true);
  expect.soft(forcedFocus.outlineStyle, '강제 색상 포커스 outline-style').toBe('solid');
  expect.soft(forcedFocus.outlineWidth, '강제 색상 포커스 outline-width').toBeGreaterThanOrEqual(2);
  const forcedOutline = rgba(forcedFocus.outlineColor);
  expect.soft(forcedOutline.alpha, '강제 색상 포커스 outline 비투명').toBeGreaterThan(0);
  const skipStyle = await forcedPage.locator('a.skip-link').evaluate((el) => {
    const s = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return { color: s.color, background: s.backgroundColor, top: r.top, visible: el.checkVisibility({ visibilityProperty: true }) };
  });
  expect.soft(skipStyle.visible, '강제 색상 skip 가시').toBe(true);
  expect.soft(skipStyle.top >= 0, '강제 색상 skip 화면 안').toBe(true);
  expect.soft(rgba(skipStyle.color).alpha > 0 && rgba(skipStyle.background).alpha > 0, '강제 색상 skip 색 비투명').toBe(true);
  expect.soft(rgba(skipStyle.color).rgb.join(',') !== rgba(skipStyle.background).rgb.join(','), '강제 색상 skip 글자·배경 구분').toBe(true);
  console.log(`FORCED_COLORS ${key} h1=${forcedState.h1.color}/${forcedState.h1.background} resume=${forcedState.resume.color}/${forcedState.resume.background} focus=${forcedFocus.outlineColor}/${forcedFocus.outlineWidth}px skip=${skipStyle.color}/${skipStyle.background}`);

  // F2 모듈 실패: T006 정적 단계에는 모듈이 없으므로 실행을 가장하지 않고 T011로 기록한다. 모듈이 생기면 같은 정적 합성 검사를 수행한다.
  const moduleCount = await page.evaluate(() => document.querySelectorAll('script[type="module"]').length);
  if (moduleCount === 0) {
    console.log('(g) F2 module failure deferred to T011: no module script at static stage (static JS-disabled contrast measured)');
  } else {
    const f2 = await createTestContext(browser, testInfo, { mode: 'motion', baseURL });
    const f2page = await f2.newPage();
    await f2page.route(/\/assets\/v3\/motion\.[0-9a-f]{12}\.js$/, (route) => route.abort());
    await f2page.goto('/');
    await f2page.waitForTimeout(150);
    expect.soft(await f2page.evaluate(() => document.documentElement.getAttribute('data-bg')), 'F2 data-bg 속성 없음').toBeNull();
    expect.soft(await f2page.locator('#top .art').count(), 'F2 정적 칩 존재').toBe(1);
    const f2Transforms = await f2page.locator('#top .art svg[data-cue="split"]').evaluateAll((els) => els.map((el) => getComputedStyle(el).transform));
    for (const transform of f2Transforms) {
      expect.soft(transform === 'none' || transform === 'matrix(1, 0, 0, 1, 0, 0)', `F2 정적 자세 ${transform}`).toBe(true);
    }
    await expectStaticTextContrast(f2page, `F2 ${key}`);
    await f2.close();
  }
  await forced.close();
  await nojs.close();
});

// 사례 (h) 공통: 접근성 트리 — 칩 장식·미세 표기 미노출, 랜드마크·제목·링크 이름.
test('(h) 접근성 트리: 칩 장식·미세 표기·숨김 조작이 없고 랜드마크·제목 계층·링크 이름이 인계와 같다', async ({ browser, baseURL }, testInfo) => {
  const context = await createTestContext(browser, testInfo, { mode: 'nojs', baseURL });
  const page = await context.newPage();
  await page.goto('/');
  const client = await page.context().newCDPSession(page);
  const { nodes } = await client.send('Accessibility.getFullAXTree');
  await client.detach();
  const live = nodes.filter((node) => !node.ignored);
  const roles = live.map((node) => node.role?.value);
  const names = live.map((node) => (node.name?.value ?? '').trim()).filter(Boolean);
  const landmarks = live.filter((node) => ['main', 'contentinfo', 'navigation'].includes(node.role?.value)).map((node) => [node.role.value, (node.name?.value ?? '').trim()]);
  const headings = live.filter((node) => node.role?.value === 'heading').map((node) => [node.name?.value ?? '', node.properties?.find((p) => p.name === 'level')?.value?.value ?? null]);
  const links = live.filter((node) => node.role?.value === 'link').map((node) => (node.name?.value ?? '').trim());
  const buttons = live.filter((node) => node.role?.value === 'button').map((node) => (node.name?.value ?? '').trim());
  const decorative = names.filter((name) => /CORE|BUS|I\/O|256 × 256|03 \/ 03|배경 움직임 정지|움직임 정지|움직임 재생/.test(name));

  expect.soft(landmarks.filter(([role]) => role === 'main').length, 'main 랜드마크').toBe(1);
  expect.soft(landmarks.filter(([role]) => role === 'contentinfo').length, 'contentinfo 랜드마크').toBe(1);
  expect.soft(landmarks.filter(([role]) => role === 'navigation').map(([, name]) => name).sort(), 'nav 이름').toEqual(['공개 링크', '페이지 탐색'].sort());
  expect.soft(headings.find(([, level]) => level === 1), 'h1 BlueSEO').toEqual(['BlueSEO', 1]);
  expect.soft(headings.filter(([, level]) => level === 2).map(([name]) => name), 'h2 순서').toEqual(['About', 'Development Areas']);
  expect.soft(headings.filter(([, level]) => level === 1).length, 'h1 수').toBe(1);
  expect.soft(links.slice().sort(), '링크 이름 전체').toEqual(['About', 'Development Areas', 'GitHub (외부 사이트)', 'Resume (외부 사이트)', '맨 위', '본문으로 건너뛰기'].sort());
  expect.soft(buttons, '숨김 조작 버튼 미노출').toEqual([]);
  expect.soft(decorative, '칩 장식·미세 표기·조작 상태 문구 미노출').toEqual([]);
  expect.soft(roles.filter((role) => ['image', 'graphics-symbol', 'img'].includes(role)).length, '장식 그래픽 역할 미노출').toBe(0);
  expect.soft(await page.locator('#top img').count(), 'Hero img 0').toBe(0);
  const artHidden = await page.locator('#top .art').evaluateAll((els) => els.map((el) => el.getAttribute('aria-hidden')));
  for (const value of artHidden) expect.soft(value, '.art aria-hidden').toBe('true');
  console.log(`(h) landmarks=${JSON.stringify(landmarks)} headings=${headings.length} links=${links.length} buttons=${buttons.length}`);
  await context.close();
});

// 사례 (i) 공통: V2에서 이어 온 메타데이터 문구, V3 공유 이미지(D-22 r4), 첫 탐색 OG/절대 주소 미요청.
test('(i) 메타데이터·V3 OG 이미지 200/PNG/1200×630/≤300,000 B·첫 탐색 OG 미요청', async ({ page, request, baseURL }) => {
  const requests = [];
  const failed = [];
  page.on('request', (r) => requests.push(r.url()));
  page.on('response', (r) => r.status() >= 400 && failed.push(`${r.status()} ${r.url()}`));
  await page.goto('/');
  await page.waitForLoadState('networkidle');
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
    };
  });
  const BASE = 'https://seoyoung-like.github.io/homepage/';
  const TITLE = 'BlueSEO · AI-Native Developer';
  const DESCRIPTION = '웹 크롤링·Python·AI/AX에 특화된 AI-Native Developer BlueSEO입니다. 풀스택·모바일·GUI 앱 개발부터 배포·운영까지 수행합니다.';
  const OG_ALT = '밝은 모눈 배경에 BlueSEO, AI-Native Developer 문구와 세 층으로 나뉜 파란 AI 칩 그림이 있습니다.';
  const OG_FP = 'c04b195e5549';
  const ogPath = `assets/og-image.${OG_FP}.png`;
  expect.soft(head.title, 'C-33 title').toBe(TITLE);
  expect.soft(head.description, 'description 개수').toHaveLength(1);
  expect.soft(head.description[0], 'C-33 description').toBe(DESCRIPTION);
  expect.soft(head.canonical, 'canonical').toEqual([BASE]);
  const expectedOg = {
    type: 'website', siteName: 'BlueSEO', title: TITLE, description: DESCRIPTION, url: BASE,
    locale: 'ko_KR', imageType: 'image/png', imageWidth: '1200', imageHeight: '630', imageAlt: OG_ALT,
  };
  for (const [key, value] of Object.entries(expectedOg)) {
    expect.soft(head.og[key], `og:${key} 개수`).toHaveLength(1);
    expect.soft(head.og[key][0], `og:${key}`).toBe(value);
  }
  expect.soft(head.og.image, 'og:image').toEqual([`${BASE}${ogPath}`]);
  expect.soft(head.twitterCard, 'twitter:card').toEqual(['summary_large_image']);

  const response = await request.get(`/${ogPath}`);
  expect.soft(response.status(), 'OG 이미지 응답').toBe(200);
  expect.soft(response.headers()['content-type'], 'OG 이미지 MIME').toContain('image/png');
  const bytes = await response.body();
  expect.soft(bytes.length, 'OG 이미지 ≤300,000 B').toBeLessThanOrEqual(300_000);
  expect.soft(bytes.subarray(0, 8).toString('hex'), 'PNG 서명').toBe('89504e470d0a1a0a');
  expect.soft(bytes.readUInt32BE(16), 'PNG 너비').toBe(1200);
  expect.soft(bytes.readUInt32BE(20), 'PNG 높이').toBe(630);
  expect.soft(sha256(bytes).slice(0, 12), 'OG 파일명 지문').toBe(OG_FP);

  const shareRequests = requests.filter((url) => url.includes('og-image'));
  const absoluteRequests = requests.filter((url) => new URL(url).hostname !== '127.0.0.1');
  expect.soft(shareRequests, '첫 탐색 OG 이미지 요청').toEqual([]);
  expect.soft(absoluteRequests, '첫 탐색 절대 주소 요청').toEqual([]);
  expect.soft(failed, '첫 탐색 4xx').toEqual([]);
  console.log(`(i) ${viewportKey(page)} og=${ogPath} bytes=${bytes.length} requests=${requests.length} share=${shareRequests.length} absolute=${absoluteRequests.length}`);
});

// 사례 (j) 공통: B-02 .art 존재·판·라벨 구조·직렬화 ≤150,000 B·요소 ≤1,500.
test('(j) B-02: 인라인 칩 .art가 고정 I/O·BUS·CORE 판과 라벨을 갖고 직렬화 ≤150,000 B·요소 ≤1,500이다', async ({ page }) => {
  await page.goto('/');
  const art = page.locator('#top .art');
  const count = await art.count();
  expect.soft(count, '.art 존재').toBe(1);
  if (count === 1) {
    const info = await art.evaluate((el) => {
      const xml = new XMLSerializer().serializeToString(el);
      const bytes = new TextEncoder().encode(xml).length;
      const text = (node) => (node ? node.textContent.replace(/\s+/g, ' ').trim() : '');
      return {
        bytes,
        elements: el.querySelectorAll('*').length,
        svgs: el.querySelectorAll('svg').length,
        split: el.querySelectorAll('svg[data-cue="split"]').length,
        layers: [...el.querySelectorAll('svg[data-cue="split"]')].map((svg) => svg.getAttribute('data-a')),
        viewBoxes: [...el.querySelectorAll('svg')].map((svg) => svg.getAttribute('viewBox')),
        baseText: text(el.querySelector('svg:not([data-cue])')),
        busText: text(el.querySelector('svg[data-a="1"]')),
        coreText: text(el.querySelector('svg[data-a="2"]')),
        canvas: document.querySelectorAll('canvas').length,
        dataFps: document.documentElement.getAttribute('data-fps'),
        dataPeriod: document.documentElement.getAttribute('data-period'),
      };
    });
    console.log(`(j) ${viewportKey(page)} artBytes=${info.bytes} elements=${info.elements} svgs=${info.svgs} split=${info.split}`);
    expect.soft(info.bytes, 'B-02 직렬화 바이트 ≤150,000').toBeLessThanOrEqual(150_000);
    expect.soft(info.elements, '요소 수 ≤1,500').toBeLessThanOrEqual(1_500);
    expect.soft(info.svgs, '인라인 SVG 3개').toBe(3);
    expect.soft(info.split, '이동 판 SVG 2개').toBe(2);
    expect.soft(info.layers.sort(), '이동 판 data-a').toEqual(['1', '2']);
    expect.soft(info.viewBoxes.every((v) => v === '0 0 720 720'), '720×720 좌표계').toBe(true);
    expect.soft(info.baseText, '고정 I/O 판 라벨').toContain('I/O');
    expect.soft(info.baseText, '치수 장식').toContain('03 / 03');
    expect.soft(info.baseText, '치수 장식').toContain('256 × 256');
    expect.soft(info.busText, 'BUS 판 라벨').toContain('BUS');
    expect.soft(info.coreText, 'CORE 판 라벨').toContain('CORE');
    expect.soft(info.canvas, 'canvas 0').toBe(0);
    expect.soft(info.dataFps, 'data-fps 없음').toBeNull();
    expect.soft(info.dataPeriod, 'data-period 없음').toBeNull();
  }
});

// 사례 (l) 공통: 지문 스크립트(CSS 단독) 격리 사본 실행 — 생성·결정성·변경·이전 삭제·V2 2경로/lock 불변.
test('(l) 지문 스크립트(CSS): site.<12hex>.css 생성·HTML 갱신·두 번 동일·원본 변경·이전 V3 CSS 삭제·V2 2경로/lock 불변', async () => {
  const scriptPath = resolve(ROOT, 'scripts/build.mjs');
  const pkg = JSON.parse(readFileSync(resolve(ROOT, 'package.json'), 'utf8'));
  expect.soft(pkg.scripts?.['build'], 'package.json scripts.build').toBe('node scripts/build.mjs');
  expect.soft(existsSync(scriptPath), 'scripts/build.mjs 존재').toBe(true);
  if (!existsSync(scriptPath)) return;

  const legacy = ['.nojekyll', 'brand.png'];
  const temp = mkdtempSync(join(tmpdir(), 'v3-fingerprint-'));
  try {
    mkdirSync(join(temp, 'src'), { recursive: true });
    mkdirSync(join(temp, 'docs'), { recursive: true });
    mkdirSync(join(temp, 'scripts'), { recursive: true });
    cpSync(resolve(ROOT, 'src/site.css'), join(temp, 'src/site.css'));
    if (existsSync(resolve(ROOT, 'src/motion.js'))) cpSync(resolve(ROOT, 'src/motion.js'), join(temp, 'src/motion.js'));
    cpSync(resolve(ROOT, 'docs'), join(temp, 'docs'), { recursive: true });
    cpSync(resolve(ROOT, 'package-lock.json'), join(temp, 'package-lock.json'));
    cpSync(resolve(ROOT, 'package.json'), join(temp, 'package.json'));
    cpSync(scriptPath, join(temp, 'scripts/build.mjs'));
    const legacyBefore = Object.fromEntries(legacy.map((path) => [path, sha256(readFileSync(join(temp, 'docs', path)))]));
    const lockBefore = sha256(readFileSync(join(temp, 'package-lock.json')));
    writeFileSync(join(temp, 'docs/site.aaaaaaaaaaaa.css'), 'stale generated\n');

    const source = readFileSync(join(temp, 'src/site.css'), 'utf8').replaceAll('\r\n', '\n');
    const fp = sha256(Buffer.from(source, 'utf8')).slice(0, 12);
    const run = () => execFileSync(process.execPath, [join(temp, 'scripts/build.mjs')], { cwd: temp, encoding: 'utf8' });

    run();
    const generated = readFileSync(join(temp, `docs/site.${fp}.css`));
    expect.soft(generated.equals(Buffer.from(source, 'utf8')), '생성 CSS = LF 원본').toBe(true);
    expect.soft(generated.includes(Buffer.from('\r')), '생성 CSS CR 없음').toBe(false);
    expect.soft(readFileSync(join(temp, 'docs/index.html'), 'utf8'), 'HTML 참조 갱신').toContain(`href="./site.${fp}.css"`);
    expect.soft(readFileSync(join(temp, 'docs/index.html')).includes(Buffer.from('\r')), 'HTML CR 없음').toBe(false);
    expect.soft(existsSync(join(temp, 'docs/site.aaaaaaaaaaaa.css')), '참조 없는 이전 V3 CSS 삭제').toBe(false);
    for (const path of legacy) {
      expect.soft(existsSync(join(temp, 'docs', path)), `V2 2경로 유지 ${path}`).toBe(true);
      expect.soft(sha256(readFileSync(join(temp, 'docs', path))), `V2 2경로 바이트 불변 ${path}`).toBe(legacyBefore[path]);
    }
    expect.soft(sha256(readFileSync(join(temp, 'package-lock.json'))), 'package-lock 불변').toBe(lockBefore);

    const htmlOnce = readFileSync(join(temp, 'docs/index.html'));
    const cssOnce = readFileSync(join(temp, `docs/site.${fp}.css`));
    run();
    expect.soft(readFileSync(join(temp, 'docs/index.html')).equals(htmlOnce), '두 번 실행 HTML 동일').toBe(true);
    expect.soft(readFileSync(join(temp, `docs/site.${fp}.css`)).equals(cssOnce), '두 번 실행 CSS 동일').toBe(true);

    const changed = `${source}/* fingerprint change probe */\n`;
    writeFileSync(join(temp, 'src/site.css'), changed);
    const fp2 = sha256(Buffer.from(changed, 'utf8')).slice(0, 12);
    expect.soft(fp2, '원본 변경 뒤 새 지문').not.toBe(fp);
    run();
    expect.soft(existsSync(join(temp, `docs/site.${fp}.css`)), '이전 지문 CSS 삭제').toBe(false);
    expect.soft(existsSync(join(temp, `docs/site.${fp2}.css`)), '새 지문 CSS 생성').toBe(true);
    expect.soft(readFileSync(join(temp, `docs/site.${fp2}.css`)).equals(Buffer.from(changed, 'utf8')), '새 CSS = LF 원본').toBe(true);
    expect.soft(readFileSync(join(temp, 'docs/index.html'), 'utf8'), 'HTML 새 참조').toContain(`href="./site.${fp2}.css"`);
    for (const path of legacy) {
      expect.soft(sha256(readFileSync(join(temp, 'docs', path))), `변경 뒤 V2 2경로 불변 ${path}`).toBe(legacyBefore[path]);
    }
    expect.soft(sha256(readFileSync(join(temp, 'package-lock.json'))), '변경 뒤 package-lock 불변').toBe(lockBefore);
    console.log(`(l) fp=${fp} fp2=${fp2} sourceBytes=${Buffer.byteLength(source)}`);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

// 사례 (m) 주입: svh(Safari 15.4·Chrome 108)와 overflow: clip(Safari 16·Chrome 90)을 모르는 브라우저는 그 선언을 버린다.
test('(m) 구형 브라우저: svh·overflow clip을 몰라도 앞 선언으로 같은 배치가 된다', async ({ browser, baseURL }, testInfo) => {
  const measure = async (legacy) => {
    const context = await createTestContext(browser, testInfo, { mode: 'nojs', baseURL });
    try {
      const page = await context.newPage();
      if (legacy) {
        await page.route(/\/site\.[0-9a-f]{12}\.css$/, async (route) => {
          const response = await route.fetch();
          const css = await response.text();
          const old = css.replace(/\b([\d.]+)svh\b/g, '$1unknown').replace(/overflow:\s*clip\b/g, 'overflow: unknown');
          expect.soft(old, '새 문법을 모르는 CSS로 바꿈').not.toBe(css);
          await route.fulfill({ response, body: old });
        });
      }
      await page.goto('/');
      return await page.evaluate(() => {
        const box = (selector) => {
          const { x, y, width, height } = document.querySelector(selector).getBoundingClientRect();
          return [x, y, width, height].map((value) => Number(value.toFixed(2)));
        };
        return {
          boxes: { hero: box('#top'), art: box('#top .art'), copy: box('#top .hero-copy') },
          overflow: getComputedStyle(document.querySelector('#top')).overflow,
          pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        };
      });
    } finally {
      await context.close();
    }
  };
  const modern = await measure(false);
  const legacy = await measure(true);
  expect.soft(modern.overflow, '새 브라우저 Hero overflow').toBe('clip');
  expect.soft(legacy.overflow, '구형 브라우저 Hero overflow').toBe('hidden');
  expect.soft(legacy.boxes, '구형 브라우저 Hero·칩·문구 상자').toEqual(modern.boxes);
  expect.soft(legacy.pageOverflow, '구형 브라우저 가로 넘침 0').toBeLessThanOrEqual(0);
});

// 사례 (n) 공통: 쓰지 않는 변수와 정의 없는 변수가 없다.
test('(n) CSS 변수는 정의한 것을 모두 쓰고 쓰는 것이 모두 정의돼 있다', () => {
  const css = readFileSync(resolve(ROOT, 'src/site.css'), 'utf8');
  const all = `${css}\n${readFileSync(resolve(ROOT, 'docs/index.html'), 'utf8')}`;
  const defined = new Set([...all.matchAll(/(--[\w-]+)\s*:/g)].map((match) => match[1]));
  const used = new Set([...all.matchAll(/var\(\s*(--[\w-]+)/g)].map((match) => match[1]));
  expect.soft([...defined].filter((name) => !used.has(name)), '정의만 하고 쓰지 않는 변수').toEqual([]);
  expect.soft([...used].filter((name) => !defined.has(name)), '정의 없이 쓰는 변수').toEqual([]);
});

// 사례 (o) NOJS: 창의 폭·높이에 따라 바뀌는 인계본 규칙. 네 기준 화면의 상자와 글자를 보는 (c)로는 드러나지 않는다.
test('(o) 창 폭·높이별 규칙: 격자 방향·라벨 자간·푸터 줄 높이·글자 크기·여백이 인계본과 같다 (NOJS)', async ({ browser, baseURL }, testInfo) => {
  for (const expected of RESPONSIVE) {
    const [width, height] = expected.size;
    const context = await createTestContext(browser, testInfo, { mode: 'nojs', baseURL, viewport: { width, height } });
    try {
      const page = await context.newPage();
      await page.goto('/');
      const actual = await page.evaluate(() => {
        const style = (selector, pseudo) => getComputedStyle(document.querySelector(selector), pseudo);
        return {
          grid: style('.hero', '::before').maskImage,
          title: style('.hero h1').fontSize,
          role: style('.hero-role').fontSize,
          intro: style('.hero-intro').fontSize,
          linkGap: style('.hero-links').columnGap,
          button: style('.hero-links a').minWidth,
          heroTop: style('.hero').paddingTop,
          toggleTop: style('.motion-toggle').top,
          labels: [...document.querySelectorAll('.pin-label')].map((el) => [getComputedStyle(el).fontSize, getComputedStyle(el).letterSpacing]),
          brand: [style('.footer-brand').fontSize, style('.footer-brand').lineHeight],
        };
      });
      const where = `${width}x${height}`;
      expect.soft(actual.grid, `${where} 배경 격자가 보이는 쪽`).toBe(GRID_FADE[expected.grid]);
      for (const name of ['title', 'role', 'intro', 'linkGap', 'button', 'heroTop', 'toggleTop']) {
        near(actual[name], expected[name], `${where} ${name}`, 0.05);
      }
      const label = width <= 760 ? [23, 0.46] : [18, 0.36];
      expect.soft(actual.labels.length, `${where} 칩 라벨 수`).toBe(3);
      for (const [size, spacing] of actual.labels) {
        near(size, label[0], `${where} 칩 라벨 크기`, 0.05);
        near(spacing, label[1], `${where} 칩 라벨 자간`, 0.05);
      }
      near(actual.brand[0], 25.6, `${where} 푸터 브랜드 크기`, 0.05);
      near(actual.brand[1], 30.72, `${where} 푸터 브랜드 줄 높이`, 0.05);
    } finally {
      await context.close();
    }
  }
});

// 사례 (p) NOJS: 마우스를 올리거나 누를 때와 조작이 눌린 모습. 기본 상태만 보는 검사로는 드러나지 않는다.
test('(p) 올림·누름·포커스·정지 상태의 링크와 조작 모습이 인계본과 같다 (NOJS)', async ({ browser, baseURL }, testInfo) => {
  const context = await createTestContext(browser, testInfo, { mode: 'nojs', baseURL });
  try {
    const page = await context.newPage();
    await page.goto('/');
    // 조작은 모듈이 드러낸다. 여기서는 CSS만 보므로 직접 보이게 한다.
    await page.evaluate(() => { document.querySelector('.motion-toggle').hidden = false; });
    const client = await context.newCDPSession(page);
    await client.send('DOM.enable');
    await client.send('CSS.enable');
    const { root } = await client.send('DOM.getDocument', { depth: 0 });
    for (const { selector, count, states, pressed = false, style } of STATES) {
      const { nodeIds } = await client.send('DOM.querySelectorAll', { nodeId: root.nodeId, selector });
      expect.soft(nodeIds.length, `${selector} 수`).toBe(count);
      for (const [index, nodeId] of nodeIds.entries()) {
        for (const state of states) {
          await client.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: state ? [state] : [] });
          const actual = await page.locator(selector).nth(index).evaluate((element, [names, isPressed]) => {
            if (isPressed) element.setAttribute('aria-pressed', 'true');
            const computed = getComputedStyle(element);
            // 밑줄 간격은 글자 크기에 비례한다(폭 370 px 이하에서 글자가 작아진다).
            const offset = computed.textUnderlineOffset;
            const inEm = offset.endsWith('px') ? `${parseFloat(offset) / parseFloat(computed.fontSize)}em` : offset;
            return Object.fromEntries(names.map((name) => [name, name === 'textUnderlineOffset' ? inEm : computed[name]]));
          }, [Object.keys(style), pressed]);
          expect.soft(actual, `${selector} ${index + 1}번째 ${pressed ? '눌린 모습' : state}`).toEqual(style);
        }
        await client.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: [] });
      }
    }
  } finally {
    await context.close();
  }
});

// 사례 (q) NOJS: 글꼴은 글자마다 왼쪽에 여백을 둔다. 큰 제목에서는 그 여백이 커져 제목만 안쪽에서 시작해 보인다.
// 상자 위치로는 드러나지 않으므로 칠해진 픽셀로 본다(사용자 확인 T026의 수정 요청).
test('(q) 첫 화면 이름의 왼쪽 획이 역할 줄·버튼과 같은 줄에서 시작한다 (NOJS)', async ({ browser, baseURL }, testInfo) => {
  const context = await createTestContext(browser, testInfo, { mode: 'nojs', baseURL, extra: { deviceScaleFactor: 4 } });
  try {
    const page = await context.newPage();
    await page.goto('/');
    const edge = await page.locator('.button-primary').evaluate((element) => element.getBoundingClientRect().left);
    for (const selector of ['.hero h1', '.hero-role']) {
      const offset = (await paintedLeft(page, selector)) - edge;
      expect.soft(Math.abs(offset), `${selector} 첫 글자가 버튼보다 ${offset.toFixed(2)} px 안쪽에서 시작`).toBeLessThanOrEqual(1);
    }
  } finally {
    await context.close();
  }
});
