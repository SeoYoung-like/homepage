import { test, expect } from '@playwright/test';
import { createTestContext, SCREEN_CONDITIONS } from '../helpers/context-mode.mjs';
import { addMotionProbe, readMotionProbe, productForbiddenListeners } from '../helpers/motion-probe.mjs';
import { waitPauseSettled } from '../helpers/hold-motion.mjs';
import { resizePage } from '../helpers/resize-page.mjs';
import { waitBg, waitRunning } from '../helpers/wait-state.mjs';
import {
  installStorageProbe,
  addLifecycleProbe,
  readLifecycleProbe,
  createHeapProbe,
  closeBrowser,
  launchBfcacheBrowser,
  openRealTab,
  productListeners,
} from '../helpers/motion-lifecycle.mjs';
import {
  MOTION_PATH_RE,
  installErrorProbe,
  waitForPage,
  readMotionState,
  readCommonState,
  changedPositionSamples,
  installFaultHooks,
  installAnimateThrow,
  installLowEnd,
  installGradeMediaControl,
} from '../helpers/motion-faults.mjs';

// T014 모션 정지 조작·비방해·수명·렌더 부담 검사. plan r2 렌더러 상태 계약·F12/F12b/F13/F14·B-10/B-12/B-13/B-14·SC-001이 원본이다.
// 실제 T013 후보에서 먼저 실패(Red)를 기록하고 T015 구현 뒤 Green을 확인한다.

test.use({ trace: 'off' });

const RESUME = 'https://seoyoung-like.github.io/blueseo-resume/';
const GITHUB = 'https://github.com/SeoYoung-like';
const OPPOSITE_VIEWPORT = (viewport) => (viewport.width <= 767 ? { width: 1440, height: 900 } : { width: 390, height: 844 });
const GRADES = {
  Q60: { count: 242, steps: 240, start: 950, step: 4000 / 240 },
  Q30: { count: 122, steps: 120, start: (4000 * 28) / 120, step: 4000 / 120 },
};

async function waitUntil(fn, { timeout = 6000, interval = 40 } = {}) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    const value = await fn();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
  return null;
}

async function preparePage(page) {
  const diagnostics = { consoleErrors: [], pageErrors: [], requests: [], motionRequests: [], motionResponses: [] };
  page.on('console', (message) => {
    if (message.type() === 'error') diagnostics.consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => diagnostics.pageErrors.push(error.message));
  page.on('request', (request) => {
    try {
      const url = request.url();
      diagnostics.requests.push(url);
      if (MOTION_PATH_RE.test(new URL(url).pathname)) {
        diagnostics.motionRequests.push({ url, type: request.resourceType() });
      }
    } catch {
      // URL 파싱 불가 요청은 무시한다.
    }
  });
  page.on('response', (response) => {
    try {
      if (MOTION_PATH_RE.test(new URL(response.url()).pathname)) {
        diagnostics.motionResponses.push({
          status: response.status(),
          contentType: response.headers()['content-type'] ?? null,
        });
      }
    } catch {
      // URL 파싱 불가 응답은 무시한다.
    }
  });
  await page.addInitScript(installErrorProbe);
  return diagnostics;
}

async function prepareMotionPage(page) {
  await addMotionProbe(page);
  return preparePage(page);
}

async function openMotionContext(browser, testInfo, options = {}) {
  const context = await createTestContext(browser, testInfo, {
    mode: 'motion',
    baseURL: testInfo.project.use.baseURL,
    ...options,
  });
  const page = await context.newPage();
  return { context, page };
}

async function openLifecyclePage(browser, testInfo, options = {}) {
  const context = await createTestContext(browser, testInfo, {
    mode: 'motion',
    baseURL: testInfo.project.use.baseURL,
    ...options,
  });
  const page = await context.newPage();
  const diagnostics = await preparePage(page);
  await addLifecycleProbe(page);
  return { context, page, diagnostics };
}

async function readAll(page) {
  const { probe, instrumentation } = await readMotionProbe(page);
  const motion = await readMotionState(page);
  return { probe, instrumentation, motion };
}

async function assertCommon(page, diagnostics, { jsEnabled = true } = {}) {
  const common = await readCommonState(page);
  expect.soft(common.copy.includes('AI-Native Developer'), 'Hero 문구 표시').toBe(true);
  expect.soft(common.links.length, 'Hero 외부 링크 정확히 2개').toBe(2);
  expect.soft(common.links.map((link) => link.href).sort(), 'Resume·GitHub 주소').toEqual([GITHUB, RESUME].sort());
  for (const link of common.links) {
    expect.soft(link.visible, `${link.href} 표시`).toBe(true);
    expect.soft(link.width, `${link.href} 폭 ≥44`).toBeGreaterThanOrEqual(44);
    expect.soft(link.height, `${link.href} 높이 ≥44`).toBeGreaterThanOrEqual(44);
    expect.soft(link.centerHit, `${link.href} 중심점 링크 적중`).toBe(true);
  }
  expect.soft(common.overflow, '가로 넘침 0').toBeLessThanOrEqual(0);
  if (jsEnabled) {
    expect.soft(common.errors.unhandled, '처리되지 않은 거부 0').toEqual([]);
    expect.soft(common.errors.errors, 'window error 0').toEqual([]);
  }
  expect.soft(diagnostics.pageErrors, 'pageerror 0').toEqual([]);
  expect.soft(diagnostics.consoleErrors, '허용 밖 console.error 0').toEqual([]);
  return common;
}

async function readActiveElement(page) {
  return page.evaluate(() => {
    const el = document.activeElement;
    if (!el) return null;
    const style = getComputedStyle(el);
    return {
      tag: el.tagName,
      id: el.id ?? null,
      className: typeof el.className === 'string' ? el.className : '',
      ariaLabel: el.getAttribute('aria-label'),
      ariaPressed: el.getAttribute('aria-pressed'),
      href: el.getAttribute('href'),
      text: (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 40),
      isButton: el.matches?.('.motion-toggle') ?? false,
      isResume: el.getAttribute?.('href') === 'https://seoyoung-like.github.io/blueseo-resume/',
      focusVisible: el.matches?.(':focus-visible') ?? false,
      outlineStyle: style.outlineStyle,
      outlineWidth: parseFloat(style.outlineWidth),
      scrollY: window.scrollY,
    };
  });
}

async function readButtonGeometry(page) {
  return page.evaluate(() => {
    const button = document.querySelector('.motion-toggle');
    if (!button) return null;
    const rect = button.getBoundingClientRect();
    const center = [rect.left + rect.width / 2, rect.top + rect.height / 2];
    const hit = document.elementFromPoint(center[0], center[1]);
    return {
      tag: button.tagName,
      label: button.getAttribute('aria-label'),
      pressed: button.getAttribute('aria-pressed'),
      title: button.getAttribute('title'),
      hidden: button.hasAttribute('hidden'),
      visible: button.checkVisibility({ visibilityProperty: true }),
      width: rect.width,
      height: rect.height,
      left: rect.left,
      top: rect.top,
      right: rect.right,
      bottom: rect.bottom,
      centerHit: Boolean(hit && (hit === button || button.contains(hit))),
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
    };
  });
}

function phaseIndex(currentTime, grade) {
  const info = GRADES[grade];
  const raw = Math.round(currentTime / info.step);
  return ((raw % info.steps) + info.steps) % info.steps;
}

function phaseStepDistance(a, b, grade) {
  const info = GRADES[grade];
  const left = phaseIndex(a, grade);
  const right = phaseIndex(b, grade);
  const diff = Math.abs(left - right);
  return Math.min(diff, info.steps - diff);
}

async function installRunningSample(page) {
  await page.evaluate(() => {
    window.__v3RunningSample = null;
    const root = document.documentElement;
    const record = () => {
      if (root.getAttribute('data-bg') !== 'running' || window.__v3RunningSample) return;
      const animations = document.getAnimations();
      const first = animations[0];
      window.__v3RunningSample = {
        t: performance.now(),
        currentTime: first?.currentTime ?? null,
        keyframes: first?.effect?.getKeyframes?.().length ?? null,
        split: [...document.querySelectorAll('#top .art svg[data-cue="split"]')].map((svg) => getComputedStyle(svg).transform),
        count: animations.length,
      };
    };
    const observer = new MutationObserver(record);
    observer.observe(root, { attributes: true, attributeFilter: ['data-bg'] });
    record();
  });
}

async function readRunningSample(page) {
  return page.evaluate(() => window.__v3RunningSample);
}

// B-12 힙 측정 중에는 Playwright의 유틸리티 월드 주입이 페이지 힙에 섞이지 않도록
// bfcache 왕복 뒤 상태 확인·포커스는 원시 CDP Runtime.evaluate로 수행한다.
async function evalRaw(cdp, expression) {
  const result = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (result.exceptionDetails) throw new Error(`raw eval failed: ${result.exceptionDetails.text}`);
  return result.result.value;
}

async function waitRaw(cdp, expression, timeout = 6000, interval = 50) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    try {
      if (await evalRaw(cdp, expression)) return true;
    } catch {
      // 문서 전환 중 실행 컨텍스트 부재는 다음 주기에 다시 시도한다.
    }
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
  return false;
}

const waitRawBg = (cdp, bg, reason = null, timeout = 5000) =>
  waitRaw(cdp, `document.documentElement.getAttribute('data-bg') === ${JSON.stringify(bg)} && ${reason === null ? 'true' : `document.documentElement.getAttribute('data-bg-reason') === ${JSON.stringify(reason)}`}`, timeout);

const readLifecycleRaw = (cdp) => evalRaw(cdp, 'window.__v3Lifecycle?.snapshot() ?? null');

const readMotionRaw = (cdp) => evalRaw(cdp, `(() => {
  const button = document.querySelector('.motion-toggle');
  const animations = document.getAnimations();
  return {
    bg: document.documentElement.getAttribute('data-bg'),
    reason: document.documentElement.getAttribute('data-bg-reason'),
    buttonVisible: Boolean(button && button.checkVisibility({ visibilityProperty: true }) && !button.hidden),
    buttonPressed: button?.getAttribute('aria-pressed'),
    alive: animations.length,
    running: animations.filter((animation) => animation.playState === 'running').length,
  };
})()`);

async function gradeFromPage(page) {
  return page.evaluate(() => {
    const animation = document.getAnimations()[0];
    const count = animation?.effect?.getKeyframes?.().length ?? null;
    if (count === 242) return 'Q60';
    if (count === 122) return 'Q30';
    return null;
  });
}

async function waitStableScroll(page) {
  let last = null;
  for (let index = 0; index < 40; index += 1) {
    const y = await page.evaluate(() => window.scrollY);
    if (last !== null && Math.abs(y - last) <= 0.5) return y;
    last = y;
    await page.waitForTimeout(80);
  }
  return page.evaluate(() => window.scrollY);
}

async function waitStableFocus(page) {
  let last = null;
  for (let index = 0; index < 30; index += 1) {
    const state = await page.evaluate(() => {
      const el = document.activeElement;
      const rect = el?.getBoundingClientRect?.();
      return {
        tag: el?.tagName ?? null,
        href: el?.getAttribute?.('href') ?? null,
        y: window.scrollY,
        left: rect?.left ?? null,
        top: rect?.top ?? null,
      };
    });
    if (last && ['tag', 'href', 'y', 'left', 'top'].every((key) => last[key] === state[key])) return state;
    last = state;
    await page.waitForTimeout(80);
  }
  return last;
}

function phaseDeltaPausedToRunning(pausedTime, sample, grade) {
  expect(sample, '재생 첫 running 표본 존재').toBeTruthy();
  expect(Number.isFinite(sample.currentTime), '재생 첫 currentTime 유한').toBe(true);
  return phaseStepDistance(pausedTime, sample.currentTime, grade);
}

// (a1) 조작 표시·키보드 Enter/Space·포인터 정지/재생 왕복.
test('(a1) 조작 표시·키보드 Enter/Space·포인터 정지/재생: 같은 요소·포커스·정지 위치·저장소 0', async ({ browser }, testInfo) => {
  const { context, page } = await openMotionContext(browser, testInfo);
  try {
    await page.addInitScript(installStorageProbe);
    const diagnostics = await prepareMotionPage(page);
    await page.goto('/');
    await waitRunning(page);
    const initial = await readMotionState(page);
    expect.soft(initial.bg, '초기 running').toBe('running');
    expect.soft(initial.alive, '초기 살아 있는 객체 2').toBe(2);
    expect.soft(initial.running, '초기 재생 중 2').toBe(2);
    const geometry = await readButtonGeometry(page);
    expect.soft(geometry.visible, '조작 표시').toBe(true);
    expect.soft(geometry.label, '조작 이름').toBe('배경 움직임 정지');
    expect.soft(geometry.pressed, '조작 초기 pressed=false').toBe('false');
    expect.soft(geometry.title, '조작 초기 title').toBe('움직임 정지');
    expect.soft(geometry.width, '조작 폭 ≥44').toBeGreaterThanOrEqual(44);
    expect.soft(geometry.height, '조작 높이 ≥44').toBeGreaterThanOrEqual(44);
    expect.soft(geometry.centerHit, '조작 중심점 적중').toBe(true);
    expect.soft(geometry.left >= 0 && geometry.top >= 0 && geometry.right <= geometry.viewportWidth && geometry.bottom <= geometry.viewportHeight, '조작 첫 화면 안').toBe(true);
    const buttonHandle = await page.locator('.motion-toggle').elementHandle();
    const grade = await gradeFromPage(page);

    // 건너뛰기 → 음악 버튼 → 모션 조작
    for (let i = 0; i < 3; i += 1) await page.keyboard.press('Tab');
    const focusedButton = await readActiveElement(page);
    expect.soft(focusedButton.isButton, 'Tab 세 번째 = 모션 조작').toBe(true);
    expect.soft(focusedButton.focusVisible, '조작 :focus-visible').toBe(true);
    expect.soft(focusedButton.outlineStyle, '조작 포커스 실선').toBe('solid');
    expect.soft(focusedButton.outlineWidth, '조작 포커스 폭 ≥2').toBeGreaterThanOrEqual(2);

    await page.keyboard.press('Enter');
    await waitBg(page, 'paused');
    const paused1 = await readMotionState(page);
    expect.soft(paused1.button.pressed, 'Enter 정지 pressed=true').toBe('true');
    expect.soft(paused1.button.title, 'Enter 정지 title').toBe('움직임 재생');
    expect.soft(paused1.alive, '정지 살아 있는 객체 2').toBe(2);
    expect.soft(paused1.running, '정지 재생 중 0').toBe(0);
    expect.soft(paused1.animations.every((animation) => animation.playState === 'paused'), '정지 두 객체 paused').toBe(true);
    expect.soft((await readActiveElement(page)).isButton, '정지 뒤 조작 포커스 유지').toBe(true);
    expect.soft(await buttonHandle.evaluate((el) => el.isConnected && el === document.querySelector('.motion-toggle')), '정지 뒤 같은 버튼 요소').toBe(true);
    expect.soft(await waitPauseSettled(page), '정지 1,000ms 안 위치 확정').toBe(true);
    const pausedSettled = await readMotionState(page);
    const pausedTime1 = pausedSettled.animations[0]?.currentTime;
    const frozenSplit1 = pausedSettled.split;
    const samplesAtPause = changedPositionSamples((await readMotionProbe(page)).instrumentation).length;
    await page.waitForTimeout(950);
    const duringPause = await readAll(page);
    expect.soft(changedPositionSamples(duringPause.instrumentation).length, '정지 1초 안 위치 갱신 0').toBe(samplesAtPause);
    expect.soft(duringPause.motion.animations.every((animation) => animation.currentTime === pausedTime1), '정지 currentTime 고정').toBe(true);
    expect.soft(duringPause.motion.split, '정지 위치 고정').toEqual(frozenSplit1);

    await installRunningSample(page);
    await page.keyboard.press('Space');
    await waitBg(page, 'running');
    const runningSample1 = await readRunningSample(page);
    expect.soft(phaseDeltaPausedToRunning(pausedTime1, runningSample1, grade), 'Space 재생 첫 위치 정지 위치 ±1단계').toBeLessThanOrEqual(1);
    const running1 = await readMotionState(page);
    expect.soft(running1.button.pressed, 'Space 재생 pressed=false').toBe('false');
    expect.soft(running1.running, 'Space 재생 재생 중 2').toBe(2);
    expect.soft((await readActiveElement(page)).isButton, '재생 뒤 조작 포커스 유지').toBe(true);
    expect.soft(await buttonHandle.evaluate((el) => el.isConnected && el === document.querySelector('.motion-toggle')), '재생 뒤 같은 버튼 요소').toBe(true);

    // 포인터 클릭 정지·재생 왕복.
    await page.click('.motion-toggle');
    await waitBg(page, 'paused');
    expect.soft(await waitPauseSettled(page), '포인터 정지 1,000ms 안 위치 확정').toBe(true);
    const paused2 = await readMotionState(page);
    const pausedTime2 = paused2.animations[0]?.currentTime;
    expect.soft(paused2.button.pressed, '포인터 정지 pressed=true').toBe('true');
    expect.soft((await readActiveElement(page)).isButton, '포인터 정지 뒤 조작 포커스').toBe(true);
    expect.soft(await buttonHandle.evaluate((el) => el.isConnected && el === document.querySelector('.motion-toggle')), '포인터 정지 뒤 같은 요소').toBe(true);
    await installRunningSample(page);
    await page.click('.motion-toggle');
    await waitBg(page, 'running');
    const runningSample2 = await readRunningSample(page);
    expect.soft(phaseDeltaPausedToRunning(pausedTime2, runningSample2, grade), '포인터 재생 첫 위치 정지 위치 ±1단계').toBeLessThanOrEqual(1);
    expect.soft((await readActiveElement(page)).isButton, '포인터 재생 뒤 조작 포커스').toBe(true);

    // 터치 탭(hasTouch context에서 실제 tap).
    if (testInfo.project.use.hasTouch) {
      await page.locator('.motion-toggle').focus();
      await page.tap('.motion-toggle');
      await waitBg(page, 'paused');
      expect.soft(await waitPauseSettled(page), '터치 정지 1,000ms 안 위치 확정').toBe(true);
      const paused3 = await readMotionState(page);
      const pausedTime3 = paused3.animations[0]?.currentTime;
      expect.soft(paused3.button.pressed, '터치 정지 pressed=true').toBe('true');
      expect.soft((await readActiveElement(page)).isButton, '터치 정지 뒤 조작 포커스').toBe(true);
      await installRunningSample(page);
      await page.tap('.motion-toggle');
      await waitBg(page, 'running');
      const runningSample3 = await readRunningSample(page);
      expect.soft(phaseDeltaPausedToRunning(pausedTime3, runningSample3, grade), '터치 재생 첫 위치 정지 위치 ±1단계').toBeLessThanOrEqual(1);
      expect.soft((await readActiveElement(page)).isButton, '터치 재생 뒤 조작 포커스').toBe(true);
    }

    expect.soft(await page.evaluate(() => window.__v3Storage), '저장소 쓰기 0').toEqual({ writes: 0, idbOpens: 0, cookieSets: 0 });
    await assertCommon(page, diagnostics);
    expect.soft(diagnostics.motionRequests.length, '모듈 요청 1').toBe(1);
    console.log(`(a1) grade=${grade} geometry=${geometry.width}x${geometry.height} pausedUpdates0=true storage0=true motionRequests=${diagnostics.motionRequests.length}`);
  } finally {
    await context.close();
  }
});

// (a2) 설정 해제 직후 0객체 paused에서 실제 조작 재생(시작 위상 생성·무자동재생).
test('(a2) 설정 해제 paused 0객체에서 실제 조작 재생: 시작 위상 생성·무자동재생', async ({ browser }, testInfo) => {
  const { context, page } = await openMotionContext(browser, testInfo, { media: { reducedMotion: 'reduce' } });
  try {
    const diagnostics = await prepareMotionPage(page);
    await page.goto('/');
    await waitBg(page, 'still', 'reduced-motion');
    const initialStill = await readAll(page);
    expect.soft(initialStill.motion.button.hidden, '초기 still 조작 숨김').toBe(true);
    expect.soft(initialStill.motion.alive, '초기 still 객체 0').toBe(0);
    expect.soft(initialStill.probe.calls.play.length, '초기 still 재생 호출 0').toBe(0);

    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await waitBg(page, 'paused');
    const paused0 = await readAll(page);
    expect.soft(paused0.motion.button.visible, '설정 해제 paused 조작 보임').toBe(true);
    expect.soft(paused0.motion.button.pressed, '설정 해제 paused pressed=true').toBe('true');
    expect.soft(paused0.motion.alive, '설정 해제 paused 객체 0').toBe(0);
    expect.soft(paused0.probe.calls.play.length, '설정 해제 뒤 자동 재생 없음').toBe(0);
    await page.waitForTimeout(250);
    expect.soft((await readAll(page)).probe.calls.play.length, '설정 해제 뒤 250ms 자동 재생 없음').toBe(0);

    await installRunningSample(page);
    await page.locator('.motion-toggle').focus();
    await page.keyboard.press('Enter');
    await waitBg(page, 'running');
    const sample1 = await readRunningSample(page);
    const running1 = await readAll(page);
    const grade1 = await gradeFromPage(page);
    expect.soft(running1.motion.alive, '초기 still 해제 뒤 조작 재생 객체 2').toBe(2);
    expect.soft(running1.motion.running, '초기 still 해제 뒤 조작 재생 재생 중 2').toBe(2);
    expect.soft(sample1?.keyframes, '초기 still 해제 뒤 등급 키프레임').toBe(GRADES[grade1].count);
    const firstPlay1 = running1.probe.calls.play.find((call) => call.currentTime > 0);
    expect.soft(firstPlay1, '초기 still 해제 뒤 재생 호출 기록').toBeTruthy();
    if (firstPlay1) {
      expect.soft(Math.abs(firstPlay1.currentTime - GRADES[grade1].start), '초기 still 해제 뒤 재생 시작 위상').toBeLessThanOrEqual(1);
    }
    expect.soft(Math.abs(sample1.currentTime - GRADES[grade1].start), '초기 still 해제 뒤 첫 표시 시작 위상 ±1단계').toBeLessThanOrEqual(GRADES[grade1].step * 1.5);
    expect.soft((await readActiveElement(page)).isButton, '초기 still 해제 뒤 조작 포커스 유지').toBe(true);

    // 실행 중 설정 켜짐 → 해제 직후 0객체 paused → 실제 재생.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await waitBg(page, 'still', 'reduced-motion');
    const still2 = await readAll(page);
    expect.soft(still2.motion.alive, '실행 중 설정 켜짐 객체 0').toBe(0);
    expect.soft(still2.motion.button.hidden, '실행 중 설정 켜짐 조작 숨김').toBe(true);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await waitBg(page, 'paused');
    const paused02 = await readAll(page);
    const playCallsBeforeReplay = paused02.probe.calls.play.length;
    expect.soft(paused02.motion.alive, '실행 중 설정 해제 paused 객체 0').toBe(0);
    expect.soft(paused02.motion.button.visible, '실행 중 설정 해제 조작 보임').toBe(true);
    expect.soft(paused02.motion.button.pressed, '실행 중 설정 해제 pressed=true').toBe('true');
    await page.waitForTimeout(250);
    expect.soft((await readAll(page)).probe.calls.play.length, '실행 중 설정 해제 뒤 자동 재생 없음').toBe(playCallsBeforeReplay);
    await installRunningSample(page);
    await page.locator('.motion-toggle').focus();
    await page.keyboard.press('Space');
    await waitBg(page, 'running');
    const sample2 = await readRunningSample(page);
    const running2 = await readAll(page);
    const grade2 = await gradeFromPage(page);
    expect.soft(running2.motion.alive, '실행 중 설정 해제 뒤 재생 객체 2').toBe(2);
    expect.soft(running2.motion.running, '실행 중 설정 해제 뒤 재생 재생 중 2').toBe(2);
    expect.soft(sample2?.keyframes, '실행 중 설정 해제 뒤 등급 키프레임').toBe(GRADES[grade2].count);
    const newPlays = running2.probe.calls.play.slice(playCallsBeforeReplay);
    const firstPlay2 = newPlays.find((call) => call.currentTime > 0);
    expect.soft(firstPlay2, '실행 중 설정 해제 뒤 재생 호출 기록').toBeTruthy();
    if (firstPlay2) {
      expect.soft(Math.abs(firstPlay2.currentTime - GRADES[grade2].start), '실행 중 설정 해제 뒤 재생 시작 위상').toBeLessThanOrEqual(1);
    }
    expect.soft(Math.abs(sample2.currentTime - GRADES[grade2].start), '실행 중 설정 해제 뒤 첫 표시 시작 위상 ±1단계').toBeLessThanOrEqual(GRADES[grade2].step * 1.5);
    await assertCommon(page, diagnostics);
    console.log(`(a2) initialReplay grade=${grade1} start=${firstPlay1?.currentTime} secondReplay grade=${grade2} start=${firstPlay2?.currentTime} autoPlay0=true`);
  } finally {
    await context.close();
  }
});

// (a3) 모든 화면·엔진에서 실제 터치 탭 정지·재생. 데스크톱 프로젝트는 같은 viewport/DPR/엔진에 hasTouch만 켠 context.
test('(a3) 실제 터치 탭 정지/재생 왕복: 같은 요소·포커스·시작 위치', async ({ browser }, testInfo) => {
  const projectUse = testInfo.project.use;
  const needsTouchContext = !projectUse.hasTouch;
  const { context, page } = await openMotionContext(browser, testInfo, needsTouchContext ? { extra: { hasTouch: true } } : {});
  try {
    const diagnostics = await prepareMotionPage(page);
    await page.goto('/');
    await waitRunning(page);
    const grade = await gradeFromPage(page);
    const buttonHandle = await page.locator('.motion-toggle').elementHandle();
    await page.locator('.motion-toggle').focus();
    await page.tap('.motion-toggle');
    await waitBg(page, 'paused');
    const paused = await readMotionState(page);
    expect.soft(paused.button.pressed, '터치 정지 pressed=true').toBe('true');
    expect.soft(paused.running, '터치 정지 재생 중 0').toBe(0);
    expect.soft((await readActiveElement(page)).isButton, '터치 정지 조작 포커스').toBe(true);
    expect.soft(await buttonHandle.evaluate((el) => el.isConnected && el === document.querySelector('.motion-toggle')), '터치 정지 같은 요소').toBe(true);
    expect.soft(await waitPauseSettled(page), '터치 정지 1,000ms 안 위치 확정').toBe(true);
    const pausedSettled = await readMotionState(page);
    const pausedTime = pausedSettled.animations[0]?.currentTime;
    const samplesAtPause = changedPositionSamples((await readMotionProbe(page)).instrumentation).length;
    await page.waitForTimeout(950);
    expect.soft(changedPositionSamples((await readMotionProbe(page)).instrumentation).length, '터치 정지 1초 안 위치 갱신 0').toBe(samplesAtPause);
    await installRunningSample(page);
    await page.tap('.motion-toggle');
    await waitBg(page, 'running');
    const sample = await readRunningSample(page);
    expect.soft(phaseDeltaPausedToRunning(pausedTime, sample, grade), '터치 재생 첫 위치 정지 위치 ±1단계').toBeLessThanOrEqual(1);
    expect.soft((await readActiveElement(page)).isButton, '터치 재생 조작 포커스').toBe(true);
    expect.soft(await buttonHandle.evaluate((el) => el.isConnected && el === document.querySelector('.motion-toggle')), '터치 재생 같은 요소').toBe(true);
    await assertCommon(page, diagnostics);
    console.log(`(a3) touchContext=${needsTouchContext ? 'hasTouchExtra' : 'project'} grade=${grade} paused0=true`);
  } finally {
    await context.close();
  }
});

// (b) Tab 순서·칩 장식 비노출·접근성 트리.
test('(b) Tab 순서·칩 장식 포커스 불가·접근성 트리 미노출·조작 이름/상태', async ({ browser }, testInfo) => {
  const { context, page } = await openMotionContext(browser, testInfo);
  try {
    const diagnostics = await prepareMotionPage(page);
    await page.goto('/');
    await waitRunning(page);
    const structure = await page.evaluate(() => {
      const skip = document.querySelector('.skip-link');
      const button = document.querySelector('.motion-toggle');
      const resume = document.querySelector('#top .hero-links a[href="https://seoyoung-like.github.io/blueseo-resume/"]');
      const github = document.querySelector('#top .hero-links a[href="https://github.com/SeoYoung-like"]');
      const footerLinks = [...document.querySelectorAll('footer a')];
      const art = document.querySelector('#top .art');
      const focusablesInArt = art ? [...art.querySelectorAll('a,button,input,select,textarea,[tabindex]')].length : -1;
      const artStyle = art ? getComputedStyle(art) : null;
      const order = [skip, button, resume, github, ...footerLinks].filter(Boolean).map((el) => el.getAttribute('aria-label') ?? el.getAttribute('href') ?? el.textContent.trim());
      return {
        order,
        domButtonBeforeResume: Boolean(skip && button && resume && skip.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING && button.compareDocumentPosition(resume) & Node.DOCUMENT_POSITION_FOLLOWING),
        artAriaHidden: art?.getAttribute('aria-hidden'),
        artPointerEvents: artStyle?.pointerEvents,
        artTabIndex: art?.getAttribute('tabindex'),
        focusablesInArt,
        buttonLabel: button?.getAttribute('aria-label'),
        buttonPressed: button?.getAttribute('aria-pressed'),
        buttonHidden: button?.hasAttribute('hidden'),
      };
    });
    expect.soft(structure.domButtonBeforeResume, 'DOM 순서 건너뛰기 → 조작 → Resume').toBe(true);
    expect.soft(structure.order[0], 'DOM 순서 첫 = 건너뛰기(#main)').toBe('#main');
    expect.soft(structure.order[1], 'DOM 순서 둘째 = 조작').toBe('배경 움직임 정지');
    expect.soft(structure.order.slice(2, 4), 'Tab 순서 다음 Resume·GitHub').toEqual([RESUME, GITHUB]);
    expect.soft(structure.order.slice(4), 'Footer Tab 순서').toEqual(['#top', '#about', '#areas']);
    expect.soft(structure.artAriaHidden, '칩 장식 aria-hidden').toBe('true');
    expect.soft(structure.artPointerEvents, '칩 장식 pointer-events none').toBe('none');
    expect.soft(structure.artTabIndex, '칩 장식 tabindex 없음').toBeNull();
    expect.soft(structure.focusablesInArt, '칩 장식 내부 포커스 가능 요소 0').toBe(0);
    expect.soft(structure.buttonLabel, '조작 이름').toBe('배경 움직임 정지');
    expect.soft(structure.buttonPressed, '조작 초기 상태 false').toBe('false');
    expect.soft(structure.buttonHidden, 'running 조작 표시').toBe(false);

    const tabbed = [];
    for (let index = 0; index < 8; index += 1) {
      await page.keyboard.press('Tab');
      await waitStableFocus(page);
      const active = await readActiveElement(page);
      tabbed.push(active.isButton ? 'BUTTON' : active.href ?? active.text);
    }
    expect.soft(tabbed, '실제 Tab 순서').toEqual(['#main', 'OFF', 'BUTTON', RESUME, GITHUB, '#top', '#about', '#areas']);

    const cdp = await context.newCDPSession(page);
    const { nodes } = await cdp.send('Accessibility.getFullAXTree');
    const names = nodes.map((node) => node.name?.value ?? '').filter(Boolean);
    const buttonNode = nodes.find((node) => (node.name?.value ?? '') === '배경 움직임 정지');
    expect.soft(buttonNode?.role?.value, '접근성 트리 조작 버튼 역할').toBe('button');
    expect.soft(buttonNode?.properties?.find((prop) => prop.name === 'pressed')?.value?.value, '접근성 트리 조작 pressed=false').toBe('false');
    expect.soft(names.some((name) => /BUS|CORE|256 × 256|03 \/ 03/.test(name)), '칩 장식 미세 표기 접근성 트리 미노출').toBe(false);
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    await assertCommon(page, diagnostics);
    console.log(`(b) tabOrder=${JSON.stringify(tabbed)} axButton=${buttonNode?.name?.value} chipExposed=false`);
  } finally {
    await context.close();
  }
});

// (c) 비방해: 같은 입력의 최종 scrollY·선택 범위·링크 중심 클릭 결과 동일, 제품 스크롤/포인터 리스너 0.
test('(c) 비방해: 휠·키보드·터치 스크롤 최종 위치·텍스트 선택·링크 중심 클릭 동일, 금지 리스너 0', async ({ browser }, testInfo) => {
  const runState = async (reduced) => {
    const { context, page } = await openMotionContext(browser, testInfo, reduced ? { media: { reducedMotion: 'reduce' } } : {});
    try {
      const diagnostics = await prepareMotionPage(page);
      await page.route('https://seoyoung-like.github.io/blueseo-resume/**', (route) => route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: '<!doctype html><title>resume target</title><p>resume</p>',
      }));
      await page.goto('/');
      if (reduced) await waitBg(page, 'still', 'reduced-motion');
      else await waitRunning(page);
      const hasTouch = testInfo.project.use.hasTouch === true;
      const scrollResults = {};
      await page.mouse.move(180, 200);
      await page.mouse.wheel(0, 500);
      scrollResults.wheel = await waitStableScroll(page);
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
      await page.keyboard.press('PageDown');
      scrollResults.keyboard = await waitStableScroll(page);
      if (hasTouch) {
        await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
        const cdp = await context.newCDPSession(page);
        await cdp.send('Input.synthesizeScrollGesture', {
          x: 180,
          y: 420,
          yDistance: -320,
          gestureSourceType: 'touch',
          speed: 800,
        });
        scrollResults.touch = await waitStableScroll(page);
      }
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
      await page.evaluate(() => {
        document.querySelector('#about').scrollIntoView({ behavior: 'instant', block: 'start' });
      });
      await page.waitForTimeout(150);
      await page.locator('#about .about-intro .lead').click({ clickCount: 3 });
      await page.waitForTimeout(100);
      const selection = await page.evaluate(() => window.getSelection()?.toString() ?? '');
      const resume = page.locator('#top .hero-links a[href="https://seoyoung-like.github.io/blueseo-resume/"]');
      await resume.scrollIntoViewIfNeeded();
      const box = await resume.boundingBox();
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
      await page.waitForTimeout(100);
      const topBox = await resume.boundingBox();
      // 링크를 누르면 다른 문서로 옮겨 가므로 그 전에 읽는다.
      const forbidden = productForbiddenListeners((await readMotionProbe(page)).probe);
      await page.mouse.click(topBox.x + topBox.width / 2, topBox.y + topBox.height / 2);
      await waitUntil(() => page.url().startsWith(RESUME), { timeout: 3000, interval: 50 });
      const clickUrl = page.url();
      return { scrollResults, selection, clickUrl, forbidden, hasTouch, boxExists: Boolean(box) };
    } finally {
      await context.close();
    }
  };

  const running = await runState(false);
  const still = await runState(true);
  expect.soft(running.boxExists, 'Resume 상자 존재').toBe(true);
  expect.soft(Math.abs(running.scrollResults.wheel - still.scrollResults.wheel), '휠 최종 scrollY 동일').toBeLessThanOrEqual(1);
  expect.soft(Math.abs(running.scrollResults.keyboard - still.scrollResults.keyboard), '키보드 최종 scrollY 동일').toBeLessThanOrEqual(1);
  if (running.hasTouch) {
    expect.soft(Number.isFinite(running.scrollResults.touch) && Number.isFinite(still.scrollResults.touch), '터치 스크롤 결과 기록').toBe(true);
    expect.soft(Math.abs(running.scrollResults.touch - still.scrollResults.touch), '터치 최종 scrollY 동일').toBeLessThanOrEqual(1);
  }
  expect.soft(running.selection.length, '선택 텍스트 존재').toBeGreaterThan(0);
  expect.soft(running.selection, '텍스트 선택 범위 동일').toBe(still.selection);
  expect.soft(running.clickUrl, 'Resume 중심 클릭 결과 동일').toBe(still.clickUrl);
  expect.soft(running.clickUrl.startsWith(RESUME), 'Resume 중심 클릭 목적지').toBe(true);
  expect.soft(running.forbidden, '제품 wheel/touchmove/scroll/pointer* 리스너 0').toEqual([]);
  expect.soft(still.forbidden, 'still 제품 금지 리스너 0').toEqual([]);

  // 칩 포인터 무반응: 장식 위 좌표 클릭이 상태·스크롤을 바꾸지 않는다.
  const { context, page } = await openMotionContext(browser, testInfo);
  try {
    const diagnostics = await prepareMotionPage(page);
    await page.goto('/');
    await waitRunning(page);
    const point = await page.evaluate(() => {
      const art = document.querySelector('#top .art');
      const rect = art.getBoundingClientRect();
      const candidates = [
        [rect.left + rect.width * 0.72, rect.top + rect.height * 0.42],
        [rect.left + rect.width * 0.8, rect.top + rect.height * 0.55],
      ];
      for (const [x, y] of candidates) {
        const hit = document.elementFromPoint(x, y);
        if (hit && !art.contains(hit)) return { x, y, insideArt: false };
      }
      return { x: rect.left + rect.width * 0.72, y: rect.top + rect.height * 0.42, insideArt: Boolean(art.contains(document.elementFromPoint(rect.left + rect.width * 0.72, rect.top + rect.height * 0.42))) };
    });
    const before = await readMotionState(page);
    await page.mouse.move(point.x, point.y);
    await page.mouse.click(point.x, point.y);
    await page.waitForTimeout(150);
    const after = await readMotionState(page);
    expect.soft(point.insideArt, '칩 영역 좌표가 칩 장식에 적중하지 않음').toBe(false);
    expect.soft(after.bg, '칩 포인터 클릭 뒤 상태 유지').toBe(before.bg);
    expect.soft(after.scrollY, '칩 포인터 클릭 뒤 scrollY 유지').toBe(before.scrollY);
    expect.soft(productForbiddenListeners((await readMotionProbe(page)).probe), '제품 포인터·스크롤·터치 금지 리스너 0').toEqual([]);
    console.log(`(c) wheel=${running.scrollResults.wheel}/${still.scrollResults.wheel} keyboard=${running.scrollResults.keyboard}/${still.scrollResults.keyboard} touch=${running.scrollResults.touch}/${still.scrollResults.touch} selection=${running.selection.length} click=${running.clickUrl}`);
  } finally {
    await context.close();
  }
});

// (d) 설정 전환: 실행 중·화면 밖·load 전후·두 설정 우선순위·조작 재생.
test('(d) 설정 전환 조합: 실행 중·화면 밖·load 전후·우선순위·paused 0객체 재생', async ({ browser }, testInfo) => {
  const { context, page } = await openMotionContext(browser, testInfo);
  try {
    const diagnostics = await prepareMotionPage(page);
    await page.goto('/');
    await waitRunning(page);
    await page.evaluate(() => window.scrollTo({ top: document.body.scrollHeight, behavior: 'instant' }));
    await waitBg(page, 'suspended', 'offscreen');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await waitBg(page, 'still', 'reduced-motion');
    const offscreenStill = await readMotionState(page);
    expect.soft(offscreenStill.alive, '화면 밖 설정 켜짐 객체 0').toBe(0);
    expect.soft(offscreenStill.button.hidden, '화면 밖 설정 켜짐 조작 숨김').toBe(true);
    expect.soft(offscreenStill.split, '화면 밖 설정 켜짐 정적 자세').toEqual(['none', 'none']);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await waitBg(page, 'paused');
    const offscreenPaused = await readAll(page);
    expect.soft(offscreenPaused.motion.alive, '화면 밖 설정 해제 paused 객체 0').toBe(0);
    expect.soft(offscreenPaused.motion.button.visible, '화면 밖 설정 해제 조작 보임').toBe(true);
    expect.soft(offscreenPaused.motion.button.pressed, '화면 밖 설정 해제 pressed=true').toBe('true');
    const playsBefore = offscreenPaused.probe.calls.play.length;
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    await page.waitForTimeout(350);
    expect.soft((await readMotionState(page)).bg, '화면 복귀 뒤에도 paused 유지(자동 재생 없음)').toBe('paused');
    expect.soft((await readAll(page)).probe.calls.play.length, '화면 복귀 뒤 자동 재생 없음').toBe(playsBefore);
    await page.locator('.motion-toggle').focus();
    await page.keyboard.press('Enter');
    await waitBg(page, 'running');
    expect.soft((await readMotionState(page)).running, '화면 밖 설정 해제 뒤 조작 재생 2/2').toBe(2);

    // 두 설정 우선순위와 하나만 해제.
    await page.emulateMedia({ reducedMotion: 'reduce', forcedColors: 'active' });
    await waitBg(page, 'still', 'forced-colors');
    const bothOn = await readMotionState(page);
    expect.soft(bothOn.alive, '두 설정 동시 객체 0').toBe(0);
    expect.soft((await readCommonState(page)).artDisplay, '강제 색상 칩 숨김').toBe('none');
    expect.soft(bothOn.button.hidden, '강제 색상 조작 숨김').toBe(true);
    await page.emulateMedia({ reducedMotion: 'reduce', forcedColors: 'none' });
    await waitBg(page, 'still', 'reduced-motion');
    expect.soft((await readCommonState(page)).artDisplay, '강제 색상만 해제 칩 표시').not.toBe('none');
    await page.emulateMedia({ reducedMotion: 'no-preference', forcedColors: 'none' });
    await waitBg(page, 'paused');
    const pausedBothOff = await readAll(page);
    expect.soft(pausedBothOff.motion.alive, '두 설정 모두 해제 paused 객체 0').toBe(0);
    expect.soft(pausedBothOff.motion.button.pressed, '두 설정 모두 해제 pressed=true').toBe('true');
    const playsBeforeReplay = pausedBothOff.probe.calls.play.length;
    await page.waitForTimeout(250);
    expect.soft((await readAll(page)).probe.calls.play.length, '두 설정 모두 해제 자동 재생 없음').toBe(playsBeforeReplay);
    await installRunningSample(page);
    await page.locator('.motion-toggle').focus();
    await page.keyboard.press('Space');
    await waitBg(page, 'running');
    expect.soft((await readRunningSample(page))?.keyframes, '두 설정 모두 해제 뒤 조작 재생 키프레임').toBeTruthy();
    await assertCommon(page, diagnostics);
    console.log(`(d) offscreenSettingReplay=true bothPriority=true artDisplay=block paused0Replay=true`);
  } finally {
    await context.close();
  }

  // load 전 설정과 모듈 실행 보류 중 설정 변화.
  const second = await openMotionContext(browser, testInfo, { media: { reducedMotion: 'reduce' } });
  try {
    const diagnostics = await preparePage(second.page);
    await second.page.goto('/');
    await waitBg(second.page, 'still', 'reduced-motion');
    expect.soft((await readMotionState(second.page)).alive, 'load 전 reduced still 객체 0').toBe(0);
    await second.page.emulateMedia({ reducedMotion: 'no-preference' });
    await waitBg(second.page, 'paused');
    expect.soft((await readMotionState(second.page)).button.visible, 'load 전 reduced 해제 조작 보임').toBe(true);
    await assertCommon(second.page, diagnostics);
  } finally {
    await second.context.close();
  }

  const third = await openMotionContext(browser, testInfo);
  try {
    const diagnostics = await preparePage(third.page);
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    let requested = false;
    await third.page.route('**/assets/v3/motion.*.js', async (route) => {
      requested = true;
      await gate;
      await route.continue();
    });
    await third.page.goto('/', { waitUntil: 'commit' });
    await waitUntil(() => requested, { timeout: 3000 });
    await third.page.emulateMedia({ reducedMotion: 'reduce' });
    release();
    await waitBg(third.page, 'still', 'reduced-motion');
    expect.soft((await readMotionState(third.page)).alive, '모듈 실행 전 설정 변화 still 객체 0').toBe(0);
    await assertCommon(third.page, diagnostics);
    console.log(`(d-load) reducedBeforeLoad=true reducedDuringModuleHold=true`);
  } finally {
    await third.context.close();
  }
});

// (d2) 모듈 실행과 load 사이에도 설정이 바뀌고 조작할 수 있다. load 뒤의 준비가 그 결정을 덮으면 안 된다.
test('(d2) load를 기다리는 동안 켰다 끈 설정: load 뒤에도 paused 유지, 먼저 누른 재생은 그대로 이어짐', async ({ browser }, testInfo) => {
  const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  for (const replayBeforeLoad of [false, true]) {
    const label = replayBeforeLoad ? 'load 전에 재생을 누름' : '아무것도 누르지 않음';
    const { context, page } = await openMotionContext(browser, testInfo);
    try {
      const diagnostics = await prepareMotionPage(page);
      let release;
      const gate = new Promise((resolve) => { release = resolve; });
      await page.route('**/held-for-load.png', async (route) => {
        await gate;
        await route.fulfill({ contentType: 'image/png', body: pixel });
      });
      // 제품에는 load를 늦추는 이미지가 없으므로 검사에서 하나 넣어 붙잡는다.
      await page.addInitScript(() => {
        document.addEventListener('DOMContentLoaded', () => {
          new Image().src = '/held-for-load.png';
        });
      });
      await page.goto('/', { waitUntil: 'commit' });
      await waitBg(page, 'loading');
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await waitBg(page, 'still', 'reduced-motion');
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      await waitBg(page, 'paused');
      if (replayBeforeLoad) {
        await page.locator('.motion-toggle').click();
        await waitBg(page, 'running');
      }
      expect.soft(await page.evaluate(() => document.readyState), `${label}: 아직 load 전`).toBe('interactive');
      const before = await readAll(page);
      expect.soft(before.probe.animations.length, `${label}: load 전 생성 수`).toBe(replayBeforeLoad ? 2 : 0);

      release();
      await page.waitForFunction(() => document.readyState === 'complete');
      await page.waitForTimeout(300);
      const after = await readAll(page);
      expect.soft(after.motion.bg, `${label}: load 뒤 상태 유지`).toBe(replayBeforeLoad ? 'running' : 'paused');
      expect.soft(after.probe.animations.length, `${label}: load 뒤 새로 만들지 않음`).toBe(before.probe.animations.length);
      expect.soft(after.probe.calls.play.length, `${label}: load 뒤 저절로 재생하지 않음`).toBe(before.probe.calls.play.length);

      if (!replayBeforeLoad) {
        await page.locator('.motion-toggle').click();
        await waitBg(page, 'running');
        expect.soft((await readMotionState(page)).running, `${label}: 누르면 재생 2/2`).toBe(2);
      }
      await assertCommon(page, diagnostics);
    } finally {
      await context.close();
    }
  }
});

// (e1) F14 설정·외부 취소: 조작 포커스 → Resume 이동(preventScroll), 링크 포커스 유지, 해제 뒤 포커스 미복원.
test('(e1) F14 설정/취소 포커스 규칙: 조작→Resume preventScroll·링크 유지·해제 뒤 미복원', async ({ browser }, testInfo) => {
  const causes = [
    { name: 'reduced', apply: (page) => page.emulateMedia({ reducedMotion: 'reduce' }), expectBg: 'still', expectReason: 'reduced-motion', release: (page) => page.emulateMedia({ reducedMotion: 'no-preference' }) },
    { name: 'forced', apply: (page) => page.emulateMedia({ forcedColors: 'active' }), expectBg: 'still', expectReason: 'forced-colors', release: (page) => page.emulateMedia({ forcedColors: 'none' }) },
    { name: 'cancel', apply: (page) => page.evaluate(() => { for (const animation of document.getAnimations()) animation.cancel(); }), expectBg: 'fallback', expectReason: 'runtime-error', release: null },
  ];
  const results = [];
  for (const cause of causes) {
    for (const focusTarget of ['button', 'resume']) {
      const { context, page } = await openMotionContext(browser, testInfo);
      try {
        const diagnostics = await preparePage(page);
        await page.goto('/');
        await waitRunning(page);
        await page.evaluate(() => window.scrollTo({ top: 10, behavior: 'instant' }));
        await page.waitForTimeout(80);
        const scrollBefore = await page.evaluate(() => window.scrollY);
        if (focusTarget === 'button') {
          await page.evaluate(() => document.querySelector('.motion-toggle').focus({ preventScroll: true }));
        } else {
          await page.evaluate(() => document.querySelector('#top .hero-links a[href="https://seoyoung-like.github.io/blueseo-resume/"]').focus({ preventScroll: true }));
        }
        const beforeFocus = await readActiveElement(page);
        expect.soft(focusTarget === 'button' ? beforeFocus.isButton : beforeFocus.isResume, `F14 ${cause.name}/${focusTarget} 사전 포커스`).toBe(true);
        expect.soft(beforeFocus.scrollY, `F14 ${cause.name}/${focusTarget} 사전 scrollY 10`).toBe(scrollBefore);
        const transitionAt = await page.evaluate(() => performance.now());
        await cause.apply(page);
        await waitBg(page, cause.expectBg, cause.expectReason);
        const afterFocus = await readActiveElement(page);
        const afterMotion = await readMotionState(page);
        expect.soft(afterMotion.bg, `F14 ${cause.name}/${focusTarget} 상태`).toBe(cause.expectBg);
        expect.soft(afterMotion.reason, `F14 ${cause.name}/${focusTarget} 사유`).toBe(cause.expectReason);
        expect.soft(afterMotion.alive, `F14 ${cause.name}/${focusTarget} 객체 0`).toBe(0);
        expect.soft(afterMotion.button.hidden, `F14 ${cause.name}/${focusTarget} 조작 숨김`).toBe(true);
        expect.soft(afterFocus.isResume, `F14 ${cause.name}/${focusTarget} activeElement=Resume`).toBe(true);
        expect.soft(afterFocus.scrollY, `F14 ${cause.name}/${focusTarget} scrollY 불변`).toBe(scrollBefore);
        if (cause.release) {
          await cause.release(page);
          await waitBg(page, 'paused');
          const released = await readActiveElement(page);
          expect.soft(released.isResume, `F14 ${cause.name}/${focusTarget} 해제 뒤 포커스 미복원(Resume 유지)`).toBe(true);
          expect.soft(released.scrollY, `F14 ${cause.name}/${focusTarget} 해제 뒤 scrollY 불변`).toBe(scrollBefore);
          expect.soft((await readMotionState(page)).button.visible, `F14 ${cause.name}/${focusTarget} 해제 뒤 조작 표시`).toBe(true);
        }
        await assertCommon(page, diagnostics);
        results.push(`${cause.name}/${focusTarget}:${afterFocus.isResume ? 'Resume' : afterFocus.tag}@${afterFocus.scrollY}`);
      } finally {
        await context.close();
      }
    }
  }
  console.log(`(e1) ${results.join(' ')}`);
});

// (e2) F14 성능 종료(실제 F11b 위치 정체 → perf): 조작/링크 포커스 두 대조.
test('(e2) F14 성능 종료 포커스 규칙: 조작→Resume preventScroll·링크 포커스 유지', async ({ browser }, testInfo) => {
  const results = [];
  for (const focusTarget of ['button', 'resume']) {
    const { context, page } = await openMotionContext(browser, testInfo);
    try {
      const diagnostics = await preparePage(page);
      await page.addInitScript(installFaultHooks);
      await page.goto('/');
      await waitRunning(page);
      await page.evaluate(() => window.scrollTo({ top: 10, behavior: 'instant' }));
      await page.waitForTimeout(80);
      const scrollBefore = await page.evaluate(() => window.scrollY);
      if (focusTarget === 'button') {
        await page.evaluate(() => document.querySelector('.motion-toggle').focus({ preventScroll: true }));
      } else {
        await page.evaluate(() => document.querySelector('#top .hero-links a[href="https://seoyoung-like.github.io/blueseo-resume/"]').focus({ preventScroll: true }));
      }
      const beforeFocus = await readActiveElement(page);
      expect.soft(focusTarget === 'button' ? beforeFocus.isButton : beforeFocus.isResume, `F14 perf/${focusTarget} 사전 포커스`).toBe(true);
      await page.evaluate(() => window.__v3Faults.startSlowPlayback());
      const reached = await waitForPage(page, () => {
        const root = document.documentElement;
        return root.getAttribute('data-bg') === 'fallback' && root.getAttribute('data-bg-reason') === 'perf';
      }, { timeout: 45000, interval: 100 });
      expect.soft(reached, `F14 perf/${focusTarget} fallback/perf 도달`).toBe(true);
      await page.waitForTimeout(80);
      const afterFocus = await readActiveElement(page);
      const afterMotion = await readMotionState(page);
      expect.soft(afterMotion.reason, `F14 perf/${focusTarget} 사유 perf`).toBe('perf');
      expect.soft(afterMotion.alive, `F14 perf/${focusTarget} 객체 0`).toBe(0);
      expect.soft(afterMotion.button.hidden, `F14 perf/${focusTarget} 조작 숨김`).toBe(true);
      expect.soft(afterFocus.isResume, `F14 perf/${focusTarget} activeElement=Resume`).toBe(true);
      expect.soft(afterFocus.scrollY, `F14 perf/${focusTarget} scrollY 불변`).toBe(scrollBefore);
      await assertCommon(page, diagnostics);
      results.push(`perf/${focusTarget}:${afterFocus.isResume ? 'Resume' : afterFocus.tag}@${afterFocus.scrollY}`);
    } finally {
      await context.close();
    }
  }
  console.log(`(e2) ${results.join(' ')}`);
});

// (f1) F12 화면 밖 일시 정지·복귀·사용자 정지 유지.
test('(f1) F12 화면 밖 일시 정지·복귀: 위치 고정·복귀 ±1단계·1000ms 시한·사용자 정지 유지', async ({ browser }, testInfo) => {
  const { context, page } = await openMotionContext(browser, testInfo);
  try {
    const diagnostics = await prepareMotionPage(page);
    await page.goto('/');
    await waitRunning(page);
    const grade = await gradeFromPage(page);
    const before = await readAll(page);
    const beforeSamples = changedPositionSamples(before.instrumentation).length;
    const hideStarted = await page.evaluate(() => {
      window.__v3HideAt = performance.now();
      window.scrollTo({ top: document.body.scrollHeight, behavior: 'instant' });
      return window.__v3HideAt;
    });
    await waitBg(page, 'suspended', 'offscreen', 3000);
    const suspendedAt = await page.evaluate(() => performance.now());
    expect.soft(suspendedAt - hideStarted, '화면 밖 pause 완료 ≤1,000ms').toBeLessThanOrEqual(1000);
    expect.soft(await waitPauseSettled(page), '화면 밖 정지 1,000ms 안 위치 확정').toBe(true);
    const suspended = await readAll(page);
    expect.soft(suspended.motion.bg, '화면 밖 data-bg suspended').toBe('suspended');
    expect.soft(suspended.motion.reason, '화면 밖 reason offscreen').toBe('offscreen');
    expect.soft(suspended.motion.alive, '화면 밖 살아 있는 객체 2').toBe(2);
    expect.soft(suspended.motion.running, '화면 밖 재생 중 0').toBe(0);
    expect.soft(suspended.motion.button.visible, '화면 밖 조작 보임').toBe(true);
    expect.soft(suspended.motion.button.pressed, '화면 밖 조작 pressed=false').toBe('false');
    const pausedSplit = suspended.motion.split;
    const pausedTime = suspended.motion.animations[0]?.currentTime;
    expect.soft(suspended.motion.animations.every((animation) => animation.playState === 'paused'), '화면 밖 두 객체 paused').toBe(true);
    const samplesAtSuspend = changedPositionSamples(suspended.instrumentation).length;
    await page.waitForTimeout(300);
    const whileSuspended = await readAll(page);
    expect.soft(changedPositionSamples(whileSuspended.instrumentation).length, '화면 밖 위치 갱신 0').toBe(samplesAtSuspend);
    expect.soft(whileSuspended.motion.animations.every((animation) => animation.currentTime === pausedTime), '화면 밖 currentTime 고정').toBe(true);
    expect.soft(whileSuspended.motion.split, '화면 밖 위치 고정').toEqual(pausedSplit);

    await installRunningSample(page);
    const resumeStarted = await page.evaluate(() => {
      window.scrollTo({ top: 0, behavior: 'instant' });
      return performance.now();
    });
    await waitBg(page, 'running', null, 3000);
    const resumedAt = await page.evaluate(() => performance.now());
    expect.soft(resumedAt - resumeStarted, '화면 밖 복귀 재개 ≤1,000ms').toBeLessThanOrEqual(1000);
    const sample = await readRunningSample(page);
    expect.soft(phaseDeltaPausedToRunning(pausedTime, sample, grade), '화면 밖 복귀 첫 위치 숨김 직전 위치 ±1단계').toBeLessThanOrEqual(1);
    expect.soft(sample?.split, '화면 밖 복귀 첫 자세 기록').toBeTruthy();
    await page.waitForTimeout(250);
    const resumed = await readAll(page);
    expect.soft(resumed.motion.running, '화면 밖 복귀 재생 중 2').toBe(2);
    expect.soft(changedPositionSamples(resumed.instrumentation).length, '화면 밖 복귀 뒤 위치 갱신 >0').toBeGreaterThan(samplesAtSuspend);

    // 사용자 정지 상태는 화면 밖 왕복 뒤에도 정지 유지.
    await page.locator('.motion-toggle').focus();
    await page.keyboard.press('Enter');
    await waitBg(page, 'paused');
    expect.soft(await waitPauseSettled(page), '사용자 정지 1,000ms 안 위치 확정').toBe(true);
    const userPaused = await readMotionState(page);
    const userPausedTime = userPaused.animations[0]?.currentTime;
    await page.evaluate(() => window.scrollTo({ top: document.body.scrollHeight, behavior: 'instant' }));
    await page.waitForTimeout(350);
    const offscreenPaused = await readMotionState(page);
    expect.soft(offscreenPaused.bg, '사용자 정지 화면 밖 paused 유지').toBe('paused');
    expect.soft(offscreenPaused.button.pressed, '사용자 정지 화면 밖 pressed=true').toBe('true');
    expect.soft(offscreenPaused.running, '사용자 정지 화면 밖 재생 중 0').toBe(0);
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    await page.waitForTimeout(350);
    const backPaused = await readMotionState(page);
    expect.soft(backPaused.bg, '사용자 정지 화면 복귀 paused 유지').toBe('paused');
    expect.soft(backPaused.animations[0]?.currentTime, '사용자 정지 화면 복귀 위치 고정').toBe(userPausedTime);
    expect.soft(backPaused.button.pressed, '사용자 정지 화면 복귀 pressed=true').toBe('true');
    await installRunningSample(page);
    await page.keyboard.press('Enter');
    await waitBg(page, 'running');
    const replaySample = await readRunningSample(page);
    expect.soft(phaseDeltaPausedToRunning(userPausedTime, replaySample, grade), '사용자 정지 재개 첫 위치 ±1단계').toBeLessThanOrEqual(1);
    await assertCommon(page, diagnostics);
    console.log(`(f1) grade=${grade} pauseMs=${(suspendedAt - hideStarted).toFixed(1)} resumeMs=${(resumedAt - resumeStarted).toFixed(1)} samplesBefore=${beforeSamples} samplesAtSuspend=${samplesAtSuspend} userPausedPreserved=true`);
  } finally {
    await context.close();
  }
});

// (f2) F12b 첫 갱신 전 앵커 화면 밖 대기: loading·조작 숨김, 4,000ms 지나도 timeout 없음, 보이면 시작.
test('(f2) F12b 첫 갱신 전 앵커 화면 밖: loading 대기·4,000ms timeout 없음·보이면 running', async ({ browser }, testInfo) => {
  // 제품은 브라우저가 앵커 위치로 옮기기를 1,500 ms까지 기다린다(plan "로딩 순서"). 보통 0.5초면 옮기지만 그리기가 멈추면 더 늦고,
  // 그때는 계약대로 아직 보이는 Hero를 먼저 재생한다. 그런 방문은 이 사례의 조건이 아니므로 다시 연다. 세 번 모두 늦으면 실패다.
  const ANCHOR_LIMIT = 1500;
  let context = null;
  try {
    let page;
    let diagnostics;
    let navStart;
    let awayMs = Infinity;
    for (let attempt = 1; attempt <= 3 && awayMs >= ANCHOR_LIMIT; attempt += 1) {
      await context?.close();
      ({ context, page } = await openMotionContext(browser, testInfo));
      diagnostics = await prepareMotionPage(page);
      await page.addInitScript(() => {
        window.addEventListener('scroll', () => {
          if (document.querySelector('#top').getBoundingClientRect().bottom <= 2) window.__v3AwayAt ??= performance.now();
        }, { passive: true });
      });
      navStart = Date.now();
      await page.goto('/#about', { waitUntil: 'load' });
      await page.waitForFunction(() => window.__v3AwayAt !== undefined, null, { timeout: 10000 });
      const { probe } = await readMotionProbe(page);
      awayMs = (await page.evaluate(() => window.__v3AwayAt)) - probe.states.find((state) => state.bg === 'loading').t;
    }
    expect(awayMs, '앵커 이동이 제품의 대기 시한 안에 옴(아니면 PC가 느려 판정할 수 없음)').toBeLessThan(ANCHOR_LIMIT);
    await waitBg(page, 'loading', null, 3000);
    const loading = await readMotionState(page);
    expect.soft(loading.bg, 'F12b 앵커 화면 밖 loading').toBe('loading');
    expect.soft(loading.button.hidden, 'F12b loading 조작 숨김').toBe(true);
    expect.soft(loading.running, 'F12b loading 재생 중 0').toBe(0);
    expect.soft(loading.alive === 0 || (loading.alive === 2 && loading.animations.every((animation) => animation.playState === 'paused')), 'F12b loading 객체 0 또는 시작 위상 정지 2').toBe(true);
    const waited = await waitUntil(async () => {
      const state = await readMotionState(page);
      return state.bg === 'loading' && Date.now() - navStart >= 4250;
    }, { timeout: 6000, interval: 100 });
    expect.soft(waited, 'F12b 4,000ms 경과에도 loading 유지(timeout 없음)').toBeTruthy();
    const stillLoading = await readMotionState(page);
    expect.soft(stillLoading.bg, 'F12b 4,000ms 뒤 loading').toBe('loading');
    expect.soft(stillLoading.reason, 'F12b timeout 사유 없음').toBeNull();
    expect.soft(stillLoading.button.hidden, 'F12b 대기 중 조작 숨김 유지').toBe(true);
    const beforeSamples = changedPositionSamples((await readMotionProbe(page)).instrumentation).length;
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    await waitBg(page, 'running', null, 4000);
    const running = await readMotionState(page);
    expect.soft(running.bg, 'F12b 보이면 running').toBe('running');
    expect.soft(running.button.visible, 'F12b running 조작 보임').toBe(true);
    expect.soft(running.running, 'F12b running 재생 중 2').toBe(2);
    await page.waitForTimeout(250);
    const after = await readAll(page);
    expect.soft(changedPositionSamples(after.instrumentation).length, 'F12b 보이기 전 위치 갱신 0, 보인 뒤 >0').toBeGreaterThan(beforeSamples);
    await assertCommon(page, diagnostics);
    console.log(`(f2) awayMs=${awayMs.toFixed(0)} loadingHeldMs=${Date.now() - navStart} beforeSamples=${beforeSamples} afterSamples=${changedPositionSamples(after.instrumentation).length}`);
  } finally {
    await context?.close();
  }
});

// (f-hidden) F12·F12b 실제 탭 전환. Playwright 페이지는 뒤 탭도 visible로 에뮬레이션하므로 openRealTab으로 실제 탭을 바꾼다.
const tabSnapshot = () => {
  const root = document.documentElement;
  const button = document.querySelector('.motion-toggle');
  return {
    now: performance.now(),
    visibility: document.visibilityState,
    bg: root.getAttribute('data-bg'),
    reason: root.getAttribute('data-bg-reason'),
    pressed: button?.getAttribute('aria-pressed') ?? null,
    buttonHidden: button?.hidden ?? null,
    playStates: document.getAnimations().map((animation) => animation.playState),
    times: document.getAnimations().map((animation) => animation.currentTime),
    errors: window.__v3Errors ?? null,
  };
};
const waitTab = (tab, visibility, bg, timeout) => waitUntil(async () => {
  const state = await tab.evaluate(tabSnapshot);
  return state.visibility === visibility && state.bg === bg ? state : null;
}, { timeout, interval: 25 });

test('(f-hidden) F12 실제 탭 전환: 숨김 1,000ms 안 정지·위치 고정, 복귀 1,000ms 안 같은 위치에서 재개, 사용자 정지 유지', async ({ browser: _unused }, testInfo) => {
  const { step } = GRADES[SCREEN_CONDITIONS[`${testInfo.project.use.viewport.width}x${testInfo.project.use.viewport.height}`].grade];
  const { browser, version } = await launchBfcacheBrowser(testInfo);
  try {
    const tab = await openRealTab(browser, testInfo, { initScripts: [installErrorProbe] });
    await tab.goto('/');
    expect(await waitTab(tab, 'visible', 'running', 6000), '앞 탭에서 running').toBeTruthy();
    let held = null;
    for (let round = 1; round <= 3; round += 1) {
      await tab.hide();
      const hidden = await waitTab(tab, 'hidden', 'suspended', 1000);
      expect.soft(hidden, `${round}회 숨김 1,000ms 안 suspended`).toBeTruthy();
      expect.soft(hidden?.reason, `${round}회 숨김 사유`).toBe('hidden');
      expect.soft(hidden?.playStates, `${round}회 숨김 객체 2·재생 중 0`).toEqual(['paused', 'paused']);
      await new Promise((resolve) => setTimeout(resolve, 400));
      const later = await tab.evaluate(tabSnapshot);
      expect.soft(later.times, `${round}회 숨김 동안 위치 고정`).toEqual(hidden?.times);
      held = later.times[0];
      const shownAt = later.now;
      await tab.show();
      const shown = await waitTab(tab, 'visible', 'running', 1000);
      expect.soft(shown, `${round}회 복귀 1,000ms 안 running`).toBeTruthy();
      expect.soft(shown?.playStates, `${round}회 복귀 재생 중 2`).toEqual(['running', 'running']);
      // 숨어 있던 시간만큼 건너뛰지 않고 멈춘 위치에서 이어진다.
      expect.soft(shown?.times[0], `${round}회 복귀 위치 ≥ 멈춘 위치`).toBeGreaterThanOrEqual(held - 0.001);
      expect.soft(shown?.times[0], `${round}회 복귀 위치 ≤ 멈춘 위치 + 복귀 뒤 경과 + 1단계`).toBeLessThanOrEqual(held + (shown?.now ?? 0) - shownAt + step);
    }
    await tab.evaluate(() => document.querySelector('.motion-toggle').click());
    expect.soft(await waitTab(tab, 'visible', 'paused', 1000), '사용자 정지').toBeTruthy();
    await tab.hide();
    expect.soft(await waitTab(tab, 'hidden', 'paused', 1000), '사용자 정지는 숨겨도 paused').toBeTruthy();
    await tab.show();
    await new Promise((resolve) => setTimeout(resolve, 300));
    const paused = await tab.evaluate(tabSnapshot);
    expect.soft([paused.visibility, paused.bg, paused.pressed], '복귀 뒤에도 사용자 정지 유지').toEqual(['visible', 'paused', 'true']);
    expect.soft(paused.playStates, '복귀 뒤 재생 중 0').toEqual(['paused', 'paused']);
    expect.soft(paused.errors, '처리되지 않은 오류 0').toEqual({ unhandled: [], errors: [] });
    await tab.close();
    console.log(`(f-hidden) version=${version} held=${held?.toFixed(1)} bg=${paused.bg}`);
  } finally {
    await closeBrowser(browser);
  }
});

test('(f-hidden2) F12b 뒤 탭에서 열린 페이지: 4,000ms가 지나도 timeout 없이 기다리고 처음 보이면 running', async ({ browser: _unused }, testInfo) => {
  const { browser } = await launchBfcacheBrowser(testInfo);
  try {
    const tab = await openRealTab(browser, testInfo, { initScripts: [installErrorProbe] });
    await tab.hide();
    await tab.goto('/');
    expect(await waitTab(tab, 'hidden', 'loading', 6000), '숨은 탭에서 loading').toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 4500));
    const waiting = await tab.evaluate(tabSnapshot);
    expect.soft([waiting.visibility, waiting.bg, waiting.reason], '4,000ms가 지나도 loading(timeout 없음)').toEqual(['hidden', 'loading', null]);
    expect.soft(waiting.buttonHidden, '숨은 동안 조작 숨김').toBe(true);
    expect.soft(waiting.playStates.filter((state) => state === 'running').length, '숨은 동안 재생 중 0').toBe(0);
    await tab.show();
    const running = await waitTab(tab, 'visible', 'running', 2000);
    expect.soft(running, '처음 보이면 running').toBeTruthy();
    expect.soft(running?.playStates, '재생 중 2').toEqual(['running', 'running']);
    expect.soft(running?.buttonHidden, '조작 표시').toBe(false);
    expect.soft(running?.errors, '처리되지 않은 오류 0').toEqual({ unhandled: [], errors: [] });
    await tab.close();
  } finally {
    await closeBrowser(browser);
  }
});

// (f3) 주소 해시: 요소를 가리키지 않거나 CSS 선택자로 쓸 수 없는 해시(추적 값·경로·한글)도 모션을 끄지 않는다.
test('(f3) 주소 해시가 CSS 선택자 문법이 아니어도 running, 페이지 안 앵커만 화면 밖 대기', async ({ browser }, testInfo) => {
  const { context } = await openMotionContext(browser, testInfo);
  try {
    const observed = [];
    for (const hash of ['#utm_source=news', '#/route', '#1', '#%EC%86%8C%EA%B0%9C', '#a%', '#missing', '#top']) {
      const page = await context.newPage();
      const diagnostics = await preparePage(page);
      await page.goto(`/${hash}`);
      await waitRunning(page).catch(() => {});
      const state = await readMotionState(page);
      expect.soft(`${state.bg}/${state.reason}`, `${hash}: running`).toBe('running/null');
      expect.soft(state.scrollY, `${hash}: 스크롤 0`).toBe(0);
      expect.soft(diagnostics.pageErrors, `${hash}: pageerror 0`).toEqual([]);
      observed.push(`${hash}=${state.bg}${state.reason ? `/${state.reason}` : ''}`);
      await page.close();
    }
    console.log(`(f3) ${observed.join(' ')}`);
  } finally {
    await context.close();
  }
});

// (f4) 재생을 시작한 프레임에 Hero가 화면을 벗어나는 경우(스크롤과 겹침). 관찰자 알림이 running 전환보다 먼저 오면
// 그 뒤로는 알림이 다시 오지 않으므로, running으로 바꿀 때 표시 조건을 다시 봐야 한다.
test('(f4) 첫 재생과 동시에 화면을 벗어나도 1,000ms 안 suspended, 돌아오면 running', async ({ browser }, testInfo) => {
  const { context, page } = await openMotionContext(browser, testInfo);
  try {
    const diagnostics = await preparePage(page);
    await page.addInitScript(() => {
      const nativePlay = Animation.prototype.play;
      const nativeRaf = window.requestAnimationFrame.bind(window);
      let left = false;
      Animation.prototype.play = function play(...args) {
        const result = nativePlay.apply(this, args);
        if (!left) {
          left = true;
          window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' });
          // 제품의 다음 프레임 콜백만 두 프레임 늦춰 관찰자 알림이 항상 먼저 오는 순서로 고정한다.
          window.requestAnimationFrame = (callback) => {
            window.requestAnimationFrame = nativeRaf;
            return nativeRaf(() => nativeRaf(() => nativeRaf(callback)));
          };
        }
        return result;
      };
    });
    await page.goto('/');
    await waitBg(page, 'suspended', 'offscreen', 3000).catch(() => {});
    const away = await readMotionState(page);
    expect.soft(away.scrollY, '화면 밖 조건').toBeGreaterThan(0);
    expect.soft(`${away.bg}/${away.reason}`, '화면 밖이면 suspended').toBe('suspended/offscreen');
    expect.soft(away.running, '화면 밖 재생 중 0').toBe(0);
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    await waitRunning(page, 1000).catch(() => {});
    const back = await readMotionState(page);
    expect.soft(`${back.bg}/${back.reason}`, '돌아오면 running').toBe('running/null');
    expect.soft(back.running, '돌아오면 재생 중 2').toBe(2);
    await assertCommon(page, diagnostics);
  } finally {
    await context.close();
  }
});

// (g1) pagehide 정리·실제 persisted pageshow 복원(실행·정지 의도 3회·fallback·still)과 3회 bfcache 왕복.
test('(g1) pagehide 정리·실제 persisted pageshow 복원: 실행/정지 의도 3회/fallback/still·문서 동일·재로드 없음', async ({ browser: _unused }, testInfo) => {
  const { browser, channel, version } = await launchBfcacheBrowser(testInfo);
  const baseURL = testInfo.project.use.baseURL;
  try {
    // 실행 중 pagehide 정리 + 4,000ms 넘게 머문 뒤 복원(시한 미적용) + 3회 정지 의도 왕복.
    const first = await openLifecyclePage(browser, testInfo);
    const { context, page, diagnostics } = first;
    try {
      await page.goto('/');
      await waitRunning(page);
      const docId = `doc-${Math.random().toString(16).slice(2)}`;
      await page.evaluate((id) => { window.__v3DocId = id; }, docId);
      const baseline = await readLifecycleProbe(page);
      expect.soft(baseline.animations.length, '기준 실행 객체 2').toBe(2);
      expect.soft(baseline.animations.every((animation) => animation.playState === 'running'), '기준 실행 재생 중 2').toBe(true);
      expect.soft(baseline.observerCount, '기준 관찰자 1').toBe(1);
      expect.soft(baseline.productListeners.includes('window:pageshow'), '기준 지속 pageshow 리스너').toBe(true);
      await page.evaluate(() => {
        window.__pagehideSnap = null;
        window.addEventListener('pagehide', () => {
          const snap = window.__v3Lifecycle.snapshot();
          window.__pagehideSnap = {
            bg: snap.bg,
            reason: snap.reason,
            animations: snap.animations.length,
            productListeners: snap.productListeners,
            observerCount: snap.observerCount,
          };
        });
      });
      const awayUrl = 'about:blank';
      await page.goto(awayUrl, { waitUntil: 'load' });
      await page.waitForTimeout(4300);
      await page.goBack({ waitUntil: 'commit', timeout: 6000 });
      await waitRunning(page, 4000);
      const restored = await readLifecycleProbe(page);
      const pagehideSnap = await page.evaluate(() => window.__pagehideSnap);
      expect.soft(restored.docId, '실행 복원 같은 문서 식별자').toBe(docId);
      expect.soft(restored.events.some((event) => event.type === 'pagehide' && event.persisted === true && event.docId === docId), '실제 pagehide persisted=true').toBe(true);
      expect.soft(restored.events.some((event) => event.type === 'pageshow' && event.persisted === true && event.docId === docId), '실제 pageshow persisted=true 같은 문서').toBe(true);
      expect.soft(pagehideSnap, 'pagehide 정리 스냅샷 기록').toBeTruthy();
      expect.soft(pagehideSnap?.animations, 'pagehide 칩 객체 0').toBe(0);
      expect.soft(pagehideSnap?.observerCount, 'pagehide 관찰자 disconnect 0').toBe(0);
      expect.soft(pagehideSnap?.productListeners, 'pagehide 지속 pageshow 외 제품 리스너 0').toEqual(['window:pageshow']);
      expect.soft(restored.bg, '4,000ms 넘긴 복원 timeout 없음 running').toBe('running');
      expect.soft(restored.reason, '복원 reason 없음').toBeNull();
      expect.soft(restored.animations.length, '복원 객체 2').toBe(2);
      expect.soft(restored.animations.every((animation) => animation.playState === 'running'), '복원 재생 중 2').toBe(true);
      expect.soft(restored.productListeners, '복원 제품 리스너 기준과 동일').toEqual(baseline.productListeners);
      expect.soft(restored.observerCount, '복원 관찰자 1').toBe(1);
      expect.soft(diagnostics.motionRequests.length, '복원까지 모듈 요청 1').toBe(1);

      // 정지 의도 보존 3회 실제 bfcache 왕복.
      await page.locator('.motion-toggle').focus();
      await page.keyboard.press('Enter');
      await waitBg(page, 'paused');
      for (let round = 0; round < 3; round += 1) {
        await page.goto(awayUrl, { waitUntil: 'load' });
        await page.goBack({ waitUntil: 'commit', timeout: 6000 });
        await waitBg(page, 'paused', null, 4000);
        const pauseRestored = await readLifecycleProbe(page);
        expect.soft(pauseRestored.docId, `정지 복원 ${round + 1} 같은 문서`).toBe(docId);
        expect.soft(pauseRestored.animations.length, `정지 복원 ${round + 1} 객체 0`).toBe(0);
        expect.soft(pauseRestored.events.filter((event) => event.type === 'pageshow' && event.persisted).length >= round + 2, `정지 복원 ${round + 1} 실제 persisted pageshow`).toBe(true);
        const button = await readMotionState(page);
        expect.soft(button.button.visible, `정지 복원 ${round + 1} 조작 보임`).toBe(true);
        expect.soft(button.button.pressed, `정지 복원 ${round + 1} pressed=true`).toBe('true');
        expect.soft(button.alive, `정지 복원 ${round + 1} 객체 0`).toBe(0);
        const expectedPausedListeners = baseline.productListeners.filter((item) => item !== 'Animation:cancel');
        expect.soft(pauseRestored.productListeners, `정지 복원 ${round + 1} 리스너 기준(객체 0)와 동일`).toEqual(expectedPausedListeners);
        expect.soft(pauseRestored.observerCount, `정지 복원 ${round + 1} 관찰자 1`).toBe(1);
        await page.locator('.motion-toggle').focus();
        await installRunningSample(page);
        await page.keyboard.press('Enter');
        await waitBg(page, 'running', null, 3000);
        const sample = await readRunningSample(page);
        const grade = sample?.keyframes === 242 ? 'Q60' : sample?.keyframes === 122 ? 'Q30' : null;
        expect.soft(grade, `정지 복원 ${round + 1} 재생 등급 키프레임`).toBeTruthy();
        if (grade) {
          expect.soft(Math.abs(sample.currentTime - GRADES[grade].start), `정지 복원 ${round + 1} 재생 시작 위상`).toBeLessThanOrEqual(GRADES[grade].step * 1.5);
        }
        await page.locator('.motion-toggle').focus();
        await page.keyboard.press('Enter');
        await waitBg(page, 'paused');
      }
      expect.soft(diagnostics.motionRequests.length, '3회 왕복 뒤 모듈 요청 1').toBe(1);
      await assertCommon(page, diagnostics);
    } finally {
      await context.close();
    }

    // fallback은 복원 뒤에도 유지.
    const fb = await openLifecyclePage(browser, testInfo);
    try {
      await fb.page.goto('/');
      await waitRunning(fb.page);
      const docId = `fb-${Math.random().toString(16).slice(2)}`;
      await fb.page.evaluate((id) => { window.__v3DocId = id; }, docId);
      await fb.page.evaluate(() => { for (const animation of document.getAnimations()) animation.cancel(); });
      await waitBg(fb.page, 'fallback', 'runtime-error');
      const before = await readLifecycleProbe(fb.page);
      await fb.page.goto('about:blank', { waitUntil: 'load' });
      await fb.page.goBack({ waitUntil: 'commit', timeout: 6000 });
      await waitBg(fb.page, 'fallback', 'runtime-error', 4000);
      const after = await readLifecycleProbe(fb.page);
      expect.soft(after.docId, 'fallback 복원 같은 문서').toBe(docId);
      expect.soft(after.bg, 'fallback 복원 유지').toBe('fallback');
      expect.soft(after.reason, 'fallback 복원 사유 유지').toBe('runtime-error');
      expect.soft(after.animations.length, 'fallback 복원 객체 0').toBe(0);
      expect.soft(after.productListeners, 'fallback 복원 리스너 pageshow 1').toEqual(['window:pageshow']);
      expect.soft(after.observerCount, 'fallback 복원 관찰자 0').toBe(0);
      expect.soft(fb.diagnostics.motionRequests.length, 'fallback 복원 모듈 요청 1').toBe(1);
      expect.soft(before.productListeners, 'fallback pagehide 전 리스너 pageshow 1').toEqual(['window:pageshow']);
      await assertCommon(fb.page, fb.diagnostics);
    } finally {
      await fb.context.close();
    }

    // still 복원 뒤 설정 해제 paused·조작 재생.
    const st = await openLifecyclePage(browser, testInfo, { media: { reducedMotion: 'reduce' } });
    try {
      await st.page.goto('/');
      await waitBg(st.page, 'still', 'reduced-motion');
      const docId = `still-${Math.random().toString(16).slice(2)}`;
      await st.page.evaluate((id) => { window.__v3DocId = id; }, docId);
      await st.page.goto('about:blank', { waitUntil: 'load' });
      await st.page.goBack({ waitUntil: 'commit', timeout: 6000 });
      await waitBg(st.page, 'still', 'reduced-motion', 4000);
      const restoredStill = await readLifecycleProbe(st.page);
      expect.soft(restoredStill.docId, 'still 복원 같은 문서').toBe(docId);
      expect.soft(restoredStill.bg, 'still 복원 유지').toBe('still');
      expect.soft(restoredStill.reason, 'still 복원 사유 유지').toBe('reduced-motion');
      expect.soft(restoredStill.animations.length, 'still 복원 객체 0').toBe(0);
      expect.soft(restoredStill.observerCount, 'still 복원 관찰자 1').toBe(1);
      await st.page.emulateMedia({ reducedMotion: 'no-preference' });
      await waitBg(st.page, 'paused');
      const paused = await readMotionState(st.page);
      expect.soft(paused.alive, 'still 복원 뒤 설정 해제 paused 객체 0').toBe(0);
      expect.soft(paused.button.visible, 'still 복원 뒤 설정 해제 조작 보임').toBe(true);
      expect.soft(paused.button.pressed, 'still 복원 뒤 설정 해제 pressed=true').toBe('true');
      await st.page.locator('.motion-toggle').focus();
      await st.page.keyboard.press('Enter');
      await waitBg(st.page, 'running');
      expect.soft((await readMotionState(st.page)).running, 'still 복원 뒤 조작 재생 2/2').toBe(2);
      expect.soft(st.diagnostics.motionRequests.length, 'still 복원 모듈 요청 1').toBe(1);
      await assertCommon(st.page, st.diagnostics);
    } finally {
      await st.context.close();
    }

    // 숨김(bfcache 왕복 중) 동안 설정 변화: 복원 시 still로 재판정, 해제하면 객체 0 paused, 조작 재생.
    const hs = await openLifecyclePage(browser, testInfo);
    try {
      await hs.page.goto('/');
      await waitRunning(hs.page);
      const docId = `hidden-setting-${Math.random().toString(16).slice(2)}`;
      await hs.page.evaluate((id) => { window.__v3DocId = id; }, docId);
      await hs.page.goto('about:blank', { waitUntil: 'load' });
      await hs.page.emulateMedia({ reducedMotion: 'reduce' });
      await hs.page.goBack({ waitUntil: 'commit', timeout: 6000 });
      await waitBg(hs.page, 'still', 'reduced-motion', 4000);
      const restored = await readLifecycleProbe(hs.page);
      expect.soft(restored.docId, '숨김 중 설정 변화 복원 같은 문서').toBe(docId);
      expect.soft(restored.bg, '숨김 중 설정 변화 복원 still').toBe('still');
      expect.soft(restored.reason, '숨김 중 설정 변화 복원 사유').toBe('reduced-motion');
      expect.soft(restored.animations.length, '숨김 중 설정 변화 복원 객체 0').toBe(0);
      expect.soft(restored.observerCount, '숨김 중 설정 변화 복원 관찰자 1').toBe(1);
      expect.soft((await readMotionState(hs.page)).button.hidden, '숨김 중 설정 변화 복원 조작 숨김').toBe(true);
      await hs.page.emulateMedia({ reducedMotion: 'no-preference' });
      await waitBg(hs.page, 'paused');
      const paused = await readMotionState(hs.page);
      expect.soft(paused.alive, '숨김 중 설정 변화 해제 paused 객체 0').toBe(0);
      expect.soft(paused.button.visible, '숨김 중 설정 변화 해제 조작 보임').toBe(true);
      expect.soft(paused.button.pressed, '숨김 중 설정 변화 해제 pressed=true').toBe('true');
      await hs.page.locator('.motion-toggle').focus();
      await hs.page.keyboard.press('Enter');
      await waitBg(hs.page, 'running');
      expect.soft((await readMotionState(hs.page)).running, '숨김 중 설정 변화 뒤 조작 재생 2/2').toBe(2);
      expect.soft(hs.diagnostics.motionRequests.length, '숨김 중 설정 변화 모듈 요청 1').toBe(1);
      await assertCommon(hs.page, hs.diagnostics);
    } finally {
      await hs.context.close();
    }
    console.log(`(g1) channel=${channel} version=${version} sameDocument=true pagehideCleanup=true pauseRoundtrips=3 fallbackPreserved=true stillRestored=true hiddenSetting=true`);
  } finally {
    await closeBrowser(browser);
  }
});

// (g2) JS 참조 관찰: 실제 정지·재생·등급 변화·숨김/복귀·bfcache에도 모듈 기원 요청 0, 초기 모듈 요청 1.
test('(g2) JS 참조 관찰: 실제 정지·재생·등급·화면 밖·bfcache에도 모듈 요청 1·범주 밖 요청 0', async ({ browser: _unused }, testInfo) => {
  const { browser, channel, version } = await launchBfcacheBrowser(testInfo);
  const baseURL = testInfo.project.use.baseURL;
  try {
    const { context, page, diagnostics } = await openLifecyclePage(browser, testInfo);
    try {
      await page.goto('/');
      await waitRunning(page);
      expect.soft(diagnostics.motionRequests.length, '초기 모듈 요청 1').toBe(1);
      const docId = `ref-${Math.random().toString(16).slice(2)}`;
      await page.evaluate((id) => { window.__v3DocId = id; }, docId);
      // 실제 정지·재생 왕복.
      await page.locator('.motion-toggle').focus();
      await page.keyboard.press('Enter');
      await waitBg(page, 'paused');
      await page.keyboard.press('Space');
      await waitBg(page, 'running');
      // 실제 등급 변화: 정밀 포인터는 뷰포트 교체, 넓은 coarse는 Q30 유지.
      const original = page.viewportSize();
      const hasTouch = testInfo.project.use.hasTouch === true;
      if (!hasTouch) {
        const opposite = OPPOSITE_VIEWPORT(original);
        await resizePage(page, opposite);
        await waitUntil(async () => {
          const count = (await readLifecycleProbe(page)).animations[0]?.keyframes;
          return count === (opposite.width <= 767 ? 122 : 242);
        }, { timeout: 3000 });
        const changed = await readLifecycleProbe(page);
        expect.soft(changed.animations[0]?.keyframes, '등급 변화 실제 키프레임').toBe(opposite.width <= 767 ? 122 : 242);
        await resizePage(page, original);
        await waitUntil(async () => (await readLifecycleProbe(page)).animations[0]?.keyframes === 242, { timeout: 3000 });
      } else {
        await resizePage(page, { width: 1440, height: 900 });
        await page.waitForTimeout(350);
        const coarseWide = await readLifecycleProbe(page);
        expect.soft(coarseWide.animations[0]?.keyframes, '넓은 coarse Q30 유지').toBe(122);
        expect.soft(coarseWide.bg, '넓은 coarse running').toBe('running');
        await resizePage(page, original);
        await page.waitForTimeout(200);
      }
      // 실제 화면 밖 숨김·복귀.
      await page.evaluate(() => window.scrollTo({ top: document.body.scrollHeight, behavior: 'instant' }));
      await waitBg(page, 'suspended', 'offscreen', 3000);
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
      await waitBg(page, 'running', null, 3000);
      // 실제 bfcache 복원(about:blank로 추가 네트워크 요청 없음).
      await page.goto('about:blank');
      await page.goBack({ waitUntil: 'commit', timeout: 6000 });
      await waitRunning(page, 4000);
      const restored = await readLifecycleProbe(page);
      expect.soft(restored.docId, 'bfcache 복원 같은 문서').toBe(docId);
      expect.soft(restored.events.some((event) => event.type === 'pagehide' && event.persisted === true && event.docId === docId), '실제 pagehide persisted').toBe(true);
      expect.soft(restored.events.some((event) => event.type === 'pageshow' && event.persisted === true && event.docId === docId), '실제 pageshow persisted').toBe(true);
      expect.soft(restored.animations.length, 'bfcache 복원 객체 2').toBe(2);
      expect.soft(restored.animations.every((animation) => animation.playState === 'running'), 'bfcache 복원 재생 중 2').toBe(true);
      expect.soft(diagnostics.motionRequests.length, '관찰 전체 모듈 요청 1').toBe(1);
      // CSS 이름은 내용이 바뀔 때마다 달라지므로 문서가 실제로 참조하는 하나만 허용한다.
      const stylesheets = await page.evaluate(() => [...document.querySelectorAll('link[rel="stylesheet"]')].map((link) => link.href));
      expect.soft(stylesheets, '문서가 참조하는 지문 CSS 1개').toEqual([expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/site\.[0-9a-f]{12}\.css$/)]);
      const sounds = await page.evaluate(() => [...document.querySelectorAll('script[defer]')].map((script) => script.src));
      expect.soft(sounds, '문서가 참조하는 배경 음악 JS 1개').toEqual([expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/assets\/v3\/sound\.[0-9a-f]{12}\.js$/)]);
      const allowed = new Set([
        baseURL + '/',
        ...stylesheets,
        ...sounds,
        baseURL + '/brand.png',
        ...diagnostics.motionRequests.map((request) => request.url),
      ]);
      const outside = diagnostics.requests.filter((url) => !allowed.has(url));
      expect.soft(outside, '관찰 중 허용 범주 밖 요청 0').toEqual([]);
      await assertCommon(page, diagnostics);
      console.log(`(g2) channel=${channel} version=${version} motionRequests=${diagnostics.motionRequests.length} totalRequests=${diagnostics.requests.length} outside=${outside.length}`);
    } finally {
      await context.close();
    }
  } finally {
    await closeBrowser(browser);
  }
});

// (h1) B-12 수명·자원 기준·heap: 실제 등급 10회, 실제 visibilitychange 10회(왕복), bfcache 3회, CDP GC 힙.
test('(h1) B-12 자원 기준: 실제 등급 10회·실제 visibilitychange 10회·bfcache 3회·CDP GC 힙 증가 한도', async ({ browser: _unused }, testInfo) => {
  test.setTimeout(240000);
  const { browser, channel, version } = await launchBfcacheBrowser(testInfo);
  const baseURL = testInfo.project.use.baseURL;
  try {
    const { context, page, diagnostics } = await openLifecyclePage(browser, testInfo);
    const heap = await createHeapProbe(page);
    const cdp = await context.newCDPSession(page);
    try {
      await page.goto('/', { waitUntil: 'commit' });
      const startedRunning = await waitRawBg(cdp, 'running', null, 5000);
      expect.soft(startedRunning, 'B-12 첫 running 도달').toBe(true);
      await page.waitForTimeout(2000);
      const docId = `b12-${Math.random().toString(16).slice(2)}`;
      await evalRaw(cdp, `window.__v3DocId = ${JSON.stringify(docId)}`);
      const baseline = await readLifecycleRaw(cdp);
      const baselineHeap = await heap.collect();
      const maxGrowth = Math.max(2 * 1024 * 1024, baselineHeap.usedSize * 0.10);
      expect.soft(baseline.animations.length, 'B-12 기준 객체 2').toBe(2);
      expect.soft(baseline.observerCount, 'B-12 기준 관찰자 1').toBe(1);
      const sections = [];
      const checkBaseline = async (label) => {
        const snap = await readLifecycleRaw(cdp);
        expect.soft(snap.animations.length, `${label} 객체 기준 2`).toBe(2);
        expect.soft(snap.animations.every((animation) => animation.playState === 'running'), `${label} 재생 중 2`).toBe(true);
        expect.soft(snap.productListeners, `${label} 제품 리스너 기준 동일`).toEqual(baseline.productListeners);
        expect.soft(snap.observerCount, `${label} 관찰자 기준 동일`).toBe(baseline.observerCount);
        return snap;
      };
      const checkHeap = async (label) => {
        const current = await heap.collect();
        const growth = current.usedSize - baselineHeap.usedSize;
        sections.push({ label, baselineUsed: baselineHeap.usedSize, used: current.usedSize, growth, limit: maxGrowth });
        expect.soft(growth, `${label} GC 뒤 JS 힙 증가 ≤ max(2MB,10%)`).toBeLessThanOrEqual(maxGrowth);
        return growth;
      };

      // (b) 정밀 포인터 context에서 실제 등급 변화 10회; 넓은 coarse는 Q30 유지 별도.
      const isPrecise = testInfo.project.use.hasTouch !== true;
      const raw = { evaluate: (expression) => evalRaw(cdp, expression) };
      let gradeChanges = 0;
      if (isPrecise) {
        const original = page.viewportSize();
        const opposite = OPPOSITE_VIEWPORT(original);
        for (let index = 0; index < 10; index += 1) {
          const target = index % 2 === 0 ? opposite : original;
          const expectedCount = target.width <= 767 ? 122 : 242;
          const beforeCount = (await readLifecycleRaw(cdp)).animations[0]?.keyframes;
          await resizePage(page, target, raw);
          const changed = await waitUntil(async () => {
            const snap = await readLifecycleRaw(cdp);
            return snap.animations.length === 2 && snap.animations.every((animation) => animation.keyframes === expectedCount && animation.playState === 'running') ? snap : null;
          }, { timeout: 3000 });
          expect.soft(changed, `등급 변화 ${index + 1} 실제 키프레임 ${expectedCount}`).toBeTruthy();
          if (beforeCount !== expectedCount) gradeChanges += 1;
        }
        expect.soft(gradeChanges, '정밀 포인터 실제 등급 변화 10회').toBe(10);
        await checkBaseline('등급 10회 뒤');
        await page.waitForTimeout(2000);
        await checkHeap('등급 10회 구간');
      } else {
        const original = page.viewportSize();
        await resizePage(page, { width: 1440, height: 900 }, raw);
        await page.waitForTimeout(350);
        const wide = await readLifecycleRaw(cdp);
        expect.soft(wide.animations.every((animation) => animation.keyframes === 122), '넓은 coarse Q30 유지').toBe(true);
        expect.soft([wide.bg, wide.reason], '넓은 coarse running').toEqual(['running', null]);
        await resizePage(page, original, raw);
        await waitUntil(async () => (await readLifecycleRaw(cdp)).animations.every((animation) => animation.keyframes === 122), { timeout: 3000 });
        await checkBaseline('넓은 coarse 확인 뒤');
      }

      // (a) 실제 visibilitychange 숨김/표시 10회: 실제 bfcache 항해에서 발생한 실제 이벤트만 센다(숨김 탭 도구 미지원은 f-hidden에 기록).
      let visibilityCycles = 0;
      for (let index = 0; index < 10; index += 1) {
        const eventStart = (await readLifecycleRaw(cdp)).events.length;
        await page.goto('about:blank', { waitUntil: 'load' });
        await page.goBack({ waitUntil: 'commit', timeout: 6000 });
        const runningAgain = await waitRawBg(cdp, 'running', null, 4000);
        expect.soft(runningAgain, `visibility 왕복 ${index + 1} running 복원`).toBe(true);
        const snap = await readLifecycleRaw(cdp);
        const fresh = snap.events.slice(eventStart);
        const hidden = fresh.some((event) => event.type === 'visibilitychange' && event.visibility === 'hidden');
        const visible = fresh.some((event) => event.type === 'visibilitychange' && event.visibility === 'visible');
        const persistedShow = fresh.some((event) => event.type === 'pageshow' && event.persisted === true && event.docId === docId);
        if (hidden && visible && persistedShow && snap.docId === docId) visibilityCycles += 1;
        expect.soft(snap.docId, `visibility 왕복 ${index + 1} 같은 문서`).toBe(docId);
        expect.soft(hidden && visible, `visibility 왕복 ${index + 1} 실제 visibilitychange hidden+visible`).toBe(true);
        await checkBaseline(`visibility 왕복 ${index + 1} 뒤`);
      }
      expect.soft(visibilityCycles, '실제 visibilitychange 숨김/표시 10회').toBe(10);
      await page.waitForTimeout(2000);
      await checkHeap('visibility 10회 구간');

      // (c) 실제 bfcache 왕복 3회(정지 의도 보존).
      await evalRaw(cdp, "document.querySelector('.motion-toggle').focus()");
      await page.keyboard.press('Enter');
      const pausedFirst = await waitRawBg(cdp, 'paused', null, 4000);
      expect.soft(pausedFirst, 'bfcache 왕복 전 사용자 정지').toBe(true);
      for (let index = 0; index < 3; index += 1) {
        await page.goto('about:blank', { waitUntil: 'load' });
        await page.goBack({ waitUntil: 'commit', timeout: 6000 });
        const pausedAgain = await waitRawBg(cdp, 'paused', null, 4000);
        expect.soft(pausedAgain, `bfcache 왕복 ${index + 1} paused 복원`).toBe(true);
        const snap = await readLifecycleRaw(cdp);
        expect.soft(snap.docId, `bfcache 왕복 ${index + 1} 같은 문서`).toBe(docId);
        expect.soft(snap.animations.length, `bfcache 왕복 ${index + 1} 정지 객체 0`).toBe(0);
        expect.soft(snap.observerCount, `bfcache 왕복 ${index + 1} 관찰자 1`).toBe(1);
        const motion = await readMotionRaw(cdp);
        expect.soft(motion.buttonVisible && motion.buttonPressed === 'true', `bfcache 왕복 ${index + 1} 조작 보임 pressed=true`).toBe(true);
        await evalRaw(cdp, "document.querySelector('.motion-toggle').focus()");
        await page.keyboard.press('Enter');
        const runningAgain = await waitRawBg(cdp, 'running', null, 3000);
        expect.soft(runningAgain, `bfcache 왕복 ${index + 1} 재생 복원`).toBe(true);
        await checkBaseline(`bfcache 왕복 ${index + 1} 재생 뒤`);
        if (index < 2) {
          await evalRaw(cdp, "document.querySelector('.motion-toggle').focus()");
          await page.keyboard.press('Enter');
          const pausedForNext = await waitRawBg(cdp, 'paused', null, 3000);
          expect.soft(pausedForNext, `bfcache 왕복 ${index + 1} 다음 회차 정지`).toBe(true);
        }
      }
      await page.waitForTimeout(2000);
      await checkHeap('bfcache 3회 구간');
      expect.soft(diagnostics.motionRequests.length, 'B-12 전체 모듈 요청 1').toBe(1);
      await assertCommon(page, diagnostics);
      console.log(`(h1) channel=${channel} version=${version} precise=${isPrecise} gradeChanges=${gradeChanges} visibilityCycles=${visibilityCycles} bfcacheRoundtrips=3 baselineHeap=${baselineHeap.usedSize} sections=${JSON.stringify(sections)}`);
    } finally {
      await cdp.detach().catch(() => {});
      await heap.detach();
      await context.close();
    }
  } finally {
    await closeBrowser(browser);
  }
});

// (h2) F15 실패 종료 3회 실제 잔여: pageshow 1 외 제품 리스너·관찰자·객체 0.
test('(h2) F15 실패 종료 3회 실제 잔여: pageshow 1 외 제품 리스너·관찰자·객체 0', async ({ browser }, testInfo) => {
  const results = [];
  for (const scenario of ['F5b', 'F7b', 'F7c']) {
    const { context, page } = await openMotionContext(browser, testInfo);
    try {
      const diagnostics = await preparePage(page);
      await addLifecycleProbe(page);
      const mobile = page.viewportSize().width <= 767;
      if (scenario === 'F5b') await page.addInitScript(installAnimateThrow, { throwOnCall: 2 });
      else if (scenario === 'F7c') {
        await page.addInitScript(installFaultHooks);
        if (mobile) await page.addInitScript(installGradeMediaControl);
      }
      await page.goto('/');
      let expectedReason = 'init-error';
      if (scenario === 'F5b') {
        await waitBg(page, 'fallback', 'init-error', 3000);
      } else if (scenario === 'F7b') {
        await waitRunning(page);
        expectedReason = 'runtime-error';
        await page.evaluate(() => {
          const bus = document.getAnimations().find((animation) => animation.effect?.target?.getAttribute('data-a') === '1');
          bus?.cancel();
        });
        await waitBg(page, 'fallback', 'runtime-error', 2000);
      } else {
        await waitRunning(page);
        expectedReason = 'runtime-error';
        await page.evaluate(() => window.__v3Faults.armCurrentTimeThrow());
        if (mobile) await page.evaluate(() => window.__v3GradeMedia.set(false));
        else await resizePage(page, OPPOSITE_VIEWPORT(page.viewportSize()));
        await waitBg(page, 'fallback', 'runtime-error', 2000);
      }
      await page.waitForTimeout(100);
      const snap = await readLifecycleProbe(page);
      expect.soft(snap.bg, `F15 ${scenario} fallback`).toBe('fallback');
      expect.soft(snap.reason, `F15 ${scenario} reason ${expectedReason}`).toBe(expectedReason);
      expect.soft(snap.animations.length, `F15 ${scenario} 객체 0`).toBe(0);
      expect.soft(snap.productListeners, `F15 ${scenario} 제품 리스너 pageshow 1`).toEqual(['window:pageshow']);
      expect.soft(snap.observerCount, `F15 ${scenario} 관찰자 0`).toBe(0);
      await assertCommon(page, diagnostics);
      results.push(`${scenario}:${snap.productListeners.join(',')}:obs${snap.observerCount}`);
    } finally {
      await context.close();
    }
  }
  console.log(`(h2) ${results.join(' ')}`);
});

// (h3) B-12(d) 10분 연속 실행·구간별 CDP GC 힙. 별도 @long 태그로 분리 실행한다.
test('(h3) B-12(d) 10분 연속 running: 객체 2·리스너/관찰자 기준·구간별 GC 힙 한도', { tag: '@long' }, async ({ browser }, testInfo) => {
  test.setTimeout(760000);
  const { context, page } = await openMotionContext(browser, testInfo);
  const heap = await createHeapProbe(page);
  try {
    const diagnostics = await preparePage(page);
    await addLifecycleProbe(page);
    await page.goto('/');
    await waitRunning(page);
    await page.waitForTimeout(2000);
    const baseline = await readLifecycleProbe(page);
    const baselineHeap = await heap.collect();
    const maxGrowth = Math.max(2 * 1024 * 1024, baselineHeap.usedSize * 0.10);
    expect.soft(baseline.animations.length, '10분 기준 객체 2').toBe(2);
    expect.soft(baseline.observerCount, '10분 기준 관찰자 1').toBe(1);
    const startedAt = Date.now();
    const states = [];
    for (let minute = 1; minute <= 10; minute += 1) {
      await page.waitForTimeout(60000);
      if (minute === 10) await page.waitForTimeout(2000);
      const snap = await readLifecycleProbe(page);
      states.push({
        minute,
        bg: snap.bg,
        reason: snap.reason,
        visibility: snap.visibility,
        animations: snap.animations.length,
        keyframes: snap.animations[0]?.keyframes ?? null,
        playStates: snap.animations.map((animation) => animation.playState),
      });
      expect.soft(snap.bg, `${minute}분 running 유지`).toBe('running');
      expect.soft(snap.reason, `${minute}분 running 사유 없음`).toBeNull();
      expect.soft(snap.animations.length, `${minute}분 객체 2`).toBe(2);
      expect.soft(snap.animations.every((animation) => animation.playState === 'running'), `${minute}분 재생 중 2`).toBe(true);
      expect.soft(snap.productListeners, `${minute}분 제품 리스너 기준 동일`).toEqual(baseline.productListeners);
      expect.soft(snap.observerCount, `${minute}분 관찰자 기준 동일`).toBe(baseline.observerCount);
      // 10분 동안 출력이 없으면 멈춘 실행과 구분할 수 없다. 분마다 상태를 남겨 바뀐 시점도 바로 보이게 한다.
      console.log(`(h3) ${testInfo.project.name} ${minute}/10분 bg=${snap.bg}/${snap.reason} keyframes=${snap.animations[0]?.keyframes ?? null}`);
    }
    const current = await heap.collect();
    const growth = current.usedSize - baselineHeap.usedSize;
    const sections = [{ minute: 10, used: current.usedSize, growth, limit: maxGrowth }];
    expect.soft(growth, '10분 종료 구간 GC 뒤 힙 증가 ≤ max(2MB,10%)').toBeLessThanOrEqual(maxGrowth);
    const elapsed = Date.now() - startedAt;
    expect.soft(elapsed, '실제 10분(600,000ms) 이상 연속 실행').toBeGreaterThanOrEqual(600000);
    expect.soft(diagnostics.motionRequests.length, '10분 모듈 요청 1').toBe(1);
    await assertCommon(page, diagnostics);
    console.log(`(h3) project=${testInfo.project.name} elapsedMs=${elapsed} baselineHeap=${baselineHeap.usedSize} maxGrowth=${maxGrowth} sections=${JSON.stringify(sections)} states=${JSON.stringify(states)}`);
  } finally {
    await heap.detach();
    await context.close();
  }
});

// (i) B-10 렌더 부담: 정확히 2 애니메이션·무한 반복 ≤2·transform만·유한 전환 ≤300ms·칩 넘침 0·회전/크기 변경.
test('(i) B-10 렌더 부담: 애니메이션 2·transform만·무한 2·칩 요소/바이트 한도·리사이즈/회전 넘침 0', async ({ browser }, testInfo) => {
  const { context, page } = await openMotionContext(browser, testInfo);
  try {
    const diagnostics = await prepareMotionPage(page);
    await page.goto('/');
    await waitRunning(page);
    const inspect = () => page.evaluate(() => {
      const animations = document.getAnimations();
      const chip = animations.map((animation) => {
        const keyframes = animation.effect.getKeyframes();
        const keys = [...new Set(keyframes.flatMap((frame) => Object.keys(frame).filter((key) => !['offset', 'computedOffset', 'easing', 'composite'].includes(key))))];
        return {
          target: animation.effect?.target?.getAttribute?.('data-a') ?? null,
          iterations: animation.effect.getTiming().iterations,
          duration: animation.effect.getTiming().duration,
          keys,
          playState: animation.playState,
        };
      });
      const art = document.querySelector('#top .art');
      const finiteCss = [];
      for (const element of document.querySelectorAll('*')) {
        for (const pseudo of [null, '::before', '::after']) {
          const style = getComputedStyle(element, pseudo);
          const durations = String(style.transitionDuration || '').split(',').map((value) => parseFloat(value) || 0);
          const animDurations = String(style.animationDuration || '').split(',').map((value) => parseFloat(value) || 0);
          if (style.transitionProperty && style.transitionProperty !== 'none' && durations.some((value) => value > 0)) {
            finiteCss.push({ kind: 'transition', max: Math.max(...durations) * 1000, infinite: false });
          }
          if (style.animationName && style.animationName !== 'none') {
            const iterations = String(style.animationIterationCount || '').split(',');
            finiteCss.push({ kind: 'animation', max: Math.max(...animDurations) * 1000, infinite: iterations.some((value) => value.trim() === 'infinite') });
          }
        }
      }
      return {
        chip,
        finiteCss,
        artElements: art ? art.querySelectorAll('*').length + 1 : 0,
        artBytes: art ? new TextEncoder().encode(new XMLSerializer().serializeToString(art)).length : 0,
        canvas: document.querySelectorAll('canvas').length,
        overflow: document.documentElement.scrollWidth - window.innerWidth,
        artOverflow: art ? Math.max(0, art.getBoundingClientRect().right - window.innerWidth, -art.getBoundingClientRect().left) : 0,
      };
    });
    const initial = await inspect();
    expect.soft(initial.chip.length, 'B-10 칩 애니메이션 정확히 2').toBe(2);
    expect.soft(initial.chip.map((item) => item.target).sort(), 'B-10 대상 BUS/CORE 2').toEqual(['1', '2']);
    expect.soft(initial.chip.every((item) => item.keys.length === 1 && item.keys[0] === 'transform'), 'B-10 애니메이션 속성 transform만').toBe(true);
    expect.soft(initial.chip.every((item) => item.iterations === Infinity), 'B-10 칩 무한 반복 2').toBe(true);
    expect.soft(initial.finiteCss.filter((item) => item.infinite), 'B-10 무한 CSS 애니메이션 0').toEqual([]);
    expect.soft(initial.finiteCss.filter((item) => item.max > 300), 'B-10 유한 전환 ≤300ms').toEqual([]);
    expect.soft(initial.artElements, 'B-10 .art 요소 ≤1,500').toBeLessThanOrEqual(1500);
    expect.soft(initial.artBytes, 'B-02 .art 직렬화 ≤150,000 B').toBeLessThanOrEqual(150000);
    expect.soft(initial.canvas, 'B-14 canvas 0').toBe(0);
    expect.soft(initial.overflow, '초기 가로 넘침 0').toBeLessThanOrEqual(0);
    expect.soft(initial.artOverflow, '초기 칩 영역 가로 넘침 0').toBeLessThanOrEqual(0);

    const original = page.viewportSize();
    const variants = [
      { width: original.height, height: original.width },
      { width: Math.min(original.width, 640), height: 360 },
      original,
    ];
    for (const variant of variants) {
      await resizePage(page, variant);
      await page.waitForTimeout(300);
      const state = await readMotionState(page);
      const info = await inspect();
      expect.soft(info.chip.length, `B-10 ${variant.width}x${variant.height} 애니메이션 2 이하/정확 2`).toBe(2);
      expect.soft(info.chip.every((item) => item.keys.length === 1 && item.keys[0] === 'transform'), `B-10 ${variant.width}x${variant.height} transform만`).toBe(true);
      expect.soft(state.bg === 'running' || state.bg === 'paused' || state.bg === 'suspended', `B-10 ${variant.width}x${variant.height} 상태 유효`).toBe(true);
      expect.soft(state.overflow, `B-10 ${variant.width}x${variant.height} 가로 넘침 0`).toBeLessThanOrEqual(0);
      expect.soft(info.artOverflow, `B-10 ${variant.width}x${variant.height} 칩 영역 넘침 0`).toBeLessThanOrEqual(0);
    }
    await resizePage(page, original);
    await waitRunning(page);
    expect.soft((await readMotionState(page)).running, '복원 뒤 재생 중 2').toBe(2);
    await assertCommon(page, diagnostics);
    console.log(`(i) artElements=${initial.artElements} artBytes=${initial.artBytes} chip=${initial.chip.length} variants=${variants.map((v) => `${v.width}x${v.height}`).join(',')}`);
  } finally {
    await context.close();
  }
});

// (j) SC-001: 프로젝트 화면 × {running, fallback, paused, reduced} 4조합(전체 4화면×2엔진=16조합/엔진).
test('(j) SC-001 4상태: 스크롤 0 Hero 문구·두 링크 경계/중심/44×44, 조작 표시 상태 경계/부재', async ({ browser }, testInfo) => {
  const states = ['running', 'fallback', 'paused', 'reduced'];
  const results = [];
  for (const stateName of states) {
    const options = stateName === 'reduced' ? { media: { reducedMotion: 'reduce' } } : {};
    const { context, page } = await openMotionContext(browser, testInfo, options);
    try {
      const diagnostics = await preparePage(page);
      if (stateName === 'fallback') await page.addInitScript(installLowEnd, { key: 'hardwareConcurrency', value: 2 });
      await page.goto('/');
      if (stateName === 'running') await waitRunning(page);
      else if (stateName === 'reduced') await waitBg(page, 'still', 'reduced-motion');
      else if (stateName === 'fallback') await waitBg(page, 'fallback', 'low-end');
      else if (stateName === 'paused') {
        await waitRunning(page);
        await page.click('.motion-toggle');
        await waitBg(page, 'paused');
      }
      const info = await page.evaluate(() => {
        const viewport = { width: window.innerWidth, height: window.innerHeight };
        const copy = document.querySelector('#top .hero-copy');
        const copyRect = copy.getBoundingClientRect();
        const links = [...document.querySelectorAll('#top a[href]')]
          .filter((anchor) => /blueseo-resume\/$/.test(anchor.href) || /^https:\/\/github\.com\/SeoYoung-like\/?$/.test(anchor.href))
          .map((anchor) => {
            const rect = anchor.getBoundingClientRect();
            const center = [rect.left + rect.width / 2, rect.top + rect.height / 2];
            const hit = document.elementFromPoint(center[0], center[1]);
            return {
              href: anchor.href,
              visible: anchor.checkVisibility({ visibilityProperty: true }),
              width: rect.width,
              height: rect.height,
              inside: rect.left >= 0 && rect.top >= 0 && rect.right <= viewport.width && rect.bottom <= viewport.height,
              centerHit: Boolean(hit && (hit === anchor || anchor.contains(hit))),
            };
          });
        const button = document.querySelector('.motion-toggle');
        const buttonRect = button?.getBoundingClientRect();
        const buttonCenter = buttonRect ? [buttonRect.left + buttonRect.width / 2, buttonRect.top + buttonRect.height / 2] : null;
        const buttonHit = buttonCenter ? document.elementFromPoint(buttonCenter[0], buttonCenter[1]) : null;
        return {
          scrollY: window.scrollY,
          overflow: document.documentElement.scrollWidth - window.innerWidth,
          copyText: copy.innerText,
          copyVisible: copy.checkVisibility({ visibilityProperty: true }),
          copyInside: copyRect.left >= 0 && copyRect.top >= 0 && copyRect.right <= viewport.width && copyRect.bottom <= viewport.height,
          links,
          button: button ? {
            hidden: button.hasAttribute('hidden'),
            visible: button.checkVisibility({ visibilityProperty: true }),
            width: buttonRect.width,
            height: buttonRect.height,
            inside: buttonRect.left >= 0 && buttonRect.top >= 0 && buttonRect.right <= viewport.width && buttonRect.bottom <= viewport.height,
            centerHit: Boolean(buttonHit && (buttonHit === button || button.contains(buttonHit))),
            pressed: button.getAttribute('aria-pressed'),
          } : null,
        };
      });
      expect.soft(info.scrollY, `${stateName} 스크롤 0`).toBe(0);
      expect.soft(info.overflow, `${stateName} 가로 넘침 0`).toBeLessThanOrEqual(0);
      expect.soft(info.copyText.includes('AI-Native Developer') && info.copyText.includes('WebCrawling'), `${stateName} Hero 문구`).toBe(true);
      expect.soft(info.copyVisible, `${stateName} Hero 문구 표시`).toBe(true);
      expect.soft(info.copyInside, `${stateName} Hero 문구 화면 안`).toBe(true);
      expect.soft(info.links.length, `${stateName} 두 링크`).toBe(2);
      for (const link of info.links) {
        expect.soft(link.visible, `${stateName} ${link.href} 표시`).toBe(true);
        expect.soft(link.width, `${stateName} ${link.href} 폭 ≥44`).toBeGreaterThanOrEqual(44);
        expect.soft(link.height, `${stateName} ${link.href} 높이 ≥44`).toBeGreaterThanOrEqual(44);
        expect.soft(link.inside, `${stateName} ${link.href} 화면 안`).toBe(true);
        expect.soft(link.centerHit, `${stateName} ${link.href} 중심점 적중`).toBe(true);
      }
      if (stateName === 'running' || stateName === 'paused') {
        expect.soft(info.button?.visible, `${stateName} 조작 보임`).toBe(true);
        expect.soft(info.button.width, `${stateName} 조작 폭 ≥44`).toBeGreaterThanOrEqual(44);
        expect.soft(info.button.height, `${stateName} 조작 높이 ≥44`).toBeGreaterThanOrEqual(44);
        expect.soft(info.button.inside, `${stateName} 조작 화면 안`).toBe(true);
        expect.soft(info.button.centerHit, `${stateName} 조작 중심점 적중`).toBe(true);
        expect.soft(info.button.pressed, `${stateName} 조작 pressed`).toBe(stateName === 'paused' ? 'true' : 'false');
      } else {
        expect.soft(info.button?.hidden, `${stateName} 조작 부재(hidden)`).toBe(true);
        expect.soft(info.button?.visible, `${stateName} 조작 비표시`).toBe(false);
      }
      const shot = await page.screenshot({ scale: 'css' });
      expect.soft(shot.length, `${stateName} 캡처 생성`).toBeGreaterThan(1000);
      await assertCommon(page, diagnostics);
      results.push(`${stateName}:links=${info.links.length}:button=${info.button?.visible ? 'visible' : 'hidden'}:shot=${shot.length}`);
    } finally {
      await context.close();
    }
  }
  console.log(`(j) viewport=${JSON.stringify(testInfo.project.use.viewport)} states=${results.join(' ')}`);
});

// (k) 위치 갱신 계측 도구: 값이 바뀐 프레임만 표본, Q30 같은 값 프레임 제외.
test('(k) 위치 갱신 계측 도구: 값이 바뀐 프레임만 표본·Q30 같은 값 프레임 표본 제외', async ({ browser }, testInfo) => {
  const { context, page } = await openMotionContext(browser, testInfo);
  try {
    const diagnostics = await prepareMotionPage(page);
    await page.goto('/');
    await waitRunning(page);
    await page.waitForTimeout(1200);
    const { instrumentation } = await readMotionProbe(page);
    // 제품은 늘 프레임을 요청하지 않으므로(D-25 r4) 계측 도구가 스스로 본 프레임 수와 비교한다.
    const { samples, frames } = instrumentation.positions;
    const changed = changedPositionSamples(instrumentation);
    expect.soft(changed.length, '위치 표본 존재').toBeGreaterThan(0);
    for (let index = 1; index < samples.length; index += 1) {
      const previous = samples[index - 1];
      const current = samples[index];
      expect.soft(current.bus !== previous.bus || current.core !== previous.core, `표본 ${index} 실제 값 변화`).toBe(true);
    }
    const grade = await gradeFromPage(page);
    if (grade === 'Q30') {
      expect.soft(changed.length, 'Q30 같은 값 프레임이 표본에서 제외됨').toBeLessThan(frames * 0.85);
    } else {
      expect.soft(changed.length, 'Q60 표본 수 ≤ 프레임 수').toBeLessThanOrEqual(frames);
    }
    await assertCommon(page, diagnostics);
    console.log(`(k) grade=${grade} frames=${frames} changedSamples=${changed.length} ratio=${(changed.length / Math.max(1, frames)).toFixed(3)}`);
  } finally {
    await context.close();
  }
});
