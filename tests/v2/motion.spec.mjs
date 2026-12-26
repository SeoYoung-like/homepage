import { test, expect } from '@playwright/test';
import { createTestContext } from '../v3/helpers/context-mode.mjs';
import { waitRunning } from '../v3/helpers/wait-state.mjs';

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
      borderWidth: style.borderTopWidth,
      borderBottom: style.borderBottomColor,
      borderBottomWidth: style.borderBottomWidth,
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
  // T005(k) V3 r2 토큰: 패널·Footer 배경과 외곽 없음. 감사 영역만 배경 #f2f6ff와 위아래 선 1px #bccae1.
  // Footer 위에 있던 선은 바로 위 감사 영역의 아랫선으로 옮겼다.
  expect.soft(first.background, `${selector} 최종 background`).toBe(selector === '.closing' ? 'rgb(242, 246, 255)' : 'rgba(0, 0, 0, 0)');
  if (selector === '.closing') {
    expect.soft([first.borderWidth, first.borderBottomWidth], '감사 영역 위아래 선 폭').toEqual(['1px', '1px']);
    expect.soft([first.border, first.borderBottom], '감사 영역 위아래 선 색').toEqual(['rgb(188, 202, 225)', 'rgb(188, 202, 225)']);
  } else {
    expect.soft(first.borderWidth, `${selector} 외곽 없음`).toBe('0px');
  }
}

test('(b) 각 영역은 중앙 또는 도달 가능한 최대 위치에서 최종 상태로 보이고 정지해 있으며 모션 감소·JS 비활성에서도 같다', async ({ page, browser, baseURL }, testInfo) => {
  for (const selector of ['#about', '#areas', '.closing', 'footer']) {
    await page.goto('/');
    await expectFinalAndStill(page, selector);
  }
  await page.emulateMedia({ reducedMotion: 'reduce' });
  for (const selector of ['#about', '#areas', '.closing', 'footer']) {
    await page.goto('/');
    await expectFinalAndStill(page, selector);
  }
  await page.emulateMedia({ reducedMotion: null });

  const context = await createTestContext(browser, testInfo, { mode: 'nojs', baseURL });
  const noJs = await context.newPage();
  for (const selector of ['#about', '#areas', '.closing', 'footer']) {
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
  for (const selector of ['#about', '#areas', '.closing', 'footer']) {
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
  const context = await createTestContext(browser, testInfo, { mode: 'nojs', baseURL });
  const page = await context.newPage();
  await page.goto('/');
  const copy = await page.evaluate(() => ({
    h1: document.querySelector('h1')?.textContent.trim(),
    role: document.querySelector('.hero-role')?.textContent.trim(),
    intro: [...document.querySelectorAll('.hero-intro p')].map((p) => p.textContent.trim()),
    about: document.querySelector('#about .lead')?.textContent.trim(),
    areas: document.querySelector('#areas .core-areas h3')?.textContent.trim(),
    closing: document.querySelector('.closing')?.textContent.trim(),
    footer: document.querySelector('.footer-brand')?.textContent.trim(),
  }));
  expect(copy).toEqual({
    h1: 'BlueSEO',
    role: 'AI-Native Developer',
    intro: [
      'AI/AX · Python · WebCrawling에 특화된 개발자입니다.',
      'AI로 만든 프로토타입을 [웹 풀스택 · 모바일 · GUI 앱]으로 초기 제품화하며 배포와 운영까지 진행하고 있습니다.',
    ],
    about: 'AI/AX · Python · WebCrawling 기술을 바탕으로 제품 개발부터 배포와 운영까지 수행합니다.',
    areas: 'AI/AX',
    closing: 'Thank you.',
    footer: 'BlueSEO',
  });
  for (const selector of ['#about', '#areas', '.closing', 'footer']) {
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

const waitMotionRunning = async (page) => {
  await waitRunning(page);
  const button = page.locator('button[aria-pressed]');
  await expect(button, 'V3 모션 조작').toHaveCount(1);
  await expect(button, 'V3 모션 조작 표시').toBeVisible();
  await expect(button, 'V3 모션 조작 초기 상태').toHaveAttribute('aria-pressed', 'false');
};

test('(h) 키보드 내부 앵커 포커스에서는 포커스 스크롤이 즉시 이동하고 rapid Tab→Enter에도 제목이 화면 안이며 일반 smooth는 유지된다', async ({ page }) => {
  const footerHashes = ['#top', '#about', '#areas'];
  // T008(i) 조작 보임 분기: 보이는 모션 조작이 Tab 수에 +1로 더해진다(5/6/7).
  const tabCount = { '#top': 5, '#about': 6, '#areas': 7 };
  await page.goto('/');
  await waitMotionRunning(page);

  // 1) 키보드 포커스 상태: :focus-visible 내부 앵커가 포커스되면 scroll-behavior auto, 진행 중 포커스 스크롤 없음.
  for (const hash of footerHashes) {
    await page.goto('/');
    await waitMotionRunning(page);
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
      await waitMotionRunning(page);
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
  await waitMotionRunning(page);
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

