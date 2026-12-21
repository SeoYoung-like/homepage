import { test, expect } from '@playwright/test';

// V2 스크롤 전환·모션·대체 상태 검사(FR-009·FR-011·FR-013, US4, SC-004).
// 전환 대상·속성·범위·값은 디자인 인계 v2.1(design.md) "스크롤 전환" 표에서 가져온 고정 상수다.

const RESUME = 'https://seoyoung-like.github.io/blueseo-resume/';
const GITHUB = 'https://github.com/SeoYoung-like';
const HERO = 'main#main > section#top';

const PANEL_START_BG = { r: 16, g: 34, b: 54, a: 0.4 };
const PANEL_MID_BG = { r: 16, g: 34, b: 54, a: 0.64 };
const PANEL_END_BG = { r: 16, g: 34, b: 54, a: 0.88 };
const BORDER_START = { r: 27, g: 49, b: 70, a: 1 };
const BORDER_MID = { r: 39, g: 63.5, b: 87, a: 1 };
const BORDER_END = { r: 51, g: 78, b: 104, a: 1 };

const parseColor = (css) => {
  const match = css.match(/rgba?\(([^)]+)\)/);
  const parts = match[1].split(',').map((value) => parseFloat(value));
  return { r: parts[0], g: parts[1], b: parts[2], a: parts[3] ?? 1 };
};

const expectColor = (css, expected, label, tolerance = 1.2, alphaTolerance = 0.03) => {
  const actual = parseColor(css);
  for (const key of ['r', 'g', 'b']) {
    const limit = key === 'g' && expected === BORDER_MID ? 1.5 : tolerance;
    expect.soft(Math.abs(actual[key] - expected[key]), `${label}.${key} ${css} ≈ ${JSON.stringify(expected)}`).toBeLessThanOrEqual(limit);
  }
  expect.soft(Math.abs(actual.a - expected.a), `${label}.a ${css} ≈ ${JSON.stringify(expected)}`).toBeLessThanOrEqual(alphaTolerance);
};

const contrastChannel = (value) => {
  const c = value / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const luminance = ({ r, g, b }) => 0.2126 * contrastChannel(r) + 0.7152 * contrastChannel(g) + 0.0722 * contrastChannel(b);
const contrastRatio = (a, b) => {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
};

function extractBlock(css, marker) {
  const start = css.indexOf(marker);
  if (start < 0) return null;
  const open = css.indexOf('{', start);
  if (open < 0) return null;
  let depth = 0;
  for (let i = open; i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    else if (css[i] === '}') {
      depth -= 1;
      if (depth === 0) return { start, end: i + 1, body: css.slice(open + 1, i) };
    }
  }
  return null;
}

const instantScroll = async (page, top) => {
  await page.evaluate((y) => window.scrollTo({ top: y, behavior: 'instant' }), top);
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
};

const settleScroll = async (page) => {
  let last = null;
  let stable = 0;
  for (let i = 0; i < 60; i += 1) {
    const y = await page.evaluate(() => Math.round(window.scrollY));
    if (last !== null && y === last) {
      stable += 1;
      if (stable >= 2) return y;
    } else {
      stable = 0;
      last = y;
    }
    await page.waitForTimeout(80);
  }
  return last;
};

const headingInViewport = (page, targetId) =>
  page.evaluate((id) => {
    const heading = id === 'top' ? document.querySelector('h1') : document.querySelector(`#${id} h2`);
    const rect = heading.getBoundingClientRect();
    return rect.top >= 0 && rect.bottom <= window.innerHeight && rect.height > 0;
  }, targetId);

// 대상 section의 :focus-visible 아웃라인과 실제 배경(패널은 본문 배경 위 합성) 대비를 잰다.
const sectionFocusState = (page, targetId) =>
  page.evaluate((id) => {
    const el = document.querySelector(`#${id}`);
    const style = getComputedStyle(el);
    const outline = style.outlineColor.match(/[\d.]+/g).map(Number);
    const bodyBg = getComputedStyle(document.body).backgroundColor.match(/[\d.]+/g).map(Number);
    const ownBg = style.backgroundColor.match(/[\d.]+/g).map(Number);
    const alpha = ownBg[3] ?? 1;
    return {
      active: document.activeElement.id,
      focusVisible: el.matches(':focus-visible'),
      outlineStyle: style.outlineStyle,
      outlineWidth: parseFloat(style.outlineWidth),
      outlineColor: outline.slice(0, 3),
      outlineAlpha: outline[3] ?? 1,
      surface: [0, 1, 2].map((i) => alpha * ownBg[i] + (1 - alpha) * bodyBg[i]),
    };
  }, targetId);

const expectSectionFocus = async (page, targetId, hash) => {
  const state = await sectionFocusState(page, targetId);
  expect.soft(state.active, `${hash} section 포커스`).toBe(targetId);
  expect.soft(state.focusVisible, `${hash} section :focus-visible`).toBe(true);
  expect.soft(state.outlineStyle, `${hash} section outline-style`).toBe('solid');
  expect.soft(state.outlineWidth, `${hash} section outline-width`).toBeGreaterThanOrEqual(2);
  expect.soft(state.outlineAlpha, `${hash} section outline 불투명`).toBe(1);
  const ratio = contrastRatio(
    { r: state.outlineColor[0], g: state.outlineColor[1], b: state.outlineColor[2] },
    { r: state.surface[0], g: state.surface[1], b: state.surface[2] },
  );
  expect.soft(ratio, `${hash} section outline 대비 ${ratio.toFixed(2)}`).toBeGreaterThanOrEqual(3);
};

test('(a) 기본 모션에서 전환 대상의 스크롤 지점별 계산 색상이 인계표와 같고 선언이 조건 안에만 있다', async ({ page, request, baseURL }) => {
  await page.goto('/');
  const support = await page.evaluate(() => ({
    timeline: CSS.supports('animation-timeline: view()'),
    range: CSS.supports('animation-range: entry 0% entry 35%'),
    noPreference: matchMedia('(prefers-reduced-motion: no-preference)').matches,
  }));
  expect.soft(support.noPreference, '기본 모션 no-preference').toBe(true);
  const supported = support.timeline && support.range;

  // CSS 원문: 전환 선언은 @media (prefers-reduced-motion: no-preference) 안의 @supports에만 있다.
  const href = await page.locator('link[rel="stylesheet"]').getAttribute('href');
  const rawCss = (await (await request.get(new URL(href, `${baseURL}/`).href)).text()).replaceAll('\r\n', '\n');
  const css = rawCss.replace(/\/\*[\s\S]*?\*\//g, '');
  const media = extractBlock(css, '@media (prefers-reduced-motion: no-preference)');
  expect.soft(media, 'no-preference 미디어 블록').not.toBeNull();
  if (media) {
    const supportsMarker = '@supports (animation-timeline: view()) and (animation-range: entry 0% entry 35%)';
    const supports = extractBlock(media.body, supportsMarker);
    expect.soft(supports, 'view() 타임라인 @supports 블록').not.toBeNull();
    if (supports) {
      expect.soft(supports.body, 'enter-panel keyframes').toContain('@keyframes enter-panel');
      expect.soft(supports.body, 'enter-footer keyframes').toContain('@keyframes enter-footer');
      expect.soft(supports.body, 'animation-timeline: view()').toContain('animation-timeline: view()');
      expect.soft(supports.body, 'animation-range').toContain('animation-range: entry 0% entry 35%');
      expect.soft(supports.body, '.panel 전환').toMatch(/\.panel\s*\{[^}]*animation:\s*enter-panel/);
      expect.soft(supports.body, '.footer 전환').toMatch(/\.footer\s*\{[^}]*animation:\s*enter-footer/);
      // no-preference 안이라도 @supports 밖에는 전환 선언이 없어야 한다.
      const mediaWithoutSupports = media.body.slice(0, supports.start) + media.body.slice(supports.end);
      expect.soft(mediaWithoutSupports, 'no-preference 안 @supports 밖 animation-timeline').not.toContain('animation-timeline');
      expect.soft(mediaWithoutSupports, 'no-preference 안 @supports 밖 enter-* keyframes').not.toContain('@keyframes enter-');
      expect.soft(mediaWithoutSupports, 'no-preference 안 @supports 밖 animation 선언').not.toMatch(/animation:\s*enter-/);
    }
    expect.soft(media.body, '부드러운 스크롤은 no-preference 안에만').toContain('scroll-behavior: smooth');
    // 키보드 :focus-visible 내부 앵커 포커스에만 auto를 두어 포커스 스크롤 경합을 없앤다(일반 smooth는 유지).
    expect.soft(media.body, '키보드 내부 앵커 포커스 auto 범위').toMatch(/html:has\(a\[href\^="#"\]:focus-visible\)\s*\{\s*scroll-behavior:\s*auto;\s*\}/);
    const outside = (css.slice(0, media.start) + css.slice(media.end));
    expect.soft(outside, '조건 밖 animation-timeline').not.toContain('animation-timeline');
    expect.soft(outside, '조건 밖 enter-* keyframes').not.toContain('@keyframes enter-');
    expect.soft(outside, '조건 밖 smooth scroll').not.toContain('scroll-behavior: smooth');
  }

  const targets = [
    { name: '#about', selector: '#about', background: true },
    { name: '#areas', selector: '#areas', background: true },
    { name: 'footer', selector: 'footer', background: false },
  ];

  // 미지원 엔진: 전환은 진보적 향상이므로 미지원 자체를 실패로 세지 않고 기본(최종) 상태만 확인한다.
  if (!supported) {
    console.log('(a) view() 타임라인 미지원 엔진: 전환 없이 최종 상태 대체 확인');
    for (const target of targets) await expectFinalAndStill(page, target.selector);
    return;
  }

  for (const target of targets) {
    await instantScroll(page, 0);
    const metrics = await page.evaluate((selector) => {
      const el = document.querySelector(selector);
      const rect = el.getBoundingClientRect();
      const vh = window.innerHeight;
      const max = document.documentElement.scrollHeight - vh;
      const docTop = rect.top + window.scrollY;
      const rawStart = docTop - vh;
      const rawEnd = rawStart + 0.35 * Math.min(rect.height, vh);
      const start = Math.max(0, Math.min(max, rawStart));
      const end = Math.max(start, Math.min(max, rawEnd));
      return { height: rect.height, vh, max, rawStart, rawEnd, start, end };
    }, target.selector);
    const before = Math.max(0, Math.floor(metrics.start) - 1);
    const middle = Math.round((metrics.start + metrics.end) / 2);
    const after = Math.min(metrics.max, Math.ceil(metrics.end) + 1);
    const read = async (y) => {
      await instantScroll(page, y);
      return page.evaluate((selector) => {
        const style = getComputedStyle(document.querySelector(selector));
        return { background: style.backgroundColor, border: style.borderTopColor, scrollY: window.scrollY };
      }, target.selector);
    };
    const startStyle = await read(before);
    const midStyle = await read(middle);
    const endStyle = await read(after);
    console.log(
      `(a) ${target.name} ${metrics.vh}px start=${metrics.start.toFixed(1)} mid=${middle} end=${metrics.end.toFixed(1)} ` +
        `before=${startStyle.background}/${startStyle.border} mid=${midStyle.background}/${midStyle.border} after=${endStyle.background}/${endStyle.border}`,
    );

    expectColor(startStyle.border, BORDER_START, `${target.name} 시작 border`);
    expectColor(midStyle.border, BORDER_MID, `${target.name} 중간 border`);
    expectColor(endStyle.border, BORDER_END, `${target.name} 끝 border`);
    expect.soft(startStyle.border, `${target.name} border 실제 변화`).not.toBe(endStyle.border);
    if (target.background) {
      expectColor(startStyle.background, PANEL_START_BG, `${target.name} 시작 background`);
      expectColor(midStyle.background, PANEL_MID_BG, `${target.name} 중간 background`);
      expectColor(endStyle.background, PANEL_END_BG, `${target.name} 끝 background`);
      expect.soft(startStyle.background, `${target.name} background 실제 변화`).not.toBe(endStyle.background);
    }
  }
});

async function expectFinalAndStill(page, selector) {
  await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    const rect = el.getBoundingClientRect();
    const vh = window.innerHeight;
    const max = document.documentElement.scrollHeight - vh;
    const target = Math.max(0, Math.min(max, rect.top + window.scrollY + rect.height / 2 - vh / 2));
    window.scrollTo({ top: target, behavior: 'instant' });
  }, selector);
  await page.waitForTimeout(180);
  const first = await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    const style = getComputedStyle(el);
    const box = el.getBoundingClientRect();
    return {
      opacity: style.opacity,
      visibility: style.visibility,
      background: style.backgroundColor,
      border: style.borderTopColor,
      box: [box.x, box.y, box.width, box.height],
    };
  }, selector);
  await page.waitForTimeout(200);
  const second = await page.evaluate((sel) => {
    const box = document.querySelector(sel).getBoundingClientRect();
    return [box.x, box.y, box.width, box.height];
  }, selector);
  expect.soft(first.opacity, `${selector} opacity`).toBe('1');
  expect.soft(first.visibility, `${selector} visibility`).toBe('visible');
  expect.soft(second, `${selector} 경계 상자 정지(200ms 간격)`).toEqual(first.box);
  expectColor(first.border, BORDER_END, `${selector} 최종 border`);
  if (selector !== 'footer') expectColor(first.background, PANEL_END_BG, `${selector} 최종 background`);
}

test('(b) 각 영역은 중앙 또는 도달 가능한 최대 위치에서 최종 상태로 보이고 정지해 있으며 모션 감소·JS 비활성에서도 같다', async ({ page, browser, baseURL }, testInfo) => {
  for (const selector of ['#about', '#areas', 'footer']) {
    await page.goto('/');
    await expectFinalAndStill(page, selector);
  }
  await page.emulateMedia({ reducedMotion: 'reduce' });
  for (const selector of ['#about', '#areas', 'footer']) {
    await page.goto('/');
    await expectFinalAndStill(page, selector);
  }
  await page.emulateMedia({ reducedMotion: null });

  const context = await browser.newContext({ javaScriptEnabled: false, baseURL, viewport: testInfo.project.use.viewport });
  const noJs = await context.newPage();
  for (const selector of ['#about', '#areas', 'footer']) {
    await noJs.goto('/');
    await expectFinalAndStill(noJs, selector);
  }
  await context.close();
});

test('(c) Hero 두 링크 경계 상자는 스크롤 전환 뒤에도 같고 layout-shift 누적이 0.01 이하이다', async ({ page }) => {
  await page.addInitScript(() => {
    window.__layoutShifts = [];
    window.__layoutShiftObserver = { supported: false, observed: false, error: null };
    try {
      window.__layoutShiftObserver.supported = PerformanceObserver.supportedEntryTypes.includes('layout-shift');
      if (window.__layoutShiftObserver.supported) {
        const observer = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) window.__layoutShifts.push(entry.value);
        });
        observer.observe({ type: 'layout-shift', buffered: true });
        window.__layoutShiftObserver.observed = true;
      }
    } catch (error) {
      window.__layoutShiftObserver.error = String(error);
    }
  });
  await page.goto('/');
  const observer = await page.evaluate(() => window.__layoutShiftObserver);
  console.log(`(c) layout-shift observer supported=${observer.supported} observed=${observer.observed} error=${observer.error}`);
  expect.soft(observer.supported, 'layout-shift PerformanceObserver 지원').toBe(true);
  expect.soft(observer.observed, 'layout-shift observer 등록').toBe(true);
  expect.soft(observer.error, 'layout-shift observer 오류').toBeNull();
  const measure = () =>
    page.evaluate((urls) =>
      urls.map((url) => {
        const box = document.querySelector(`#top a[href="${url}"]`).getBoundingClientRect();
        return [box.x, box.y, box.width, box.height];
      }),
    [RESUME, GITHUB]);
  const initial = await measure();
  for (const selector of ['#about', '#areas', 'footer']) {
    await page.evaluate((sel) => {
      const el = document.querySelector(sel);
      window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY - 40, behavior: 'instant' });
    }, selector);
    await page.waitForTimeout(120);
  }
  await instantScroll(page, 0);
  await page.waitForTimeout(120);
  const afterScroll = await measure();
  const shifts = await page.evaluate(() => (window.__layoutShifts ?? []).reduce((sum, value) => sum + value, 0));
  console.log(`(c) initial=${JSON.stringify(initial)} after=${JSON.stringify(afterScroll)} layoutShift=${shifts}`);
  expect.soft(afterScroll, '스크롤 전환 뒤 Hero 링크 경계 상자').toEqual(initial);
  expect.soft(shifts, 'layout-shift 누적').toBeLessThanOrEqual(0.01);
});

test('(d) 특성화: JavaScript 비활성에서도 모든 영역 문구가 보이고 Hero·Footer 링크가 동작한다', async ({ browser, baseURL }, testInfo) => {
  const context = await browser.newContext({ javaScriptEnabled: false, baseURL, viewport: testInfo.project.use.viewport });
  const page = await context.newPage();
  await page.goto('/');
  const copy = await page.evaluate(() => ({
    h1: document.querySelector('h1')?.textContent.trim(),
    role: document.querySelector('.hero-role')?.textContent.trim(),
    intro: [...document.querySelectorAll('.hero-intro p')].map((p) => p.textContent.trim()),
    about: document.querySelector('#about .lead')?.textContent.trim(),
    areas: document.querySelector('#areas .core-areas h3')?.textContent.trim(),
    footer: document.querySelector('.footer-brand')?.textContent.trim(),
  }));
  expect(copy).toEqual({
    h1: 'BlueSEO',
    role: 'AI-Native Developer',
    intro: [
      '웹 크롤링·Python·AI/AX에 특화된 개발자입니다.',
      '프로토타입을 풀스택·모바일·GUI 앱으로 제품화하며 배포와 운영까지 맡습니다.',
    ],
    about: '웹 크롤링·Python·AI/AX 전문성을 바탕으로 제품 개발부터 배포와 운영까지 수행합니다.',
    areas: 'Web Crawling',
    footer: 'BlueSEO',
  });
  for (const selector of ['#about', '#areas', 'footer']) {
    await expectFinalAndStill(page, selector);
  }
  // 모든 문구 요소(직접 텍스트를 가진 하위 요소 전체)가 실제로 보이는지 확인한다.
  const visibility = await page.evaluate(() => {
    const elements = [...document.body.querySelectorAll('*')];
    const withText = elements.filter((el) => [...el.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.textContent.trim() !== ''));
    const hidden = [];
    for (const el of withText) {
      const style = getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      if (style.display === 'none' || style.visibility !== 'visible' || style.opacity !== '1' || rect.width <= 0 || rect.height <= 0) {
        hidden.push({ tag: el.tagName, text: el.textContent.trim().slice(0, 30), display: style.display, visibility: style.visibility, opacity: style.opacity, width: rect.width, height: rect.height });
      }
    }
    return { count: withText.length, hidden };
  });
  console.log(`(d) noJS 텍스트 요소 ${visibility.count}개, 숨김 ${visibility.hidden.length}`);
  expect.soft(visibility.count, 'noJS 텍스트 요소 수').toBeGreaterThan(10);
  expect.soft(visibility.hidden, 'noJS 숨겨진 문구 요소').toEqual([]);

  // Hero 링크: 같은 탭에서 외부 목적지로 이동한다(스텁).
  const visited = [];
  await page.route((url) => url.hostname !== '127.0.0.1', (route) => {
    if (route.request().isNavigationRequest()) visited.push(route.request().url());
    return route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>stub</title>' });
  });
  for (const url of [RESUME, GITHUB]) {
    await page.goto('/');
    await page.locator(`${HERO} a[href="${url}"]`).click();
    await expect(page).toHaveURL(url);
  }
  expect(visited).toEqual([RESUME, GITHUB]);
  expect(context.pages()).toHaveLength(1);

  // Footer 링크 세 앵커 모두 JavaScript 없이 이동하고 대상 section에 포커스·제목이 화면 안에 보인다.
  for (const hash of ['#top', '#about', '#areas']) {
    await page.goto('/');
    await page.locator(`footer a[href="${hash}"]`).click();
    await expect(page).toHaveURL(new RegExp(`${hash}$`));
    const targetId = hash.slice(1);
    await expect.poll(() => page.evaluate(() => document.activeElement.id), { message: `${hash} noJS section 포커스` }).toBe(targetId);
    await expect.poll(() => headingInViewport(page, targetId), { message: `${hash} noJS 제목 화면 안` }).toBe(true);
  }
  await context.close();
});

test('(e) 특성화: 모션 감소에서 애니메이션·전환·부드러운 스크롤·영상이 없다', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  expect(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(true);
  const result = await page.evaluate(() => {
    const found = [];
    for (const element of document.querySelectorAll('*')) {
      for (const pseudo of [null, '::before', '::after']) {
        const style = getComputedStyle(element, pseudo);
        const animated = style.animationName.split(',').some((name) => name.trim() !== 'none');
        const seconds = style.transitionDuration.split(',').reduce((sum, value) => sum + parseFloat(value), 0);
        if (animated || seconds !== 0) found.push(`${element.tagName.toLowerCase()}${pseudo ?? ''} animation=${style.animationName} transition=${style.transitionDuration}`);
      }
    }
    return {
      moving: found,
      scrollBehavior: getComputedStyle(document.documentElement).scrollBehavior,
      media: document.querySelectorAll('video, canvas').length,
    };
  });
  console.log(`(e) 움직임 ${result.moving.length}, scroll-behavior ${result.scrollBehavior}, video·canvas ${result.media}`);
  expect(result.moving).toEqual([]);
  expect.soft(result.scrollBehavior, 'scroll-behavior').toBe('auto');
  expect.soft(result.media, 'video·canvas').toBe(0);
});

test('(f) 특성화: 배경 요청 실패에도 대체 배경색 위 대비와 첫 화면 경계가 유지된다', async ({ page }) => {
  let aborted = 0;
  await page.route('**/hero-optics.svg', (route) => {
    aborted += 1;
    return route.abort();
  });
  await page.goto('/');
  await expect.poll(() => aborted, { message: '배경 차단 호출' }).toBeGreaterThanOrEqual(1);
  const state = await page.evaluate((urls) => {
    const hero = document.querySelector('#top');
    const fallback = getComputedStyle(hero).backgroundColor;
    const boxes = [];
    const targets = [
      ['h1', hero.querySelector('h1')],
      ['역할', hero.querySelector('.hero-role')],
      ['소개 1', hero.querySelector('.hero-intro p:first-child')],
      ['소개 2', hero.querySelector('.hero-intro p:last-child')],
      ['Resume', hero.querySelector(`a[href="${urls[0]}"]`)],
      ['GitHub', hero.querySelector(`a[href="${urls[1]}"]`)],
    ];
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const styles = [];
    for (const [name, el] of targets) {
      const box = el.getBoundingClientRect();
      boxes.push({ name, inside: box.left >= 0 && box.top >= 0 && box.right <= vw + 0.01 && box.bottom <= vh + 0.01, box: [box.x, box.y, box.width, box.height] });
      const style = getComputedStyle(el);
      styles.push({
        name,
        color: style.color,
        background: el.closest('a') ? getComputedStyle(el.closest('a')).backgroundColor : fallback,
        size: parseFloat(style.fontSize),
        weight: Number(style.fontWeight),
      });
    }
    return {
      fallback,
      scrollY: window.scrollY,
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      brokenImages: [...document.images].filter((image) => image.complete && !image.naturalWidth).length,
      boxes,
      styles,
    };
  }, [RESUME, GITHUB]);
  console.log(`(f) aborted=${aborted} fallback=${state.fallback} overflow=${state.overflow} boxes=${state.boxes.every((b) => b.inside)}`);
  expect.soft(state.scrollY, '첫 화면 scrollY').toBe(0);
  expect.soft(state.overflow, '가로 넘침').toBe(0);
  expect.soft(state.brokenImages, '깨진 이미지').toBe(0);
  for (const item of state.boxes) expect.soft(item.inside, `${item.name} 첫 화면 경계 ${JSON.stringify(item.box)}`).toBe(true);
  for (const item of state.styles) {
    const color = parseColor(item.color);
    const background = parseColor(item.background);
    const ratio = contrastRatio(color, background);
    const large = item.size >= 24 || (item.size >= 18.66 && item.weight >= 700);
    const minimum = large ? 3 : 4.5;
    expect.soft(ratio, `${item.name} 대비 ${ratio.toFixed(2)} / ${minimum}`).toBeGreaterThanOrEqual(minimum);
  }
});

test('(g) Footer 링크 Tab→Enter 뒤 대상 제목이 화면 안에 보이고 section이 포커스된다', async ({ page }) => {
  // 정착된 Tab→Enter 경우: 기본 모션·기본 부드러운 스크롤에서 포커스 스크롤이 끝난 뒤 Enter를 누른다.
  await page.goto('/');
  const motion = await page.evaluate(() => ({
    noPreference: matchMedia('(prefers-reduced-motion: no-preference)').matches,
    scrollBehavior: getComputedStyle(document.documentElement).scrollBehavior,
  }));
  expect.soft(motion.noPreference, '기본 모션 no-preference').toBe(true);
  expect.soft(motion.scrollBehavior, '기본 모션 부드러운 스크롤').toBe('smooth');

  for (const hash of ['#top', '#about', '#areas']) {
    await page.goto('/');
    const link = page.locator(`footer a[href="${hash}"]`);
    let reached = false;
    for (let presses = 0; presses < 10; presses += 1) {
      await page.keyboard.press('Tab');
      if (await link.evaluate((el) => el === document.activeElement)) {
        reached = true;
        break;
      }
    }
    expect(reached, `${hash} Footer 링크 Tab 도달`).toBe(true);
    await settleScroll(page);
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp(`${hash}$`));
    const targetId = hash.slice(1);
    // 스크롤이 정착되는 동안에도 포커스가 대상 section에 유지되어야 한다.
    const focusSamples = [];
    for (let i = 0; i < 60; i += 1) {
      const sample = await page.evaluate(() => ({ active: document.activeElement.id, y: Math.round(window.scrollY) }));
      focusSamples.push(sample);
      const visible = await headingInViewport(page, targetId);
      const tail = focusSamples.slice(-3);
      if (visible && tail.length >= 3 && tail.every((s) => s.y === sample.y)) break;
      await page.waitForTimeout(80);
    }
    expect.soft(focusSamples.every((s) => s.active === targetId), `${hash} 정착 중 section 포커스 유지`).toBe(true);
    await expect.poll(() => headingInViewport(page, targetId), { message: `${hash} 제목 화면 안` }).toBe(true);
    await expectSectionFocus(page, targetId, hash);
  }
});

test('(h) 키보드 내부 앵커 포커스에서는 포커스 스크롤이 즉시 이동하고 rapid Tab→Enter에도 제목이 화면 안이며 일반 smooth는 유지된다', async ({ page }) => {
  const footerHashes = ['#top', '#about', '#areas'];
  const tabCount = { '#top': 4, '#about': 5, '#areas': 6 };

  // 1) 키보드 포커스 상태: :focus-visible 내부 앵커가 포커스되면 scroll-behavior auto, 진행 중 포커스 스크롤 없음.
  for (const hash of footerHashes) {
    await page.goto('/');
    const initial = await page.evaluate(() => ({
      noPreference: matchMedia('(prefers-reduced-motion: no-preference)').matches,
      scrollBehavior: getComputedStyle(document.documentElement).scrollBehavior,
    }));
    expect.soft(initial.noPreference, `${hash} 기본 모션 no-preference`).toBe(true);
    expect.soft(initial.scrollBehavior, `${hash} 포커스 전 기본 smooth`).toBe('smooth');
    const link = page.locator(`footer a[href="${hash}"]`);
    let reached = false;
    for (let presses = 0; presses < 10; presses += 1) {
      await page.keyboard.press('Tab');
      if (await link.evaluate((el) => el === document.activeElement)) {
        reached = true;
        break;
      }
    }
    expect(reached, `${hash} Footer 링크 Tab 도달`).toBe(true);
    const focused = await page.evaluate((h) => {
      const linkEl = document.querySelector(`footer a[href="${h}"]`);
      const rect = linkEl.getBoundingClientRect();
      return {
        activeHref: document.activeElement.getAttribute('href'),
        focusVisible: linkEl.matches(':focus-visible'),
        scrollBehavior: getComputedStyle(document.documentElement).scrollBehavior,
        scopeMatch: document.documentElement.matches(':has(a[href^="#"]:focus-visible)'),
        scrollY: window.scrollY,
        linkVisible: rect.top >= 0 && rect.bottom <= window.innerHeight && rect.height > 0,
      };
    }, hash);
    expect.soft(focused.activeHref, `${hash} Footer 링크 포커스`).toBe(hash);
    expect.soft(focused.focusVisible, `${hash} Footer 링크 :focus-visible`).toBe(true);
    expect.soft(focused.scrollBehavior, `${hash} 키보드 내부 앵커 포커스 scroll-behavior`).toBe('auto');
    expect.soft(focused.scopeMatch, `${hash} 키보드 내부 앵커 스코프 일치`).toBe(true);
    // 포커스 스크롤은 진행 중 애니메이션 없이 이미 도착·안정 상태여야 한다(경합할 pending 스크롤 없음).
    const laterY = await page.waitForTimeout(80).then(() => page.evaluate(() => Math.round(window.scrollY)));
    expect.soft(Math.round(focused.scrollY), `${hash} 포커스 직후 스크롤 위치 안정`).toBe(laterY);
    expect.soft(focused.linkVisible, `${hash} 포커스 링크 화면 안`).toBe(true);
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp(`${hash}$`));
    const targetId = hash.slice(1);
    await expect.poll(() => page.evaluate(() => document.activeElement.id), { message: `${hash} section 포커스` }).toBe(targetId);
    await expect.poll(() => headingInViewport(page, targetId), { message: `${hash} 제목 화면 안` }).toBe(true);
    await expectSectionFocus(page, targetId, hash);
    const restored = await page.evaluate(() => getComputedStyle(document.documentElement).scrollBehavior);
    expect.soft(restored, `${hash} 포커스 이동 뒤 일반 smooth 복귀`).toBe('smooth');
  }

  // 2) rapid immediate Tab→Enter: Tab 직후 중간 평가 없이 바로 Enter, 스크롤 정착 뒤 제목 화면 안·section 포커스.
  for (const hash of footerHashes) {
    for (let round = 0; round < 2; round += 1) {
      await page.goto('/');
      for (let i = 0; i < tabCount[hash]; i += 1) await page.keyboard.press('Tab');
      const focusedHref = await page.evaluate(() => document.activeElement.getAttribute('href'));
      expect.soft(focusedHref, `${hash} rapid Tab 도달`).toBe(hash);
      await page.keyboard.press('Enter');
      await expect(page).toHaveURL(new RegExp(`${hash}$`));
      const targetId = hash.slice(1);
      await expect.poll(() => page.evaluate(() => document.activeElement.id), { message: `${hash} rapid section 포커스` }).toBe(targetId);
      // 스크롤이 정착한 뒤에만 제목 화면 안을 판정한다(일시 통과 방지).
      const settled = await settleScroll(page);
      await expect.poll(() => headingInViewport(page, targetId), { message: `${hash} rapid 정착 뒤 제목 화면 안` }).toBe(true);
      await expectSectionFocus(page, targetId, hash);
      console.log(`(h) rapid ${hash} round=${round} settledY=${settled}`);
    }
  }

  // 3) 건너뛰기 링크 키보드 포커스·즉시 Enter.
  await page.goto('/');
  await page.keyboard.press('Tab');
  const skip = await page.evaluate(() => ({
    className: document.activeElement.className,
    focusVisible: document.activeElement.matches(':focus-visible'),
    scrollBehavior: getComputedStyle(document.documentElement).scrollBehavior,
  }));
  expect.soft(skip.className, '건너뛰기 링크 포커스').toBe('skip-link');
  expect.soft(skip.focusVisible, '건너뛰기 링크 :focus-visible').toBe(true);
  expect.soft(skip.scrollBehavior, '건너뛰기 링크 포커스 scroll-behavior').toBe('auto');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/#main$/);
  await expect.poll(() => page.evaluate(() => document.activeElement.id), { message: '#main 포커스' }).toBe('main');
  const mainState = await page.evaluate(() => {
    const el = document.querySelector('#main');
    const rect = el.getBoundingClientRect();
    return {
      focusVisible: el.matches(':focus-visible'),
      top: rect.top,
      height: rect.height,
      scrollBehavior: getComputedStyle(document.documentElement).scrollBehavior,
    };
  });
  expect.soft(mainState.focusVisible, '#main :focus-visible').toBe(true);
  expect.soft(mainState.top >= 0 && mainState.top < page.viewportSize().height && mainState.height > 0, '#main 화면 안').toBe(true);
  expect.soft(mainState.scrollBehavior, '#main 포커스 뒤 일반 smooth 복귀').toBe('smooth');

  // 4) 일반 포인터 앵커 이동은 smooth 유지(#top·#about은 실제 중간 스크롤 위치 관찰, #areas는 최종 상태).
  for (const hash of footerHashes) {
    await page.goto('/');
    const pre = await page.evaluate(() => getComputedStyle(document.documentElement).scrollBehavior);
    expect.soft(pre, `${hash} 포인터 클릭 전 smooth`).toBe('smooth');
    const link = page.locator(`footer a[href="${hash}"]`);
    await link.scrollIntoViewIfNeeded();
    const startY = await page.evaluate(() => Math.round(window.scrollY));
    await link.click();
    const samples = [];
    for (let i = 0; i < 16; i += 1) {
      samples.push(await page.evaluate(() => Math.round(window.scrollY)));
      await page.waitForTimeout(25);
    }
    const settled = await settleScroll(page);
    const finalState = await page.evaluate((h) => {
      const id = h.slice(1);
      const heading = id === 'top' ? document.querySelector('h1') : document.querySelector(`#${id} h2`);
      const rect = heading.getBoundingClientRect();
      return {
        hash: location.hash,
        active: document.activeElement.id,
        scrollBehavior: getComputedStyle(document.documentElement).scrollBehavior,
        visible: rect.top >= 0 && rect.bottom <= window.innerHeight,
      };
    }, hash);
    const unique = [...new Set(samples)];
    console.log(`(h) pointer ${hash} startY=${startY} samples=${unique.join(',')} settled=${settled} final=${JSON.stringify(finalState)}`);
    expect.soft(finalState.hash, `${hash} 포인터 해시`).toBe(hash);
    expect.soft(finalState.active, `${hash} 포인터 section 포커스`).toBe(hash.slice(1));
    expect.soft(finalState.visible, `${hash} 포인터 제목 화면 안`).toBe(true);
    expect.soft(finalState.scrollBehavior, `${hash} 포인터 이동 뒤 smooth`).toBe('smooth');
    if (hash !== '#areas') {
      const intermediates = unique.filter((y) => y !== startY && y !== settled);
      expect.soft(intermediates.length, `${hash} 포인터 smooth 중간 위치 관찰(${unique.join(',')})`).toBeGreaterThan(0);
    }
  }
});

test('(i) 특성화: view() 타임라인을 지원하지 않는 기능 쿼리 모형에서도 기본(최종) 상태가 보인다', async ({ page }) => {
  // 실제 미지원 엔진 확인은 T016(h) 몫이고, 여기서는 @supports 블록만 제거해 제공하는 통제 모형으로 최종 상태를 확인한다.
  await page.route('**/site.*.css', async (route) => {
    const response = await route.fetch();
    const css = await response.text();
    const start = css.indexOf('@supports (animation-timeline: view())');
    expect(start, '모형: @supports 블록 시작').toBeGreaterThanOrEqual(0);
    const open = css.indexOf('{', start);
    let depth = 0;
    let end = -1;
    for (let i = open; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') {
        depth -= 1;
        if (depth === 0) {
          end = i + 1;
          break;
        }
      }
    }
    expect(end, '모형: @supports 블록 끝').toBeGreaterThan(open);
    const modeled = css.slice(0, start) + css.slice(end);
    expect(modeled, '모형 CSS에 animation-timeline 없음').not.toContain('animation-timeline');
    const { 'content-length': _ignored, ...headers } = response.headers();
    await route.fulfill({ response, body: modeled, headers: { ...headers, 'content-type': 'text/css; charset=utf-8' } });
  });
  await page.goto('/');
  const state = await page.evaluate(() => ({
    noPreference: matchMedia('(prefers-reduced-motion: no-preference)').matches,
    scrollBehavior: getComputedStyle(document.documentElement).scrollBehavior,
    panelAnimation: getComputedStyle(document.querySelector('#about')).animationName,
  }));
  console.log(`(i) 모형 no-preference=${state.noPreference} scroll-behavior=${state.scrollBehavior} animation-name=${state.panelAnimation}`);
  expect.soft(state.noPreference, '모형 기본 모션').toBe(true);
  expect.soft(state.panelAnimation, '모형 패널 animation-name').toBe('none');
  for (const selector of ['#about', '#areas', 'footer']) {
    await expectFinalAndStill(page, selector);
  }
});
