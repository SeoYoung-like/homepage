import { test, expect } from '@playwright/test';
import { open, stat, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestContext, SCREEN_CONDITIONS } from '../helpers/context-mode.mjs';
import { addMotionProbe, readMotionProbe } from '../helpers/motion-probe.mjs';
import { resizePage } from '../helpers/resize-page.mjs';
import { waitRunning } from '../helpers/wait-state.mjs';
import {
  MOTION_PATH_RE,
  installErrorProbe,
  installFaultHooks,
  installDelayFirstRafAfterLoad,
  installDeleteAnimate,
  installDeleteAnimationMember,
  installAnimateThrow,
  installCurrentTimeThrow,
  installLowEnd,
  installSaveData,
  installFinishedControl,
  installGradeMediaControl,
  waitForPage,
  readMotionState,
  readCommonState,
  changedPositionSamples,
  percentile95,
  runningRafRecords,
  adaptiveReadRecords,
  computeAdaptiveTimeline,
} from '../helpers/motion-faults.mjs';

// T011 실패 주입 행렬(F1~F11c, F15) 검사. plan.md "실패 주입 행렬" r2가 원본이다.
// F1·F2는 T010 기준 특성화, 나머지는 T010 최소 모션에서 실패해야 한다(Red).
// 공통 기대: 문구·두 링크 표시/중심점, 넘침 0, pageerror·unhandledrejection 0, 제품 console.error 0.
// 모든 사례는 두 엔진 × 네 화면 프로젝트에서 실행한다.

test.use({ trace: 'off' });

const RESUME = 'https://seoyoung-like.github.io/blueseo-resume/';
const GITHUB = 'https://github.com/SeoYoung-like';
const OPPOSITE_VIEWPORT = (viewport) => (viewport.width <= 767 ? { width: 1440, height: 900 } : { width: 390, height: 844 });

const viewportKey = (page) => {
  const { width, height } = page.viewportSize();
  return `${width}x${height}`;
};
const gradeFor = (page) => SCREEN_CONDITIONS[viewportKey(page)].grade;

// F11은 rAF 콜백마다 60ms 바쁜 대기를 주입해 CPU를 실제로 점유한다. 프로젝트가 병렬 실행될 때
// 여러 F11이 동시에 돌면 브라우저 프로세스 스케줄 지연만으로 +100ms 시한을 넘을 수 있으므로,
// 검사 자체를 바꾸지 않고 F11 실행 구간만 파일 잠금으로 직렬화한다(검사 전용, 제품 무관).
const PERF_LOCK = join(tmpdir(), 'blueseo-v3-f11-perf.lock');
async function withPerfLock(run, { waitMs = 240000, staleMs = 300000 } = {}) {
  const started = Date.now();
  let handle = null;
  while (!handle) {
    try {
      handle = await open(PERF_LOCK, 'wx');
      await handle.writeFile(String(process.pid));
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      try {
        const info = await stat(PERF_LOCK);
        if (Date.now() - info.mtimeMs > staleMs) {
          await unlink(PERF_LOCK).catch(() => {});
          continue;
        }
      } catch {
        // 다른 검사가 막 해제한 잠금은 다음 반복에서 다시 연다.
      }
      if (Date.now() - started > waitMs) throw new Error('F11 perf lock wait timeout');
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
  try {
    return await run();
  } finally {
    await handle.close().catch(() => {});
    await unlink(PERF_LOCK).catch(() => {});
  }
}

async function preparePage(page) {
  const diagnostics = { consoleErrors: [], pageErrors: [], motionRequests: [], motionResponses: [] };
  page.on('console', (message) => {
    if (message.type() === 'error') diagnostics.consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => diagnostics.pageErrors.push(error.message));
  page.on('request', (request) => {
    try {
      if (MOTION_PATH_RE.test(new URL(request.url()).pathname)) {
        diagnostics.motionRequests.push({ url: request.url(), type: request.resourceType() });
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

function expectStatic(motion) {
  expectStaticPose(motion);
  expect.soft(motion.button.hidden, '조작 hidden').toBe(true);
  expect.soft(motion.button.visible, '조작 비표시').toBe(false);
}

function expectStaticPose(motion) {
  expect.soft(motion.split, '두 이동판 정적 자세(transform 없음)').toEqual(['none', 'none']);
  expect.soft(motion.alive, '살아 있는 칩 애니메이션 0').toBe(0);
  expect.soft(motion.running, '재생 중 칩 애니메이션 0').toBe(0);
}

async function assertCommon(page, diagnostics, { allowConsole = null, jsEnabled = true } = {}) {
  const common = await readCommonState(page);
  expect.soft(common.copy.includes('AI-Native Developer'), 'Hero 문구 표시').toBe(true);
  expect.soft(common.links.length, 'Hero 외부 링크 정확히 2개').toBe(2);
  const hrefs = common.links.map((link) => link.href).sort();
  expect.soft(hrefs, 'Resume·GitHub 주소').toEqual([GITHUB, RESUME].sort());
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
  const remainingConsole = allowConsole
    ? diagnostics.consoleErrors.filter((text) => !allowConsole.test(text))
    : diagnostics.consoleErrors;
  expect.soft(remainingConsole, '허용 밖 console.error 0').toEqual([]);
  return common;
}

async function readAll(page) {
  const { probe, instrumentation } = await readMotionProbe(page);
  const motion = await readMotionState(page);
  return { probe, instrumentation, motion };
}

async function assertNoFurtherUpdates(page, instrumentation, label, waitMs = 280) {
  const before = changedPositionSamples(instrumentation).length;
  await page.waitForTimeout(waitMs);
  const after = (await readMotionProbe(page)).instrumentation;
  const afterCount = changedPositionSamples(after).length;
  expect.soft(afterCount, `${label}: 종료 뒤 위치 갱신 0`).toBe(before);
  return { before, afterCount };
}

async function openMotionContext(browser, testInfo, options = {}) {
  const context = await createTestContext(browser, testInfo, { mode: 'motion', baseURL: testInfo.project.use.baseURL, ...options });
  const page = await context.newPage();
  return { context, page };
}

test('(F1) JavaScript 비활성: 속성 없음·정적 자세·조작 숨김·모듈 요청 0', async ({ browser }, testInfo) => {
  const { context, page } = await openMotionContext(browser, testInfo, { mode: 'nojs' });
  try {
    const diagnostics = await preparePage(page);
    await page.goto('/', { waitUntil: 'load' });
    const motion = await readMotionState(page);
    expect.soft(motion.bg, 'F1 data-bg 없음').toBeNull();
    expect.soft(motion.reason, 'F1 data-bg-reason 없음').toBeNull();
    expectStatic(motion);
    expect.soft(diagnostics.motionRequests.length, 'F1 모듈 요청 0').toBe(0);
    await assertCommon(page, diagnostics, { jsEnabled: false });
    console.log(`(F1) nojs bg=${motion.bg} requests=${diagnostics.motionRequests.length} animations=${motion.alive} overflow=${motion.overflow}`);
  } finally {
    await context.close();
  }
});

test('(F2) 모듈 요청 실패(abort/404/MIME): 속성 없음·요청 정확히 1·정적 자세', async ({ browser }, testInfo) => {
  const causes = ['abort', '404', 'mime'];
  for (const cause of causes) {
    const { context, page } = await openMotionContext(browser, testInfo);
    try {
      const diagnostics = await prepareMotionPage(page);
      await page.route('**/assets/v3/motion.*.js', async (route) => {
        if (cause === 'abort') {
          await route.abort('failed');
          return;
        }
        if (cause === '404') {
          await route.fulfill({ status: 404, contentType: 'text/plain; charset=utf-8', body: 'missing' });
          return;
        }
        const response = await route.fetch();
        const body = await response.body();
        await route.fulfill({ status: 200, contentType: 'text/plain; charset=utf-8', body });
      });
      await page.goto('/', { waitUntil: 'load' });
      await page.waitForTimeout(200);
      const { instrumentation, motion } = await readAll(page);
      expect.soft(motion.bg, `F2 ${cause} data-bg 없음`).toBeNull();
      expect.soft(motion.reason, `F2 ${cause} reason 없음`).toBeNull();
      expectStatic(motion);
      expect.soft(diagnostics.motionRequests.length, `F2 ${cause} 모듈 요청 정확히 1`).toBe(1);
      expect.soft(instrumentation.animations.created, `F2 ${cause} animate 생성 0`).toBe(0);
      expect.soft(changedPositionSamples(instrumentation).length, `F2 ${cause} 위치 갱신 0`).toBe(0);
      await assertCommon(page, diagnostics, { allowConsole: /Failed to load (resource|module script)|MIME|404|ERR_FAILED/i });
      console.log(`(F2 ${cause}) bg=${motion.bg} requests=${diagnostics.motionRequests.length} responses=${JSON.stringify(diagnostics.motionResponses)} created=${instrumentation.animations.created}`);
    } finally {
      await context.close();
    }
  }
});

test('(F3) 모듈 6초 지연 뒤 200: 도착 전 속성 없음, 실행 직후 fallback/timeout', async ({ browser }, testInfo) => {
  const { context, page } = await openMotionContext(browser, testInfo);
  try {
    const diagnostics = await prepareMotionPage(page);
    let requestedAt = null;
    let continuedAt = null;
    await page.route('**/assets/v3/motion.*.js', async (route) => {
      requestedAt = Date.now();
      await new Promise((resolve) => setTimeout(resolve, 6000));
      continuedAt = Date.now();
      await route.continue().catch(() => {});
    });
    await page.goto('/', { waitUntil: 'commit' });
    await page.waitForSelector('#top .art');
    await expect.poll(() => Boolean(requestedAt), { message: 'F3 모듈 요청 시작', timeout: 3000 }).toBe(true);
    const before = await readMotionState(page);
    expect.soft(before.bg, 'F3 도착 전 data-bg 없음').toBeNull();
    expectStatic(before);
    const arrived = await waitForPage(page, () => {
      const root = document.documentElement;
      return root.getAttribute('data-bg') === 'fallback' && root.getAttribute('data-bg-reason') === 'timeout';
    }, { timeout: 9000, interval: 80 });
    expect.soft(arrived, 'F3 늦은 200 뒤 fallback/timeout').toBe(true);
    const { instrumentation, motion } = await readAll(page);
    expect.soft(motion.bg, 'F3 data-bg fallback').toBe('fallback');
    expect.soft(motion.reason, 'F3 reason timeout').toBe('timeout');
    expectStatic(motion);
    expect.soft(diagnostics.motionRequests.length, 'F3 모듈 요청 1(늦은 200)').toBe(1);
    expect.soft(instrumentation.animations.created, 'F3 생성 0').toBe(0);
    expect.soft(changedPositionSamples(instrumentation).length, 'F3 도착 뒤에도 위치 갱신 0').toBe(0);
    expect.soft(continuedAt - requestedAt, 'F3 6초 보류').toBeGreaterThanOrEqual(5900);
    await assertCommon(page, diagnostics);
    console.log(`(F3) heldMs=${continuedAt - requestedAt} bg=${motion.bg}/${motion.reason} requests=${diagnostics.motionRequests.length} created=${instrumentation.animations.created}`);
  } finally {
    await context.close();
  }
});

test('(F3b) 시작 시한: 첫 rAF 보류 중 4,000 ms 독립 시계에 timeout, 늦은 콜백 무효', async ({ browser }, testInfo) => {
  const { context, page } = await openMotionContext(browser, testInfo);
  try {
    const diagnostics = await prepareMotionPage(page);
    await page.addInitScript(installDelayFirstRafAfterLoad, { delayMs: 4500 });
    await page.goto('/');
    const loadingSeen = await waitForPage(page, () => document.documentElement.getAttribute('data-bg') === 'loading', { timeout: 2500, interval: 20 });
    expect.soft(loadingSeen, 'F3b 첫 rAF 보류 중 loading').toBe(true);
    const loading = await readMotionState(page);
    expect.soft(loading.bg, 'F3b loading 상태').toBe('loading');
    expectStatic(loading);
    const timedOut = await waitForPage(page, () => {
      const root = document.documentElement;
      return root.getAttribute('data-bg') === 'fallback' && root.getAttribute('data-bg-reason') === 'timeout';
    }, { timeout: 6000, interval: 20 });
    expect.soft(timedOut, 'F3b 독립 시계 4,000ms timeout').toBe(true);
    const { probe, instrumentation, motion } = await readAll(page);
    const fallbackState = probe.states.find((state) => state.bg === 'fallback' && state.reason === 'timeout');
    expect.soft(fallbackState, 'F3b timeout 전이 기록').toBeTruthy();
    if (fallbackState) {
      expect.soft(fallbackState.t, 'F3b timeout 시각 ≥ 4,000ms').toBeGreaterThanOrEqual(3950);
      expect.soft(fallbackState.t, 'F3b timeout 시각 ≤ 4,000ms + 100ms').toBeLessThanOrEqual(4100);
    }
    expect.soft(motion.bg, 'F3b data-bg fallback').toBe('fallback');
    expect.soft(motion.reason, 'F3b reason timeout').toBe('timeout');
    expectStatic(motion);
    expect.soft(instrumentation.animations.created, 'F3b 생성 0').toBe(0);
    expect.soft(changedPositionSamples(instrumentation).length, 'F3b 위치 갱신 0').toBe(0);
    const late = await waitForPage(page, () => Boolean(window.__v3DelayFault?.snapshot().lateExecutedAt), { timeout: 6500, interval: 60 });
    expect.soft(late, 'F3b 보류된 rAF 콜백 늦게 실행').toBe(true);
    const delayFault = await page.evaluate(() => window.__v3DelayFault.snapshot());
    expect.soft(delayFault.delayedRequests, 'F3b 지연 rAF 요청 1').toBe(1);
    expect.soft(delayFault.lateExecutedAt - delayFault.requestedAt, 'F3b 4,500ms 보류').toBeGreaterThanOrEqual(4400);
    await page.waitForTimeout(120);
    const afterLate = await readMotionState(page);
    expect.soft(afterLate.bg, 'F3b 늦은 콜백 뒤 상태 유지').toBe('fallback');
    expect.soft(afterLate.reason, 'F3b 늦은 콜백 뒤 사유 유지').toBe('timeout');
    expectStatic(afterLate);
    const after = await readMotionProbe(page);
    expect.soft(after.instrumentation.animations.created, 'F3b 늦은 콜백 뒤에도 생성 0').toBe(0);
    expect.soft(changedPositionSamples(after.instrumentation).length, 'F3b 늦은 콜백 뒤에도 위치 갱신 0').toBe(0);
    expect.soft(diagnostics.motionRequests.length, 'F3b 모듈 요청 1').toBe(1);
    await assertCommon(page, diagnostics);
    console.log(`(F3b) loadingAt=${probe.states.find((s) => s.bg === 'loading')?.t} timeoutAt=${fallbackState?.t} late=${delayFault.lateExecutedAt} lateDelay=${delayFault.lateExecutedAt - delayFault.requestedAt} bg=${afterLate.bg}/${afterLate.reason}`);
  } finally {
    await context.close();
  }
});

test('(F4) Web Animations 없음: 생성 전 no-animation', async ({ browser }, testInfo) => {
  const { context, page } = await openMotionContext(browser, testInfo);
  try {
    const diagnostics = await prepareMotionPage(page);
    await page.addInitScript(installDeleteAnimate);
    await page.goto('/');
    const reached = await waitForPage(page, () => {
      const root = document.documentElement;
      return root.getAttribute('data-bg') === 'fallback' && root.getAttribute('data-bg-reason') === 'no-animation';
    }, { timeout: 3000 });
    expect.soft(reached, 'F4 fallback/no-animation').toBe(true);
    const precheck = await page.evaluate(() => window.__v3Precheck);
    expect.soft(precheck?.animateType, 'F4 삭제 뒤 사전 단언 typeof Element.prototype.animate').toBe('undefined');
    expect.soft(await page.evaluate(() => typeof Element.prototype.animate), 'F4 실제 부재').toBe('undefined');
    const { instrumentation, motion } = await readAll(page);
    expect.soft(motion.bg, 'F4 data-bg fallback').toBe('fallback');
    expect.soft(motion.reason, 'F4 reason no-animation').toBe('no-animation');
    expectStatic(motion);
    expect.soft(instrumentation.animations.created, 'F4 생성 0').toBe(0);
    expect.soft(changedPositionSamples(instrumentation).length, 'F4 위치 갱신 0').toBe(0);
    expect.soft(diagnostics.motionRequests.length, 'F4 모듈 요청 1').toBe(1);
    await assertCommon(page, diagnostics);
    console.log(`(F4) precheck=${JSON.stringify(precheck)} bg=${motion.bg}/${motion.reason} created=${instrumentation.animations.created}`);
  } finally {
    await context.close();
  }
});

test('(F5) 초기화 예외 첫 생성: init-error', async ({ browser }, testInfo) => {
  const { context, page } = await openMotionContext(browser, testInfo);
  try {
    const diagnostics = await prepareMotionPage(page);
    await page.addInitScript(installAnimateThrow, { throwOnCall: 1 });
    await page.goto('/');
    const reached = await waitForPage(page, () => {
      const root = document.documentElement;
      return root.getAttribute('data-bg') === 'fallback' && root.getAttribute('data-bg-reason') === 'init-error';
    }, { timeout: 3000 });
    expect.soft(reached, 'F5 fallback/init-error').toBe(true);
    const fault = await page.evaluate(() => window.__v3AnimateFault.snapshot());
    expect.soft(fault.calls, 'F5 animate 첫 호출').toBe(1);
    expect.soft(fault.thrown, 'F5 첫 생성 예외 1').toBe(1);
    const { probe, instrumentation, motion } = await readAll(page);
    expect.soft(motion.bg, 'F5 data-bg fallback').toBe('fallback');
    expect.soft(motion.reason, 'F5 reason init-error').toBe('init-error');
    expectStatic(motion);
    expect.soft(probe.animations.length, 'F5 생성 기록 0').toBe(0);
    expect.soft(instrumentation.animations.created, 'F5 생성 0').toBe(0);
    expect.soft(instrumentation.animations.calls.cancel, 'F5 취소 0').toBe(0);
    expect.soft(changedPositionSamples(instrumentation).length, 'F5 위치 갱신 0').toBe(0);
    expect.soft(diagnostics.motionRequests.length, 'F5 모듈 요청 1').toBe(1);
    await assertCommon(page, diagnostics);
    console.log(`(F5) fault=${JSON.stringify(fault)} bg=${motion.bg}/${motion.reason} created=${instrumentation.animations.created} cancel=${instrumentation.animations.calls.cancel}`);
  } finally {
    await context.close();
  }
});

test('(F5b) 초기화 예외 두 번째 생성: 첫 객체 취소·init-error', async ({ browser }, testInfo) => {
  const { context, page } = await openMotionContext(browser, testInfo);
  try {
    const diagnostics = await prepareMotionPage(page);
    await page.addInitScript(installAnimateThrow, { throwOnCall: 2 });
    await page.goto('/');
    const reached = await waitForPage(page, () => {
      const root = document.documentElement;
      return root.getAttribute('data-bg') === 'fallback' && root.getAttribute('data-bg-reason') === 'init-error';
    }, { timeout: 3000 });
    expect.soft(reached, 'F5b fallback/init-error').toBe(true);
    // 취소 이벤트 전달이 같은 태스크 뒤에 올 수 있으므로 살아 있는 객체 계측 전에 잠시 기다린다.
    await page.waitForTimeout(80);
    const fault = await page.evaluate(() => window.__v3AnimateFault.snapshot());
    expect.soft(fault.calls, 'F5b animate 두 호출').toBe(2);
    expect.soft(fault.thrown, 'F5b 두 번째 생성 예외 1').toBe(1);
    const { probe, instrumentation, motion } = await readAll(page);
    expect.soft(motion.bg, 'F5b data-bg fallback').toBe('fallback');
    expect.soft(motion.reason, 'F5b reason init-error').toBe('init-error');
    expectStatic(motion);
    expect.soft(probe.animations.length, 'F5b 생성 1 기록').toBe(1);
    expect.soft(instrumentation.animations.created, 'F5b 생성 1').toBe(1);
    expect.soft(instrumentation.animations.active, 'F5b 살아 있는 객체 0').toBe(0);
    expect.soft(probe.calls.cancel.length, 'F5b 첫 객체 취소 1 이상').toBeGreaterThanOrEqual(1);
    expect.soft(instrumentation.animations.calls.cancel, 'F5b 취소 1').toBeGreaterThanOrEqual(1);
    expect.soft(changedPositionSamples(instrumentation).length, 'F5b 위치 갱신 0').toBe(0);
    expect.soft(diagnostics.motionRequests.length, 'F5b 모듈 요청 1').toBe(1);
    await assertCommon(page, diagnostics);
    console.log(`(F5b) fault=${JSON.stringify(fault)} bg=${motion.bg}/${motion.reason} created=${instrumentation.animations.created} cancel=${probe.calls.cancel.length}`);
  } finally {
    await context.close();
  }
});

// 설정을 풀어 온 paused에는 객체가 없어 재생할 때 처음 시작처럼 새로 만든다. 그때의 예외도 생성 단계의 예외다.
test('(F5c) 객체 없는 paused에서 재생할 때 생성 예외: init-error', async ({ browser }, testInfo) => {
  for (const [cause, install, arg] of [
    ['첫 생성', installAnimateThrow, { throwOnCall: 1 }],
    ['두 번째 생성', installAnimateThrow, { throwOnCall: 2 }],
    ['위치 설정', installCurrentTimeThrow, null],
  ]) {
    const { context, page } = await openMotionContext(browser, testInfo, { media: { reducedMotion: 'reduce' } });
    try {
      const diagnostics = await prepareMotionPage(page);
      await page.addInitScript(install, arg);
      await page.goto('/');
      expect.soft(await waitSettingsState(page, 'still', 'reduced-motion'), `F5c ${cause}: 시작 still`).toBe(true);
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      expect.soft(await waitSettingsState(page, 'paused', null), `F5c ${cause}: 해제 뒤 객체 없는 paused`).toBe(true);
      await page.locator('.motion-toggle').focus();
      await page.keyboard.press('Enter');
      await waitForPage(page, () => document.documentElement.getAttribute('data-bg') === 'fallback', { timeout: 3000 });
      const { motion } = await readAll(page);
      expect.soft(`${motion.bg}/${motion.reason}`, `F5c ${cause}: 상태와 사유`).toBe('fallback/init-error');
      expectStatic(motion);
      const focused = await page.evaluate(() => document.activeElement?.getAttribute('href') ?? null);
      expect.soft(focused, `F5c ${cause}: 조작이 숨으면 포커스는 Resume`).toBe(RESUME);
      await assertCommon(page, diagnostics);
      console.log(`(F5c) ${cause} bg=${motion.bg}/${motion.reason} alive=${motion.alive}`);
    } finally {
      await context.close();
    }
  }
});

test('(F6) 불완전한 API(pause/cancel/currentTime): 생성 전 no-animation', async ({ browser }, testInfo) => {
  for (const member of ['pause', 'cancel', 'currentTime']) {
    const { context, page } = await openMotionContext(browser, testInfo);
    try {
      const diagnostics = await prepareMotionPage(page);
      await page.addInitScript(installDeleteAnimationMember, { member });
      await page.goto('/');
      const reached = await waitForPage(page, () => {
        const root = document.documentElement;
        return root.getAttribute('data-bg') === 'fallback' && root.getAttribute('data-bg-reason') === 'no-animation';
      }, { timeout: 3000 });
      expect.soft(reached, `F6 ${member} fallback/no-animation`).toBe(true);
      const precheck = await page.evaluate(() => window.__v3Precheck);
      if (member === 'currentTime') {
        expect.soft(precheck?.currentTimeIn, 'F6 currentTime 접근자 사전 부재').toBe(false);
        expect.soft(await page.evaluate(() => 'currentTime' in Animation.prototype), 'F6 currentTime 실제 부재').toBe(false);
      } else {
        expect.soft(precheck?.[`${member}Type`], `F6 ${member} 사전 부재`).toBe('undefined');
        expect.soft(await page.evaluate((name) => typeof Animation.prototype[name], member), `F6 ${member} 실제 부재`).toBe('undefined');
      }
      const { instrumentation, motion } = await readAll(page);
      expect.soft(motion.bg, `F6 ${member} data-bg fallback`).toBe('fallback');
      expect.soft(motion.reason, `F6 ${member} reason no-animation`).toBe('no-animation');
      expectStatic(motion);
      expect.soft(instrumentation.animations.created, `F6 ${member} 생성 0`).toBe(0);
      expect.soft(changedPositionSamples(instrumentation).length, `F6 ${member} 위치 갱신 0`).toBe(0);
      expect.soft(diagnostics.motionRequests.length, `F6 ${member} 모듈 요청 1`).toBe(1);
      await assertCommon(page, diagnostics);
      console.log(`(F6 ${member}) precheck=${JSON.stringify(precheck)} bg=${motion.bg}/${motion.reason} created=${instrumentation.animations.created}`);
    } finally {
      await context.close();
    }
  }
});

test('(F7) 실행 중 외부 취소 두 판: 100ms 안 runtime-error', async ({ browser }, testInfo) => {
  const { context, page } = await openMotionContext(browser, testInfo);
  try {
    const diagnostics = await prepareMotionPage(page);
    await page.goto('/');
    await waitRunning(page);
    const observed = await page.evaluate(async () => {
      const animations = document.getAnimations();
      for (const animation of animations) animation.cancel();
      const start = performance.now();
      const deadline = start + 600;
      while (performance.now() < deadline) {
        const root = document.documentElement;
        const live = document.getAnimations();
        const split = [...document.querySelectorAll('#top .art svg[data-cue="split"]')].map((svg) => getComputedStyle(svg).transform);
        const button = document.querySelector('.motion-toggle');
        const ok = root.getAttribute('data-bg') === 'fallback'
          && root.getAttribute('data-bg-reason') === 'runtime-error'
          && live.length === 0
          && split.every((value) => value === 'none')
          && button?.hasAttribute('hidden')
          && !button.checkVisibility({ visibilityProperty: true });
        if (ok) return { ok: true, elapsed: performance.now() - start };
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
      return { ok: false, elapsed: performance.now() - start };
    });
    expect.soft(observed.ok, 'F7 100ms 안 fallback/runtime-error+정적+숨김').toBe(true);
    expect.soft(observed.elapsed, 'F7 외부 취소 100ms 시한').toBeLessThanOrEqual(100);
    // 취소 이벤트 전달이 같은 태스크 뒤에 올 수 있으므로 살아 있는 객체 계측 전에 잠시 기다린다.
    await page.waitForTimeout(80);
    const { probe, instrumentation, motion } = await readAll(page);
    expect.soft(motion.bg, 'F7 data-bg fallback').toBe('fallback');
    expect.soft(motion.reason, 'F7 reason runtime-error').toBe('runtime-error');
    expectStatic(motion);
    expect.soft(probe.animations.length, 'F7 생성 2').toBe(2);
    expect.soft(probe.calls.cancel.length, 'F7 취소 호출 2 이상').toBeGreaterThanOrEqual(2);
    expect.soft(instrumentation.animations.active, 'F7 살아 있는 객체 0').toBe(0);
    await assertNoFurtherUpdates(page, instrumentation, 'F7');
    expect.soft(diagnostics.motionRequests.length, 'F7 모듈 요청 1').toBe(1);
    await assertCommon(page, diagnostics);
    console.log(`(F7) elapsed=${observed.elapsed.toFixed(1)}ms bg=${motion.bg}/${motion.reason} created=${probe.animations.length} cancelCalls=${probe.calls.cancel.length}`);
  } finally {
    await context.close();
  }
});

test('(F7b) 실행 중 외부 취소 한 판: 남은 판 취소·100ms 안 runtime-error', async ({ browser }, testInfo) => {
  const { context, page } = await openMotionContext(browser, testInfo);
  try {
    const diagnostics = await prepareMotionPage(page);
    await page.goto('/');
    await waitRunning(page);
    const observed = await page.evaluate(async () => {
      const animations = document.getAnimations();
      const bus = animations.find((animation) => animation.effect?.target?.getAttribute('data-a') === '1');
      if (!bus) return { ok: false, elapsed: -1, reason: 'no-bus' };
      bus.cancel();
      const start = performance.now();
      const deadline = start + 600;
      while (performance.now() < deadline) {
        const root = document.documentElement;
        const live = document.getAnimations();
        const split = [...document.querySelectorAll('#top .art svg[data-cue="split"]')].map((svg) => getComputedStyle(svg).transform);
        const button = document.querySelector('.motion-toggle');
        const ok = root.getAttribute('data-bg') === 'fallback'
          && root.getAttribute('data-bg-reason') === 'runtime-error'
          && live.length === 0
          && split.every((value) => value === 'none')
          && button?.hasAttribute('hidden')
          && !button.checkVisibility({ visibilityProperty: true });
        if (ok) return { ok: true, elapsed: performance.now() - start };
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
      return { ok: false, elapsed: performance.now() - start };
    });
    expect.soft(observed.ok, 'F7b 100ms 안 fallback/runtime-error+남은 판 취소').toBe(true);
    expect.soft(observed.elapsed, 'F7b 외부 취소 100ms 시한').toBeLessThanOrEqual(100);
    // 취소 이벤트 전달이 같은 태스크 뒤에 올 수 있으므로 살아 있는 객체 계측 전에 잠시 기다린다.
    await page.waitForTimeout(80);
    const { probe, instrumentation, motion } = await readAll(page);
    expect.soft(motion.bg, 'F7b data-bg fallback').toBe('fallback');
    expect.soft(motion.reason, 'F7b reason runtime-error').toBe('runtime-error');
    expectStatic(motion);
    expect.soft(probe.animations.length, 'F7b 생성 2').toBe(2);
    expect.soft(probe.calls.cancel.length, 'F7b 취소 호출 2 이상').toBeGreaterThanOrEqual(2);
    expect.soft(instrumentation.animations.active, 'F7b 살아 있는 객체 0').toBe(0);
    await assertNoFurtherUpdates(page, instrumentation, 'F7b');
    expect.soft(diagnostics.motionRequests.length, 'F7b 모듈 요청 1').toBe(1);
    await assertCommon(page, diagnostics);
    console.log(`(F7b) elapsed=${observed.elapsed.toFixed(1)}ms bg=${motion.bg}/${motion.reason} created=${probe.animations.length} cancelCalls=${probe.calls.cancel.length}`);
  } finally {
    await context.close();
  }
});

test('(F7c) 실행 중 처리 예외: 100ms 안 runtime-error', async ({ browser }, testInfo) => {
  const { context, page } = await openMotionContext(browser, testInfo);
  try {
    const diagnostics = await prepareMotionPage(page);
    await page.addInitScript(installFaultHooks);
    const mobileProject = page.viewportSize().width <= 767;
    if (mobileProject) await page.addInitScript(installGradeMediaControl);
    await page.goto('/');
    await waitRunning(page);
    const original = page.viewportSize();
    const opposite = OPPOSITE_VIEWPORT(original);
    const armedAt = await page.evaluate(() => window.__v3Faults.armCurrentTimeThrow());
    expect.soft(Number.isFinite(armedAt), 'F7c currentTime 설정자 예외 무장').toBe(true);
    let triggerAt = null;
    if (mobileProject) {
      triggerAt = await page.evaluate(() => {
        window.__v3GradeMedia.set(false);
        return performance.now();
      });
    } else {
      await resizePage(page, opposite);
    }
    const reached = await waitForPage(page, () => {
      const root = document.documentElement;
      return root.getAttribute('data-bg') === 'fallback' && root.getAttribute('data-bg-reason') === 'runtime-error';
    }, { timeout: 2500, interval: 20 });
    expect.soft(reached, 'F7c fallback/runtime-error').toBe(true);
    // 취소 이벤트 전달이 같은 태스크 뒤에 올 수 있으므로 살아 있는 객체 계측 전에 잠시 기다린다.
    await page.waitForTimeout(80);
    const { probe, instrumentation, motion } = await readAll(page);
    const fault = await page.evaluate(() => window.__v3Faults.snapshot());
    const fallbackState = probe.states.find((state) => state.bg === 'fallback' && state.reason === 'runtime-error');
    expect.soft(fault.armedCurrentTime, 'F7c 예외 설정자 무장 기록').toBe(true);
    expect.soft(fault.currentTimeThrowAt, 'F7c currentTime 설정자 예외 발생 기록').not.toBeNull();
    if (!mobileProject) {
      expect.soft(fault.resizeCount, 'F7c 등급 조건 변화 resize 발생').toBeGreaterThanOrEqual(1);
    }
    expect.soft(fallbackState, 'F7c fallback 전이 기록').toBeTruthy();
    const startAt = mobileProject ? triggerAt : fault.resizeAt;
    if (fallbackState && startAt !== null) {
      expect.soft(fallbackState.t - startAt, 'F7c 처리 예외 100ms 시한').toBeLessThanOrEqual(100);
    }
    expect.soft(motion.bg, 'F7c data-bg fallback').toBe('fallback');
    expect.soft(motion.reason, 'F7c reason runtime-error').toBe('runtime-error');
    expectStatic(motion);
    expect.soft(probe.animations.length, 'F7c 초기 2 + 교체 시도 생성').toBeGreaterThanOrEqual(2);
    expect.soft(probe.calls.cancel.length, 'F7c 취소 호출 2 이상').toBeGreaterThanOrEqual(2);
    expect.soft(instrumentation.animations.active, 'F7c 살아 있는 객체 0').toBe(0);
    await assertNoFurtherUpdates(page, instrumentation, 'F7c');
    expect.soft(diagnostics.motionRequests.length, 'F7c 모듈 요청 1').toBe(1);
    await assertCommon(page, diagnostics);
    console.log(`(F7c) resizeAt=${fault.resizeAt} fallbackAt=${fallbackState?.t} elapsed=${fallbackState && fault.resizeAt !== null ? fallbackState.t - fault.resizeAt : null} bg=${motion.bg}/${motion.reason} created=${probe.animations.length} cancelCalls=${probe.calls.cancel.length}`);
  } finally {
    await context.close();
  }
});

test('(F7d) 정상 교체 뒤 이전 세대 거부: running 유지·상태 변화 없음', async ({ browser }, testInfo) => {
  const { context, page } = await openMotionContext(browser, testInfo);
  try {
    const diagnostics = await prepareMotionPage(page);
    await page.addInitScript(installFinishedControl);
    const mobileProject = page.viewportSize().width <= 767;
    if (mobileProject) await page.addInitScript(installGradeMediaControl);
    await page.goto('/');
    await waitRunning(page);
    const original = page.viewportSize();
    const opposite = OPPOSITE_VIEWPORT(original);
    let rejectedTotal = 0;
    for (let index = 0; index < 2; index += 1) {
      let expectedCount;
      if (mobileProject) {
        const nextDesktop = index === 0;
        await page.evaluate((matches) => window.__v3GradeMedia.set(matches), !nextDesktop);
        expectedCount = nextDesktop ? 242 : 122;
      } else {
        const target = index === 0 ? opposite : original;
        await resizePage(page, target);
        expectedCount = target.width <= 767 ? 122 : 242;
      }
      await page.waitForFunction((count) => {
        const root = document.documentElement;
        const animations = document.getAnimations();
        return root.getAttribute('data-bg') === 'running'
          && animations.length === 2
          && animations.every((animation) => animation.effect.getKeyframes().length === count && animation.playState === 'running');
      }, expectedCount, { timeout: 3000 });
      // 방금 교체로 이전 세대가 된 객체들의 finished 거부를 교체 뒤 늦게 주입한다.
      const rejected = await page.evaluate(({ start, end }) => window.__v3FinishedControl.rejectGeneration(start, end), { start: index * 2, end: index * 2 + 2 });
      rejectedTotal += rejected.length;
      await page.waitForTimeout(150);
      const afterReject = await readMotionState(page);
      expect.soft(afterReject.bg, `F7d 교체 ${index + 1} 뒤 이전 세대 거부에도 running 유지`).toBe('running');
      expect.soft(afterReject.alive, `F7d 교체 ${index + 1} 뒤 살아 있는 객체 2`).toBe(2);
      expect.soft(afterReject.running, `F7d 교체 ${index + 1} 뒤 재생 중 객체 2`).toBe(2);
      expect.soft(afterReject.button.visible, `F7d 교체 ${index + 1} 뒤 조작 표시`).toBe(true);
    }
    expect.soft(rejectedTotal, 'F7d 이전 세대 finished 거부 4건 주입').toBe(4);
    const { probe, instrumentation, motion } = await readAll(page);
    expect.soft(motion.bg, 'F7d running 유지').toBe('running');
    expect.soft(motion.reason, 'F7d reason 없음').toBeNull();
    expect.soft(motion.alive, 'F7d 살아 있는 객체 2').toBe(2);
    expect.soft(motion.running, 'F7d 재생 중 객체 2').toBe(2);
    expect.soft(motion.animations.every((animation) => animation.keyframes === (original.width <= 767 ? 122 : 242)), 'F7d 원 등급 복귀 키프레임').toBe(true);
    expect.soft(motion.button.hidden, 'F7d 조작 표시').toBe(false);
    expect.soft(motion.button.visible, 'F7d 조작 보임').toBe(true);
    expect.soft(motion.split.every((value) => value !== 'none'), 'F7d 이동판 움직임').toBe(true);
    expect.soft(probe.animations.length, 'F7d 초기 2 + 교체 4 생성').toBeGreaterThanOrEqual(6);
    expect.soft(instrumentation.animations.active, 'F7d 활성 객체 2').toBe(2);
    expect.soft(changedPositionSamples(instrumentation).length, 'F7d 위치 갱신 >0').toBeGreaterThan(0);
    expect.soft(diagnostics.motionRequests.length, 'F7d 모듈 요청 1').toBe(1);
    await assertCommon(page, diagnostics);
    console.log(`(F7d) bg=${motion.bg} alive=${motion.alive}/${motion.running} created=${probe.animations.length} keyframes=${motion.animations.map((a) => a.keyframes).join(',')} positions=${changedPositionSamples(instrumentation).length}`);
  } finally {
    await context.close();
  }
});

for (const [id, key, other] of [
  ['F8a', 'hardwareConcurrency', 'deviceMemory'],
  ['F8b', 'deviceMemory', 'hardwareConcurrency'],
]) {
  test(`(${id}) 저사양 ${key}=2 단독: low-end`, async ({ browser }, testInfo) => {
    const { context, page } = await openMotionContext(browser, testInfo);
    try {
      const diagnostics = await prepareMotionPage(page);
      await page.addInitScript(installLowEnd, { key, value: 2 });
      await page.goto('/');
      const reached = await waitForPage(page, () => {
        const root = document.documentElement;
        return root.getAttribute('data-bg') === 'fallback' && root.getAttribute('data-bg-reason') === 'low-end';
      }, { timeout: 3000 });
      expect.soft(reached, `${id} fallback/low-end`).toBe(true);
      const precheck = await page.evaluate(() => window.__v3Precheck);
      expect.soft(precheck?.[key], `${id} ${key}=2 사전 단언`).toBe(2);
      expect.soft(precheck?.[other], `${id} ${other} 정상 8 단독 조건`).toBe(8);
      const { instrumentation, motion } = await readAll(page);
      expect.soft(motion.bg, `${id} data-bg fallback`).toBe('fallback');
      expect.soft(motion.reason, `${id} reason low-end`).toBe('low-end');
      expectStatic(motion);
      expect.soft(instrumentation.animations.created, `${id} 생성 0`).toBe(0);
      expect.soft(changedPositionSamples(instrumentation).length, `${id} 위치 갱신 0`).toBe(0);
      expect.soft(diagnostics.motionRequests.length, `${id} 모듈 요청 1`).toBe(1);
      await assertCommon(page, diagnostics);
      console.log(`(${id}) precheck=${JSON.stringify(precheck)} bg=${motion.bg}/${motion.reason} created=${instrumentation.animations.created}`);
    } finally {
      await context.close();
    }
  });
}

test('(F9) 데이터 절약 saveData=true: save-data', async ({ browser }, testInfo) => {
  const { context, page } = await openMotionContext(browser, testInfo);
  try {
    const diagnostics = await prepareMotionPage(page);
    await page.addInitScript(installSaveData);
    await page.goto('/');
    const reached = await waitForPage(page, () => {
      const root = document.documentElement;
      return root.getAttribute('data-bg') === 'fallback' && root.getAttribute('data-bg-reason') === 'save-data';
    }, { timeout: 3000 });
    expect.soft(reached, 'F9 fallback/save-data').toBe(true);
    const precheck = await page.evaluate(() => window.__v3Precheck);
    expect.soft(precheck?.saveData, 'F9 saveData=true 사전 단언').toBe(true);
    const { instrumentation, motion } = await readAll(page);
    expect.soft(motion.bg, 'F9 data-bg fallback').toBe('fallback');
    expect.soft(motion.reason, 'F9 reason save-data').toBe('save-data');
    expectStatic(motion);
    expect.soft(instrumentation.animations.created, 'F9 생성 0').toBe(0);
    expect.soft(changedPositionSamples(instrumentation).length, 'F9 위치 갱신 0').toBe(0);
    expect.soft(diagnostics.motionRequests.length, 'F9 모듈 요청 1').toBe(1);
    await assertCommon(page, diagnostics);
    console.log(`(F9) precheck=${JSON.stringify(precheck)} bg=${motion.bg}/${motion.reason} created=${instrumentation.animations.created}`);
  } finally {
    await context.close();
  }
});

// 상태·사유·정지 자세·조작이 모두 맞은 시각(Date.now)을 페이지가 직접 적는다. 2초 안에 맞지 않으면 null.
// 밖에서 왕복하며 확인하면 바쁜 PC의 통신 지연까지 제품 시간으로 잡힌다.
function settingsSettledAt(page, bg, reason, { artHidden = null } = {}) {
  return page.evaluate(async (expected) => {
    const root = document.documentElement;
    const button = document.querySelector('.motion-toggle');
    const plates = [...document.querySelectorAll('#top .art svg[data-cue="split"]')];
    const paused = expected.bg === 'paused';
    const deadline = performance.now() + 2000;
    while (performance.now() < deadline) {
      const artDisplay = getComputedStyle(document.querySelector('#top .art')).display;
      if (root.getAttribute('data-bg') === expected.bg
        && root.getAttribute('data-bg-reason') === expected.reason
        && document.getAnimations().length === 0
        && plates.length === 2
        && plates.every((plate) => getComputedStyle(plate).transform === 'none')
        && button.hidden === !paused
        && button.checkVisibility({ visibilityProperty: true }) === paused
        && (!paused || (button.getAttribute('aria-pressed') === 'true' && button.title === '움직임 재생'))
        && (expected.artHidden === null || (artDisplay === 'none') === expected.artHidden)) return Date.now();
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
    return null;
  }, { bg, reason, artHidden });
}

const waitSettingsState = async (...args) => (await settingsSettledAt(...args)) !== null;

// B-13 설정 전환 시한: emulateMedia가 돌아온 때부터 잰다. 그 전에 이미 맞았으면 음수다.
// 막 띄운 브라우저는 첫 화면을 그리는 동안 change 이벤트를 0.2~0.8초 미룬다(제품은 이벤트를 받고 1 ms 안에 바꾼다).
// 그래서 프레임이 고르게 나온 뒤에 전환한다. 2초 안에 고르지 않으면 제품이 바쁜 것일 수 있으므로 그대로 잰다.
async function measureSettingsTransition(page, action, bg, reason, options) {
  await page.evaluate(async () => {
    const giveUpAt = performance.now() + 2000;
    let last = performance.now();
    let even = 0;
    while (even < 5 && last < giveUpAt) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
      const now = performance.now();
      even = now - last < 34 ? even + 1 : 0;
      last = now;
    }
  });
  const settling = settingsSettledAt(page, bg, reason, options);
  await action();
  const started = Date.now();
  const settledAt = await settling;
  return { ok: settledAt !== null, elapsed: settledAt === null ? Infinity : settledAt - started };
}

test('(F10) 모션 감소 시작·실행 중·해제: still/reduced-motion·paused 0/0 무자동재생', async ({ browser }, testInfo) => {
  // 시작 시 모션 감소
  {
    const { context, page } = await openMotionContext(browser, testInfo, { media: { reducedMotion: 'reduce' } });
    try {
      const diagnostics = await prepareMotionPage(page);
      await page.goto('/');
      const initial = await waitSettingsState(page, 'still', 'reduced-motion');
      expect.soft(initial, 'F10 시작 still/reduced-motion').toBe(true);
      let { probe, instrumentation, motion } = await readAll(page);
      expect.soft(motion.bg, 'F10 시작 data-bg still').toBe('still');
      expect.soft(motion.reason, 'F10 시작 reason reduced-motion').toBe('reduced-motion');
      expectStatic(motion);
      expect.soft(instrumentation.animations.created, 'F10 시작 생성 0').toBe(0);
      expect.soft(changedPositionSamples(instrumentation).length, 'F10 시작 위치 갱신 0').toBe(0);
      const released = await measureSettingsTransition(
        page,
        () => page.emulateMedia({ reducedMotion: 'no-preference', forcedColors: 'none' }),
        'paused',
        null,
      );
      expect.soft(released.ok, 'F10 시작 해제 paused 0/0·조작 보임').toBe(true);
      expect.soft(released.elapsed, 'F10 해제 100ms 시한').toBeLessThanOrEqual(100);
      await page.waitForTimeout(300);
      ({ probe, instrumentation, motion } = await readAll(page));
      expect.soft(motion.bg, 'F10 해제 뒤 paused 유지(자동 재생 없음)').toBe('paused');
      expect.soft(motion.reason, 'F10 paused reason 없음').toBeNull();
      expectStaticPose(motion);
      expect.soft(motion.button.hidden, 'F10 paused 조작 표시').toBe(false);
      expect.soft(motion.button.visible, 'F10 paused 조작 보임').toBe(true);
      expect.soft(motion.button.pressed, 'F10 paused 눌림 true').toBe('true');
      expect.soft(motion.button.title, 'F10 paused title 재생').toBe('움직임 재생');
      expect.soft(probe.calls.play.length, 'F10 해제 뒤 재생 호출 0').toBe(0);
      expect.soft(instrumentation.animations.created, 'F10 해제 뒤 생성 0').toBe(0);
      expect.soft(changedPositionSamples(instrumentation).length, 'F10 해제 뒤 위치 갱신 0').toBe(0);
      expect.soft(diagnostics.motionRequests.length, 'F10 시작 모듈 요청 1').toBe(1);
      await assertCommon(page, diagnostics);
      console.log(`(F10 initial) releasedElapsed=${released.elapsed}ms bg=${motion.bg} created=${instrumentation.animations.created} playCalls=${probe.calls.play.length}`);
    } finally {
      await context.close();
    }
  }
  // 실행 중 모션 감소 켜짐 → 해제
  {
    const { context, page } = await openMotionContext(browser, testInfo);
    try {
      const diagnostics = await prepareMotionPage(page);
      await page.goto('/');
      await waitRunning(page);
      const before = await readAll(page);
      const playBefore = before.probe.calls.play.length;
      const on = await measureSettingsTransition(
        page,
        () => page.emulateMedia({ reducedMotion: 'reduce', forcedColors: 'none' }),
        'still',
        'reduced-motion',
      );
      expect.soft(on.ok, 'F10 실행 중 still/reduced-motion').toBe(true);
      expect.soft(on.elapsed, 'F10 실행 중 전환 100ms 시한').toBeLessThanOrEqual(100);
      const stillState = await readAll(page);
      expect.soft(stillState.motion.bg, 'F10 실행 중 data-bg still').toBe('still');
      expect.soft(stillState.motion.reason, 'F10 실행 중 reason reduced-motion').toBe('reduced-motion');
      expectStatic(stillState.motion);
      expect.soft(stillState.probe.calls.cancel.length, 'F10 실행 중 취소 2 이상').toBeGreaterThanOrEqual(2);
      const positionsAtStill = changedPositionSamples(stillState.instrumentation).length;
      await page.waitForTimeout(260);
      const stillLater = await readMotionProbe(page);
      expect.soft(changedPositionSamples(stillLater.instrumentation).length, 'F10 still 뒤 위치 갱신 0').toBe(positionsAtStill);
      const off = await measureSettingsTransition(
        page,
        () => page.emulateMedia({ reducedMotion: 'no-preference', forcedColors: 'none' }),
        'paused',
        null,
      );
      expect.soft(off.ok, 'F10 실행 중 해제 paused 0/0').toBe(true);
      expect.soft(off.elapsed, 'F10 실행 중 해제 100ms 시한').toBeLessThanOrEqual(100);
      await page.waitForTimeout(300);
      const after = await readAll(page);
      expect.soft(after.motion.bg, 'F10 해제 뒤 paused 유지').toBe('paused');
      expectStaticPose(after.motion);
      expect.soft(after.motion.button.hidden, 'F10 해제 뒤 조작 표시').toBe(false);
      expect.soft(after.motion.button.visible, 'F10 해제 뒤 조작 보임').toBe(true);
      expect.soft(after.motion.button.pressed, 'F10 해제 뒤 눌림 true').toBe('true');
      expect.soft(after.probe.calls.play.length, 'F10 해제 뒤 자동 재생 없음').toBe(playBefore);
      expect.soft(changedPositionSamples(after.instrumentation).length, 'F10 해제 뒤 위치 갱신 0 유지').toBe(positionsAtStill);
      expect.soft(diagnostics.motionRequests.length, 'F10 실행 중 모듈 요청 1').toBe(1);
      await assertCommon(page, diagnostics);
      console.log(`(F10 running) onElapsed=${on.elapsed}ms offElapsed=${off.elapsed}ms bg=${after.motion.bg} created=${after.probe.animations.length} cancelCalls=${after.probe.calls.cancel.length} playCalls=${after.probe.calls.play.length}`);
    } finally {
      await context.close();
    }
  }
});

test('(F10b) 강제 색상 시작·실행 중·해제: still/forced-colors·칩 숨김·paused', async ({ browser }, testInfo) => {
  {
    const { context, page } = await openMotionContext(browser, testInfo, { media: { forcedColors: 'active' } });
    try {
      const diagnostics = await prepareMotionPage(page);
      await page.goto('/');
      const initial = await waitSettingsState(page, 'still', 'forced-colors', { artHidden: true });
      expect.soft(initial, 'F10b 시작 still/forced-colors·칩 숨김').toBe(true);
      let { instrumentation, motion } = await readAll(page);
      const common = await readCommonState(page);
      expect.soft(common.artDisplay, 'F10b 시작 칩 display none').toBe('none');
      expect.soft(motion.bg, 'F10b 시작 data-bg still').toBe('still');
      expect.soft(motion.reason, 'F10b 시작 reason forced-colors').toBe('forced-colors');
      expectStatic(motion);
      expect.soft(instrumentation.animations.created, 'F10b 시작 생성 0').toBe(0);
      expect.soft(changedPositionSamples(instrumentation).length, 'F10b 시작 위치 갱신 0').toBe(0);
      const released = await measureSettingsTransition(
        page,
        () => page.emulateMedia({ forcedColors: 'none', reducedMotion: 'no-preference' }),
        'paused',
        null,
        { artHidden: false },
      );
      expect.soft(released.ok, 'F10b 시작 해제 paused·조작 보임·칩 복귀').toBe(true);
      expect.soft(released.elapsed, 'F10b 해제 100ms 시한').toBeLessThanOrEqual(100);
      await page.waitForTimeout(300);
      ({ instrumentation, motion } = await readAll(page));
      expect.soft(motion.bg, 'F10b 해제 뒤 paused 유지').toBe('paused');
      expectStaticPose(motion);
      expect.soft(motion.button.hidden, 'F10b paused 조작 표시').toBe(false);
      expect.soft(motion.button.visible, 'F10b paused 조작 보임').toBe(true);
      expect.soft(motion.button.pressed, 'F10b paused 눌림 true').toBe('true');
      expect.soft(instrumentation.animations.created, 'F10b 해제 뒤 생성 0').toBe(0);
      await assertCommon(page, diagnostics);
      console.log(`(F10b initial) releasedElapsed=${released.elapsed}ms bg=${motion.bg} artDisplay=${(await readCommonState(page)).artDisplay}`);
    } finally {
      await context.close();
    }
  }
  {
    const { context, page } = await openMotionContext(browser, testInfo);
    try {
      const diagnostics = await prepareMotionPage(page);
      await page.goto('/');
      await waitRunning(page);
      const before = await readAll(page);
      const playBefore = before.probe.calls.play.length;
      const on = await measureSettingsTransition(
        page,
        () => page.emulateMedia({ forcedColors: 'active', reducedMotion: 'no-preference' }),
        'still',
        'forced-colors',
        { artHidden: true },
      );
      expect.soft(on.ok, 'F10b 실행 중 still/forced-colors·칩 숨김').toBe(true);
      expect.soft(on.elapsed, 'F10b 실행 중 전환 100ms 시한').toBeLessThanOrEqual(100);
      const stillState = await readAll(page);
      expect.soft(stillState.motion.bg, 'F10b 실행 중 data-bg still').toBe('still');
      expect.soft(stillState.motion.reason, 'F10b 실행 중 reason forced-colors').toBe('forced-colors');
      expectStatic(stillState.motion);
      expect.soft((await readCommonState(page)).artDisplay, 'F10b 실행 중 칩 display none').toBe('none');
      expect.soft(stillState.probe.calls.cancel.length, 'F10b 실행 중 취소 2 이상').toBeGreaterThanOrEqual(2);
      const positionsAtStill = changedPositionSamples(stillState.instrumentation).length;
      await page.waitForTimeout(260);
      expect.soft(changedPositionSamples((await readMotionProbe(page)).instrumentation).length, 'F10b still 뒤 위치 갱신 0').toBe(positionsAtStill);
      const off = await measureSettingsTransition(
        page,
        () => page.emulateMedia({ forcedColors: 'none', reducedMotion: 'no-preference' }),
        'paused',
        null,
        { artHidden: false },
      );
      expect.soft(off.ok, 'F10b 실행 중 해제 paused·조작 보임·칩 복귀').toBe(true);
      expect.soft(off.elapsed, 'F10b 실행 중 해제 100ms 시한').toBeLessThanOrEqual(100);
      await page.waitForTimeout(300);
      const after = await readAll(page);
      expect.soft(after.motion.bg, 'F10b 해제 뒤 paused 유지').toBe('paused');
      expectStaticPose(after.motion);
      expect.soft(changedPositionSamples(after.instrumentation).length, 'F10b 해제 뒤 위치 갱신 0 유지').toBe(positionsAtStill);
      expect.soft(after.motion.button.hidden, 'F10b 해제 뒤 조작 표시').toBe(false);
      expect.soft(after.motion.button.visible, 'F10b 해제 뒤 조작 보임').toBe(true);
      expect.soft(after.motion.button.pressed, 'F10b 해제 뒤 눌림 true').toBe('true');
      expect.soft(after.probe.calls.play.length, 'F10b 해제 뒤 자동 재생 없음').toBe(playBefore);
      expect.soft((await readCommonState(page)).artDisplay, 'F10b 해제 뒤 칩 복귀').not.toBe('none');
      await assertCommon(page, diagnostics);
      console.log(`(F10b running) onElapsed=${on.elapsed}ms offElapsed=${off.elapsed}ms bg=${after.motion.bg} created=${after.probe.animations.length} cancelCalls=${after.probe.calls.cancel.length} playCalls=${after.probe.calls.play.length}`);
    } finally {
      await context.close();
    }
  }
});

test('(F10c) 두 설정 중 하나만 해제: still/reduced-motion 유지', async ({ browser }, testInfo) => {
  const { context, page } = await openMotionContext(browser, testInfo, { media: { reducedMotion: 'reduce', forcedColors: 'active' } });
  try {
    const diagnostics = await prepareMotionPage(page);
    await page.goto('/');
    const initial = await waitSettingsState(page, 'still', 'forced-colors');
    expect.soft(initial, 'F10c 둘 다 켜짐 forced-colors 우선').toBe(true);
    const oneOff = await measureSettingsTransition(
      page,
      () => page.emulateMedia({ forcedColors: 'none', reducedMotion: 'reduce' }),
      'still',
      'reduced-motion',
    );
    expect.soft(oneOff.ok, 'F10c 강제 색상만 해제 still/reduced-motion 유지').toBe(true);
    expect.soft(oneOff.elapsed, 'F10c 설정 전환 100ms 시한').toBeLessThanOrEqual(100);
    const stillState = await readAll(page);
    expect.soft(stillState.motion.bg, 'F10c data-bg still').toBe('still');
    expect.soft(stillState.motion.reason, 'F10c reason reduced-motion').toBe('reduced-motion');
    expectStatic(stillState.motion);
    expect.soft(stillState.instrumentation.animations.created, 'F10c 생성 0').toBe(0);
    expect.soft(changedPositionSamples(stillState.instrumentation).length, 'F10c 위치 갱신 0').toBe(0);
    const allOff = await measureSettingsTransition(
      page,
      () => page.emulateMedia({ forcedColors: 'none', reducedMotion: 'no-preference' }),
      'paused',
      null,
    );
    expect.soft(allOff.ok, 'F10c 모두 해제 paused 0/0').toBe(true);
    await page.waitForTimeout(300);
    const after = await readAll(page);
    expect.soft(after.motion.bg, 'F10c paused 유지').toBe('paused');
    expectStaticPose(after.motion);
    expect.soft(after.motion.button.hidden, 'F10c paused 조작 표시').toBe(false);
    expect.soft(after.motion.button.visible, 'F10c paused 조작 보임').toBe(true);
    expect.soft(after.motion.button.pressed, 'F10c paused 눌림 true').toBe('true');
    expect.soft(after.probe.calls.play.length, 'F10c 자동 재생 없음').toBe(0);
    expect.soft(after.instrumentation.animations.created, 'F10c 생성 0 유지').toBe(0);
    await assertCommon(page, diagnostics);
    console.log(`(F10c) oneOffElapsed=${oneOff.elapsed}ms allOffElapsed=${allOff.elapsed}ms bg=${after.motion.bg} created=${after.instrumentation.animations.created}`);
  } finally {
    await context.close();
  }
});

test('(F11) 성능 저하 rAF 60ms 주입: Q60 242→122 후 perf, 독립 산출 만료 +100ms', async ({ browser }, testInfo) => {
  test.setTimeout(300000);
  await withPerfLock(async () => {
  const { context, page } = await openMotionContext(browser, testInfo);
  try {
    const diagnostics = await prepareMotionPage(page);
    await page.addInitScript(installFaultHooks);
    await page.goto('/');
    await waitRunning(page);
    const grade = gradeFor(page);
    const injectedAt = await page.evaluate(() => window.__v3Faults.startBusyRaf(60));
    const reached = await waitForPage(page, () => {
      const root = document.documentElement;
      return root.getAttribute('data-bg') === 'fallback' && root.getAttribute('data-bg-reason') === 'perf';
    }, { timeout: 70000, interval: 200 });
    expect.soft(reached, 'F11 fallback/perf 도달').toBe(true);
    // 취소 이벤트 전달이 같은 태스크 뒤에 올 수 있으므로 살아 있는 객체 계측 전에 잠시 기다린다.
    await page.waitForTimeout(80);
    const { probe, instrumentation, motion } = await readAll(page);
    const fault = await page.evaluate(() => window.__v3Faults.snapshot());
    const records = runningRafRecords(fault);
    const readRecords = adaptiveReadRecords(fault);
    const timeline = computeAdaptiveTimeline(readRecords);
    const created242 = probe.animations.filter((item) => item.keyframes === 242);
    const created122 = probe.animations.filter((item) => item.keyframes === 122);
    let downgradeT = null;
    if (grade === 'Q60') {
      expect.soft(created242.length, 'F11 데스크톱 초기 Q60 242 키프레임 2개').toBe(2);
      expect.soft(created122.length, 'F11 데스크톱 Q30 하강 122 키프레임 2개 이상').toBeGreaterThanOrEqual(2);
      downgradeT = created122[0]?.t ?? null;
      expect.soft(timeline.expectedDowngradeAt, 'F11 독립 산출 Q60→Q30 2,000ms 만료').toBeTruthy();
      if (downgradeT !== null && timeline.expectedDowngradeAt !== null) {
        expect.soft(downgradeT - timeline.expectedDowngradeAt, 'F11 하강 시각 ≥ 독립 만료 -100ms').toBeGreaterThanOrEqual(-100);
        expect.soft(downgradeT - timeline.expectedDowngradeAt, 'F11 하강 시각 ≤ 독립 만료 +100ms').toBeLessThanOrEqual(100);
        expect.soft(downgradeT, 'F11 하강은 주입 뒤').toBeGreaterThan(injectedAt);
      }
    } else {
      expect.soft(created242.length, 'F11 모바일 Q60 생성 0').toBe(0);
      expect.soft(created122.length, 'F11 모바일 초기 Q30 122 키프레임 2개').toBe(2);
    }
    const fallbackState = probe.states.find((state) => state.bg === 'fallback' && state.reason === 'perf');
    expect.soft(fallbackState, 'F11 fallback/perf 전이 기록').toBeTruthy();
    expect.soft(timeline.expectedFallbackAt, 'F11 독립 산출 5,000ms perf 만료').toBeTruthy();
    if (fallbackState && timeline.expectedFallbackAt !== null) {
      expect.soft(fallbackState.t - timeline.expectedFallbackAt, 'F11 perf 시각 ≥ 독립 만료 -100ms').toBeGreaterThanOrEqual(-100);
      expect.soft(fallbackState.t - timeline.expectedFallbackAt, 'F11 perf 시각 ≤ 독립 만료 +100ms').toBeLessThanOrEqual(100);
      expect.soft(fallbackState.t, 'F11 perf는 주입 뒤').toBeGreaterThan(injectedAt);
    }
    expect.soft(motion.bg, 'F11 최종 data-bg fallback').toBe('fallback');
    expect.soft(motion.reason, 'F11 최종 reason perf').toBe('perf');
    expectStatic(motion);
    expect.soft(instrumentation.animations.active, 'F11 최종 살아 있는 객체 0').toBe(0);
    expect.soft(probe.calls.cancel.length, 'F11 취소 호출').toBeGreaterThanOrEqual(grade === 'Q60' ? 4 : 2);
    await assertNoFurtherUpdates(page, instrumentation, 'F11', 300);
    expect.soft(diagnostics.motionRequests.length, 'F11 모듈 요청 1').toBe(1);
    await assertCommon(page, diagnostics);
    console.log(`(F11) grade=${grade} injectedAt=${injectedAt} records=${records.length} excess=${JSON.stringify(timeline.excessEvents)} expectedDowngrade=${timeline.expectedDowngradeAt} actualDowngrade=${downgradeT} expectedPerf=${timeline.expectedFallbackAt} actualPerf=${fallbackState?.t} created242=${created242.length} created122=${created122.length} cancelCalls=${probe.calls.cancel.length} p95max=${records.length ? percentile95(records.map((r) => r.t)).toFixed(1) : 'n/a'}`);
  } finally {
    await context.close();
  }
  });
});

test('(F11b) 위치만 정체 playbackRate 0.25: 242→122→perf, rAF 정상', async ({ browser }, testInfo) => {
  const { context, page } = await openMotionContext(browser, testInfo);
  try {
    const diagnostics = await prepareMotionPage(page);
    await page.addInitScript(installFaultHooks);
    await page.goto('/');
    await waitRunning(page);
    const grade = gradeFor(page);
    const slowAt = await page.evaluate(() => window.__v3Faults.startSlowPlayback());
    const reached = await waitForPage(page, () => {
      const root = document.documentElement;
      return root.getAttribute('data-bg') === 'fallback' && root.getAttribute('data-bg-reason') === 'perf';
    }, { timeout: 80000, interval: 200 });
    expect.soft(reached, 'F11b fallback/perf 도달').toBe(true);
    // 취소 이벤트 전달이 같은 태스크 뒤에 올 수 있으므로 살아 있는 객체 계측 전에 잠시 기다린다.
    await page.waitForTimeout(80);
    const { probe, instrumentation, motion } = await readAll(page);
    const fault = await page.evaluate(() => window.__v3Faults.snapshot());
    const records = runningRafRecords(fault);
    const readRecords = adaptiveReadRecords(fault);
    const timeline = computeAdaptiveTimeline(readRecords);
    const postSlow = records.filter((record) => record.t >= slowAt && record.rates.length === 2);
    expect.soft(postSlow.length, 'F11b slow 뒤 기록 존재').toBeGreaterThan(0);
    expect.soft(postSlow.every((record) => record.rates.every((rate) => rate === 0.25)), 'F11b 칩 객체 playbackRate 0.25 유지(교체 포함)').toBe(true);
    expect.soft(fault.busyMs, 'F11b rAF 지연 주입 없음').toBe(0);
    const rAFIntervals = records.slice(1).map((record, index) => record.t - records[index].t);
    const rAFMedian = rAFIntervals.length ? [...rAFIntervals].sort((a, b) => a - b)[Math.floor(rAFIntervals.length / 2)] : null;
    const created242 = probe.animations.filter((item) => item.keyframes === 242);
    const created122 = probe.animations.filter((item) => item.keyframes === 122);
    let downgradeT = null;
    if (grade === 'Q60') {
      expect.soft(created242.length, 'F11b 데스크톱 초기 Q60 242 2개').toBe(2);
      expect.soft(created122.length, 'F11b 데스크톱 Q30 하강 122 2개 이상').toBeGreaterThanOrEqual(2);
      downgradeT = created122[0]?.t ?? null;
      expect.soft(timeline.expectedDowngradeAt, 'F11b 독립 산출 2,000ms 만료').toBeTruthy();
      if (downgradeT !== null && timeline.expectedDowngradeAt !== null) {
        expect.soft(downgradeT - timeline.expectedDowngradeAt, 'F11b 하강 ≥ 독립 만료 -100ms').toBeGreaterThanOrEqual(-100);
        expect.soft(downgradeT - timeline.expectedDowngradeAt, 'F11b 하강 ≤ 독립 만료 +100ms').toBeLessThanOrEqual(100);
        expect.soft(downgradeT, 'F11b 하강은 slow 주입 뒤').toBeGreaterThan(slowAt);
      }
    } else {
      expect.soft(created242.length, 'F11b 모바일 Q60 생성 0').toBe(0);
      expect.soft(created122.length, 'F11b 모바일 초기 Q30 122 2개').toBe(2);
    }
    const fallbackState = probe.states.find((state) => state.bg === 'fallback' && state.reason === 'perf');
    expect.soft(fallbackState, 'F11b fallback/perf 전이 기록').toBeTruthy();
    expect.soft(timeline.expectedFallbackAt, 'F11b 독립 산출 5,000ms perf 만료').toBeTruthy();
    if (fallbackState && timeline.expectedFallbackAt !== null) {
      expect.soft(fallbackState.t - timeline.expectedFallbackAt, 'F11b perf ≥ 독립 만료 -100ms').toBeGreaterThanOrEqual(-100);
      expect.soft(fallbackState.t - timeline.expectedFallbackAt, 'F11b perf ≤ 독립 만료 +100ms').toBeLessThanOrEqual(100);
      expect.soft(fallbackState.t, 'F11b perf는 slow 주입 뒤').toBeGreaterThan(slowAt);
    }
    expect.soft(motion.bg, 'F11b 최종 data-bg fallback').toBe('fallback');
    expect.soft(motion.reason, 'F11b 최종 reason perf').toBe('perf');
    expectStatic(motion);
    expect.soft(instrumentation.animations.active, 'F11b 최종 살아 있는 객체 0').toBe(0);
    expect.soft(probe.calls.cancel.length, 'F11b 취소 호출').toBeGreaterThanOrEqual(grade === 'Q60' ? 4 : 2);
    await assertNoFurtherUpdates(page, instrumentation, 'F11b', 300);
    expect.soft(diagnostics.motionRequests.length, 'F11b 모듈 요청 1').toBe(1);
    await assertCommon(page, diagnostics);
    console.log(`(F11b) grade=${grade} slowAt=${slowAt} records=${records.length} readRecords=${readRecords.length} rAFMedian=${rAFMedian?.toFixed(1)} excess=${JSON.stringify(timeline.excessEvents)} expectedDowngrade=${timeline.expectedDowngradeAt} actualDowngrade=${downgradeT} expectedPerf=${timeline.expectedFallbackAt} actualPerf=${fallbackState?.t} created242=${created242.length} created122=${created122.length} cancelCalls=${probe.calls.cancel.length}`);
  } finally {
    await context.close();
  }
});

test('(F11c) 외부 일시 정지: runtime-error(1,000ms 정체 규칙)', async ({ browser }, testInfo) => {
  const { context, page } = await openMotionContext(browser, testInfo);
  try {
    const diagnostics = await prepareMotionPage(page);
    await page.goto('/');
    await waitRunning(page);
    // 제품은 그려지는 프레임에서만 위치를 본다. 그리기가 멈춘 동안을 제품의 지연으로 세지 않도록 프레임 시각을 함께 남긴다.
    const { calledAt, stoppedAt } = await page.evaluate(async () => {
      const frames = (window.__v3FrameTimes = []);
      const record = () => {
        frames.push(performance.now());
        requestAnimationFrame(record);
      };
      requestAnimationFrame(record);
      const animations = document.getAnimations();
      for (const animation of animations) animation.pause();
      const called = performance.now();
      // 정지는 다음 프레임에 확정된다. 그때까지는 위치가 나아가므로 정체도 그때부터다.
      await Promise.all(animations.map((animation) => animation.ready));
      return { calledAt: called, stoppedAt: performance.now() };
    });
    const reached = await waitForPage(page, () => {
      const root = document.documentElement;
      return root.getAttribute('data-bg') === 'fallback' && root.getAttribute('data-bg-reason') === 'runtime-error';
    }, { timeout: 10000, interval: 20 });
    expect.soft(reached, 'F11c fallback/runtime-error').toBe(true);
    await page.waitForTimeout(60);
    const { probe, instrumentation, motion } = await readAll(page);
    // 정지가 확정되기 전에 본 프레임이 있으면 제품은 그다음 프레임부터 센다. 그래서 늦어도 정체가 찬 뒤 두 번째 프레임이다.
    const [, dueAt = NaN] = (await page.evaluate(() => window.__v3FrameTimes)).filter((time) => time >= stoppedAt + 1000);
    const fallbackState = probe.states.find((state) => state.bg === 'fallback' && state.reason === 'runtime-error');
    expect.soft(fallbackState, 'F11c fallback/runtime-error 전이 기록').toBeTruthy();
    if (fallbackState) {
      // 1,000ms 정체 규칙 + 타이머/프레임 전달 지연 허용(100ms), 너무 이른 종료는 금지.
      // 그리기가 멈춰 이 시한 안에 그 프레임이 없었다면, 그 프레임부터 50ms 안에 끝나야 한다.
      expect.soft(fallbackState.t, 'F11c 정체 1,000ms 시한').toBeLessThanOrEqual(Math.max(calledAt + 1100, dueAt + 50));
      expect.soft(fallbackState.t - stoppedAt, 'F11c 정체 시각 ≥ 900ms').toBeGreaterThanOrEqual(900);
    }
    expect.soft(motion.bg, 'F11c data-bg fallback').toBe('fallback');
    expect.soft(motion.reason, 'F11c reason runtime-error').toBe('runtime-error');
    expectStatic(motion);
    expect.soft(probe.animations.length, 'F11c 생성 2').toBe(2);
    expect.soft(probe.calls.cancel.length, 'F11c 취소 호출 2 이상').toBeGreaterThanOrEqual(2);
    expect.soft(instrumentation.animations.active, 'F11c 살아 있는 객체 0').toBe(0);
    await assertNoFurtherUpdates(page, instrumentation, 'F11c');
    expect.soft(diagnostics.motionRequests.length, 'F11c 모듈 요청 1').toBe(1);
    await assertCommon(page, diagnostics);
    console.log(`(F11c) elapsed=${fallbackState ? (fallbackState.t - calledAt).toFixed(1) : 'n/a'}ms stopped=${(stoppedAt - calledAt).toFixed(1)}ms due=${(dueAt - calledAt).toFixed(1)}ms bg=${motion.bg}/${motion.reason} created=${probe.animations.length} cancelCalls=${probe.calls.cancel.length}`);
  } finally {
    await context.close();
  }
});

test('(F15) 새 문서 3개 F5b/F7b/F7c 실패 종료 뒤 제품 리스너·관찰자 잔여 = pageshow 1', async ({ browser }, testInfo) => {
  for (const scenario of ['F5b', 'F7b', 'F7c']) {
    const { context, page } = await openMotionContext(browser, testInfo);
    try {
      const diagnostics = await prepareMotionPage(page);
      const mobileProject = page.viewportSize().width <= 767;
      if (scenario === 'F5b') {
        await page.addInitScript(installAnimateThrow, { throwOnCall: 2 });
      } else if (scenario === 'F7c') {
        await page.addInitScript(installFaultHooks);
        if (mobileProject) await page.addInitScript(installGradeMediaControl);
      }
      await page.goto('/');
      let expectedReason = 'init-error';
      if (scenario === 'F5b') {
        const reached = await waitForPage(page, () => {
          const root = document.documentElement;
          return root.getAttribute('data-bg') === 'fallback' && root.getAttribute('data-bg-reason') === 'init-error';
        }, { timeout: 3000 });
        expect.soft(reached, 'F15 F5b fallback/init-error').toBe(true);
      } else if (scenario === 'F7b') {
        await waitRunning(page);
        expectedReason = 'runtime-error';
        await page.evaluate(() => {
          const bus = document.getAnimations().find((animation) => animation.effect?.target?.getAttribute('data-a') === '1');
          bus?.cancel();
        });
        const reached = await waitForPage(page, () => {
          const root = document.documentElement;
          return root.getAttribute('data-bg') === 'fallback' && root.getAttribute('data-bg-reason') === 'runtime-error';
        }, { timeout: 1500, interval: 20 });
        expect.soft(reached, 'F15 F7b fallback/runtime-error').toBe(true);
      } else {
        await waitRunning(page);
        expectedReason = 'runtime-error';
        await page.evaluate(() => window.__v3Faults.armCurrentTimeThrow());
        if (mobileProject) {
          await page.evaluate(() => window.__v3GradeMedia.set(false));
        } else {
          const original = page.viewportSize();
          await resizePage(page, OPPOSITE_VIEWPORT(original));
        }
        const reached = await waitForPage(page, () => {
          const root = document.documentElement;
          return root.getAttribute('data-bg') === 'fallback' && root.getAttribute('data-bg-reason') === 'runtime-error';
        }, { timeout: 1500, interval: 20 });
        expect.soft(reached, 'F15 F7c fallback/runtime-error').toBe(true);
      }
      await page.waitForTimeout(100);
      const { probe, instrumentation, motion } = await readAll(page);
      expect.soft(motion.bg, `F15 ${scenario} data-bg fallback`).toBe('fallback');
      expect.soft(motion.reason, `F15 ${scenario} reason ${expectedReason}`).toBe(expectedReason);
      expectStatic(motion);
      expect.soft(instrumentation.animations.active, `F15 ${scenario} 살아 있는 객체 0`).toBe(0);
      if (scenario === 'F5b') {
        expect.soft(probe.animations.length, 'F15 F5b 생성 1').toBe(1);
        expect.soft(probe.calls.cancel.length, 'F15 F5b 취소 1 이상').toBeGreaterThanOrEqual(1);
      } else if (scenario === 'F7b') {
        expect.soft(probe.animations.length, 'F15 F7b 생성 2').toBe(2);
        expect.soft(probe.calls.cancel.length, 'F15 F7b 취소 2 이상').toBeGreaterThanOrEqual(2);
      } else {
        expect.soft(probe.animations.length, 'F15 F7c 초기 2+생성 시도').toBeGreaterThanOrEqual(2);
        expect.soft(probe.calls.cancel.length, 'F15 F7c 취소 2 이상').toBeGreaterThanOrEqual(2);
      }
      await assertNoFurtherUpdates(page, instrumentation, `F15 ${scenario}`, 220);
      expect.soft(diagnostics.motionRequests.length, `F15 ${scenario} 모듈 요청 1`).toBe(1);
      await assertCommon(page, diagnostics);
      const productListeners = instrumentation.listeners.active
        .filter((item) => !item.type.startsWith('__playwright'))
        .filter((item) => {
          if (item.type === 'resize' || item.type === 'error' || item.type === 'unhandledrejection') return false;
          return (item.target === 'window' && ['pageshow', 'load'].includes(item.type))
            || (item.target === 'document' && item.type === 'visibilitychange')
            || (item.target.startsWith('MediaQueryList') && item.type === 'change')
            || (item.target.startsWith('button') && item.type === 'click')
            || (item.target === 'Animation' && item.type === 'cancel');
        })
        .map((item) => `${item.target}:${item.type}`);
      expect.soft(productListeners, `F15 ${scenario} 제품 리스너 잔여 pageshow 1`).toEqual(['window:pageshow', 'button.sound-toggle:click']);
      expect.soft(instrumentation.observers.active, `F15 ${scenario} 관찰자 잔여 0`).toBe(0);
      expect.soft(instrumentation.errors, `F15 ${scenario} 계측 오류 0`).toEqual([]);
      console.log(`(F15 ${scenario}) bg=${motion.bg}/${motion.reason} created=${probe.animations.length} cancelCalls=${probe.calls.cancel.length} productListeners=${JSON.stringify(productListeners)} observersActive=${instrumentation.observers.active} listenersActive=${JSON.stringify(instrumentation.listeners.active.map((item) => `${item.target}:${item.type}`))}`);
    } finally {
      await context.close();
    }
  }
});
