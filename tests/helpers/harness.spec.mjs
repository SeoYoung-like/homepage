import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect } from '@playwright/test';
import { PAGES_MIME, mimeTypeFor, normalizePublishedBytes } from '../helpers/static-server.mjs';
import {
  SCREEN_CONDITIONS,
  TEST_USE,
  buildContextOptions,
  contextConditions,
  createTestContext,
  hostTouchPoints,
  projectConditions,
  screenConditions,
} from '../helpers/context-mode.mjs';
import { addInstrumentation, readInstrumentation, resetInstrumentation } from '../helpers/instrumentation.mjs';
import { waitRunning } from '../helpers/wait-state.mjs';

// T002 harness smoke: 기본 webServer(MIME·LF), 공용 context/모드 매핑, 계측 initScript 골격,
// 엔진별 WAAPI 가용·rAF 빈도·실제 context 조건을 확인한다. 제품 동작 검사가 아니다.

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const gitBlob = (path) => execFileSync('git', ['cat-file', 'blob', `HEAD:${path}`], { cwd: ROOT });

// 모바일 화면은 터치가 켜져 있어야 하고, 데스크톱 화면은 이 PC의 원래 값(터치 장치가 없으면 0)에 아무것도 더하지 않아야 한다.
// 제품의 갱신 등급은 터치 포인트가 아니라 포인터 종류로 정해지므로 그것도 함께 본다.
function expectTouch(actual, conditions, hostPoints) {
  if (conditions.hasTouch) expect.soft(actual.maxTouchPoints, '실제 터치 포인트(모바일)').toBeGreaterThan(0);
  else expect.soft(actual.maxTouchPoints, '실제 터치 포인트(데스크톱은 PC 원래 값)').toBe(hostPoints);
  expect.soft(actual.coarse, '실제 포인터 종류 coarse').toBe(conditions.hasTouch);
}

test('(a) Node 정적 서버: Pages MIME 표와 텍스트 LF 정규화가 Git 게시 바이트와 같다', async ({ request }) => {
  expect.soft(PAGES_MIME['.html']).toBe('text/html; charset=utf-8');
  expect.soft(PAGES_MIME['.css']).toBe('text/css; charset=utf-8');
  expect.soft(PAGES_MIME['.js']).toBe('application/javascript; charset=utf-8');
  expect.soft(PAGES_MIME['.svg']).toBe('image/svg+xml');
  expect.soft(PAGES_MIME['.png']).toBe('image/png');
  expect.soft(PAGES_MIME['.webp']).toBe('image/webp');
  expect.soft(mimeTypeFor('motion.0123456789ab.js')).toBe('application/javascript; charset=utf-8');
  expect.soft(normalizePublishedBytes('x.js', Buffer.from('a\r\nb')).toString('utf8')).toBe('a\nb');
  expect.soft(normalizePublishedBytes('x.png', Buffer.from([0x0d, 0x0a, 0x89])).toString('hex')).toBe('0d0a89');

  const document = (await readFile(resolve(ROOT, 'docs/index.html'))).toString('utf8');
  const style = document.match(/href="\.\/(site\.[0-9a-f]{12}\.css)"/)[1];
  const script = document.match(/src="\.\/(assets\/v3\/motion\.[0-9a-f]{12}\.js)"/)[1];
  for (const [path, type] of [
    ['/', 'text/html; charset=utf-8'],
    [`/${style}`, 'text/css; charset=utf-8'],
    [`/${script}`, 'application/javascript; charset=utf-8'],
    ['/brand.png', 'image/png'],
    ['/assets/og-image.c04b195e5549.png', 'image/png'],
  ]) {
    const response = await request.get(path);
    expect.soft(response.status(), `${path} 상태`).toBe(200);
    expect.soft(response.headers()['content-type'], `${path} MIME`).toBe(type);
  }

  // 텍스트는 LF 정규화된 Git 게시 바이트와 정확히 같아야 한다.
  for (const [path, file] of [
    ['/', 'docs/index.html'],
    [`/${style}`, `docs/${style}`],
    [`/${script}`, `docs/${script}`],
  ]) {
    const response = await request.get(path);
    const body = await response.body();
    const committed = gitBlob(file);
    expect.soft(sha256(body), `${path} 게시 바이트 SHA-256`).toBe(sha256(committed));
    expect.soft(body.includes(Buffer.from('\r\n')), `${path} CRLF 없음`).toBe(false);
  }
  // 이미지는 원바이트 그대로.
  for (const [path, file] of [
    ['/brand.png', 'docs/brand.png'],
    ['/assets/og-image.c04b195e5549.png', 'docs/assets/og-image.c04b195e5549.png'],
  ]) {
    const response = await request.get(path);
    const body = await response.body();
    expect.soft(sha256(body), `${path} 원바이트 SHA-256`).toBe(sha256(await readFile(resolve(ROOT, file))));
  }

  const missing = await request.get('/missing-probe.js');
  expect.soft(missing.status(), '없는 파일 404').toBe(404);
  const head = await request.fetch('/', { method: 'HEAD' });
  expect.soft(head.status(), 'HEAD 상태').toBe(200);
  expect.soft((await head.body()).length, 'HEAD 본문 없음').toBe(0);
});

test('(b) 공용 context 함수: 모드·hasTouch·isMobile·DPR을 프로젝트 설정에서 전달한다', async ({ browser, baseURL }, testInfo) => {
  const projectUse = testInfo.project.use;
  const conditions = projectConditions(projectUse);
  const [width, height] = testInfo.project.name.split('-')[1].split('x').map(Number);
  expect.soft(conditions.viewport, '프로젝트 viewport').toEqual({ width, height });

  for (const [key, expected] of Object.entries(SCREEN_CONDITIONS)) {
    expect.soft(screenConditions({ width: Number(key.split('x')[0]), height: Number(key.split('x')[1]) }), key).toMatchObject(expected);
  }
  expect.soft(screenConditions({ width: 640, height: 360 }).grade, '좁은 화면 등급').toBe('Q30');
  expect.soft(screenConditions({ width: 1280, height: 720 }).grade, '데스크톱 등급').toBe('Q60');
  expect.soft(TEST_USE.nojs).toEqual({ javaScriptEnabled: false });

  const reported = {};
  for (const mode of ['motion', 'nojs', 'media', 'initScript']) {
    const options = mode === 'media'
      ? { mode, media: { reducedMotion: 'reduce', forcedColors: 'active' } }
      : mode === 'initScript'
        ? { mode, initScripts: [() => { window.__v3InitScript = 'installed'; }] }
        : { mode };
    const built = buildContextOptions(projectUse, { ...options, baseURL });
    expect.soft(built.conditions.viewport, `${mode} viewport`).toEqual({ width, height });
    expect.soft(built.conditions.hasTouch, `${mode} hasTouch`).toBe(conditions.hasTouch);
    expect.soft(built.conditions.isMobile, `${mode} isMobile`).toBe(conditions.isMobile);
    expect.soft(built.conditions.deviceScaleFactor, `${mode} DPR`).toBe(conditions.deviceScaleFactor);

    const context = await createTestContext(browser, testInfo, { ...options, baseURL });
    const page = await context.newPage();
    if (mode === 'nojs') {
      await page.setContent('<!doctype html><script>window.__v3ScriptRan = true;</script><p>probe</p>');
      reported.nojsScriptRan = await page.evaluate(() => window.__v3ScriptRan ?? null);
    } else if (mode === 'media') {
      await page.goto('/');
      reported.media = await page.evaluate(() => ({
        reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
        forcedColors: matchMedia('(forced-colors: active)').matches,
      }));
    } else if (mode === 'initScript') {
      await page.setContent('<!doctype html><p>probe</p>');
      reported.initScript = await page.evaluate(() => window.__v3InitScript ?? null);
    } else {
      await page.goto('/');
      reported.motion = await page.evaluate(() => ({
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
        dpr: window.devicePixelRatio,
        maxTouchPoints: navigator.maxTouchPoints,
        coarse: matchMedia('(pointer: coarse)').matches,
      }));
    }
    await context.close();
  }

  expect.soft(reported.nojsScriptRan, 'JS 비활성 모드에서 페이지 스크립트 미실행').toBeNull();
  expect.soft(reported.media, '미디어 에뮬레이션').toEqual({ reducedMotion: true, forcedColors: true });
  expect.soft(reported.initScript, 'initScript 주입').toBe('installed');
  expect.soft(reported.motion.innerWidth, '실제 innerWidth').toBe(width);
  expect.soft(reported.motion.innerHeight, '실제 innerHeight').toBe(height);
  expect.soft(reported.motion.dpr, '실제 DPR').toBe(conditions.deviceScaleFactor);
  expectTouch(reported.motion, conditions, await hostTouchPoints(browser));
  console.log(`CONTEXT_PROBE ${JSON.stringify({
    project: testInfo.project.name,
    conditions,
    contexts: contextConditions(projectUse, { baseURL }),
    reported,
  })}`);
});

test('(c) 계측 initScript 골격: rAF 위치·애니메이션·리스너·관찰자·WebGL 호출을 센다', async ({ page }) => {
  await addInstrumentation(page, { plates: [{ name: 'probe', selector: '#probe-plate' }], maxSamples: 500 });
  await page.goto('/');
  // T009: 제품 모듈이 정상 실행되며 만든 애니메이션·관찰자를 기준선으로 잡고, 검사용 애니메이션·관찰자만 정리됐는지 본다.
  await waitRunning(page);
  const baseline = await readInstrumentation(page);
  const probe = await page.evaluate(async () => {
    const plate = document.createElement('div');
    plate.id = 'probe-plate';
    plate.style.cssText = 'position:fixed;left:-100px;top:0;width:10px;height:10px;transform:translateY(0px)';
    document.body.appendChild(plate);

    const animEl = document.createElement('div');
    animEl.style.cssText = 'position:fixed;left:-120px;top:0;width:10px;height:10px';
    document.body.appendChild(animEl);
    const anim = animEl.animate(
      [{ transform: 'translateY(0px)' }, { transform: 'translateY(20px)' }],
      { duration: 200, iterations: 1, easing: 'steps(1, end)' },
    );
    const cancelEvent = new Promise((resolve) => anim.addEventListener('cancel', () => resolve(true), { once: true }));
    const onProbe = () => {};
    window.addEventListener('probe-event', onProbe);
    window.removeEventListener('probe-event', onProbe);

    const observer = new IntersectionObserver(() => {});
    observer.observe(document.body);
    observer.disconnect();

    const canvas = document.createElement('canvas');
    canvas.getContext('2d');
    canvas.getContext('webgl');

    for (let i = 1; i <= 3; i += 1) {
      await new Promise((done) => requestAnimationFrame(() => {
        plate.style.transform = `translateY(${i * 5}px)`;
        done();
      }));
    }
    anim.cancel();
    const cancelled = await Promise.race([
      cancelEvent,
      new Promise((resolve) => setTimeout(() => resolve(false), 500)),
    ]);
    return { cancelled, playState: anim.playState };
  });

  const snapshot = await readInstrumentation(page);
  expect(snapshot, '계측 스냅샷').not.toBeNull();
  expect.soft(probe.cancelled, 'cancel 이벤트').toBe(true);
  expect.soft(snapshot.raf.calls, 'rAF 콜백').toBeGreaterThanOrEqual(3);
  expect.soft(snapshot.positions.samples.length, '위치 표본').toBeGreaterThanOrEqual(2);
  const distinctTransforms = new Set(snapshot.positions.samples.map((sample) => sample.probe));
  expect.soft(distinctTransforms.size, '바뀐 transform 표본').toBeGreaterThanOrEqual(2);
  expect.soft(snapshot.animations.created, 'animate 생성').toBeGreaterThanOrEqual(1);
  expect.soft(snapshot.animations.calls.cancel, 'Animation.cancel 호출').toBeGreaterThanOrEqual(1);
  expect.soft(snapshot.animations.active, '취소 뒤 살아 있는 애니메이션(제품 기준선 유지)').toBe(baseline.animations.active);
  expect.soft(snapshot.animations.events.some((event) => event.type === 'cancel'), 'cancel 이벤트 기록').toBe(true);
  expect.soft(snapshot.listeners.added, '리스너 추가').toBeGreaterThanOrEqual(1);
  expect.soft(snapshot.listeners.removed, '리스너 제거').toBeGreaterThanOrEqual(1);
  expect.soft(snapshot.observers.created, '관찰자 생성').toBeGreaterThanOrEqual(1);
  expect.soft(snapshot.observers.observeCalls, '관찰 observe').toBeGreaterThanOrEqual(1);
  expect.soft(snapshot.observers.disconnectCalls, '관찰 disconnect').toBeGreaterThanOrEqual(1);
  expect.soft(snapshot.observers.active, 'disconnect 뒤 활성 관찰자(제품 기준선 유지)').toBe(baseline.observers.active);
  expect.soft(snapshot.canvas.getContextCalls, 'getContext 호출').toBeGreaterThanOrEqual(2);
  expect.soft(snapshot.webgl.webglCalls, 'WebGL getContext 호출').toBeGreaterThanOrEqual(1);
  expect.soft(snapshot.errors, '계측 오류').toEqual([]);

  // 제품이 정지하면 프레임을 요청하는 쪽이 없다. 그때의 움직임도 기록돼야 "정지 뒤 위치 갱신 0"이 뜻을 가진다.
  await page.evaluate(() => document.querySelector('.motion-toggle').click());
  await page.waitForFunction(() => document.documentElement.getAttribute('data-bg') === 'paused');
  const quietFrom = await page.evaluate(() => {
    const from = performance.now();
    document.querySelector('#probe-plate').animate([{ transform: 'translateY(40px)' }, { transform: 'translateY(90px)' }], { duration: 400 });
    return from;
  });
  await page.waitForTimeout(500);
  const quiet = (await readInstrumentation(page)).positions.samples.filter((sample) => sample.t > quietFrom);
  expect.soft(quiet.length, '제품이 멈춘 동안 움직인 위치 표본').toBeGreaterThanOrEqual(3);
  console.log(`INSTRUMENTATION_PROBE ${JSON.stringify({
    rafCalls: snapshot.raf.calls,
    positionSamples: snapshot.positions.samples.length,
    animations: snapshot.animations.created,
    activeAnimations: snapshot.animations.active,
    baselineActiveAnimations: baseline.animations.active,
    baselineObserversActive: baseline.observers.active,
    listenersAdded: snapshot.listeners.added,
    listenersRemoved: snapshot.listeners.removed,
    observers: snapshot.observers,
    canvas: snapshot.canvas,
    webgl: snapshot.webgl,
  })}`);

  await resetInstrumentation(page);
  const cleared = await readInstrumentation(page);
  expect.soft(cleared.animations.created, 'reset 애니메이션').toBe(0);
  expect.soft(cleared.observers.created, 'reset 관찰자').toBe(0);
  expect.soft(cleared.listeners.added, 'reset 리스너').toBe(0);
  expect.soft(cleared.canvas.getContextCalls, 'reset getContext').toBe(0);
  expect.soft(cleared.webgl.webglCalls, 'reset WebGL').toBe(0);
});

test('(d) 엔진별 WAAPI 가용·rAF 빈도·headless/headed·실제 context 조건을 기록한다', async ({ page, browser, baseURL }, testInfo) => {
  await page.goto('/');
  const projectUse = testInfo.project.use;
  const conditions = projectConditions(projectUse);
  const actual = await page.evaluate(() => ({
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    dpr: window.devicePixelRatio,
    maxTouchPoints: navigator.maxTouchPoints,
    coarse: matchMedia('(pointer: coarse)').matches,
    noPreference: matchMedia('(prefers-reduced-motion: no-preference)').matches,
    userAgent: navigator.userAgent,
  }));

  const waapi = await page.evaluate(async () => {
    const result = {
      elementAnimate: typeof Element.prototype.animate === 'function',
      animationCtor: typeof Animation === 'function',
      pause: typeof Animation === 'function' && typeof Animation.prototype.pause === 'function' && 'pause' in Animation.prototype,
      play: typeof Animation === 'function' && typeof Animation.prototype.play === 'function' && 'play' in Animation.prototype,
      cancel: typeof Animation === 'function' && typeof Animation.prototype.cancel === 'function' && 'cancel' in Animation.prototype,
      currentTime: typeof Animation === 'function' && 'currentTime' in Animation.prototype,
      getAnimations: typeof Document.prototype.getAnimations === 'function',
      stepsEasing: CSS.supports('animation-timing-function', 'steps(1, end)'),
      svgGroupAnimate: false,
      pausePlay: false,
      currentTimeSet: false,
      getAnimationsIncludes: false,
      cancelEvent: false,
    };
    if (!result.elementAnimate) return result;
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('width', '10');
    svg.setAttribute('height', '10');
    svg.style.cssText = 'position:fixed;left:-100px;top:0';
    const group = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    svg.appendChild(group);
    document.body.appendChild(svg);
    let cancelFired = false;
    try {
      const animation = group.animate(
        [{ transform: 'translateY(0px)' }, { transform: 'translateY(10px)' }],
        { duration: 400, iterations: 1, easing: 'steps(1, end)' },
      );
      result.svgGroupAnimate = !!animation && typeof animation.pause === 'function';
      animation.addEventListener('cancel', () => { cancelFired = true; });
      animation.pause();
      result.pausePlay = animation.playState === 'paused';
      animation.currentTime = 100;
      result.currentTimeSet = animation.currentTime === 100;
      result.getAnimationsIncludes = document.getAnimations().includes(animation);
      animation.play();
      result.pausePlay = result.pausePlay && animation.playState === 'running';
      animation.cancel();
      await new Promise((resolve) => setTimeout(resolve, 50));
      result.cancelEvent = cancelFired;
    } catch (error) {
      result.error = String(error);
    }
    svg.remove();
    return result;
  });

  const raf = await page.evaluate(() => new Promise((resolve) => {
    const start = performance.now();
    let count = 0;
    const tick = () => {
      count += 1;
      const now = performance.now();
      if (now - start >= 1000) resolve({ count, elapsedMs: now - start, fps: count / ((now - start) / 1000) });
      else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }));

  const headless = projectUse.headless ?? true;
  console.log(`ENGINE_PROBE ${JSON.stringify({
    project: testInfo.project.name,
    engine: conditions.engine,
    channel: conditions.channel,
    viewport: conditions.viewport,
    headless,
    browserVersion: browser.version(),
    conditions,
    actual,
    waapi,
    raf,
  })}`);

  expect.soft(actual.innerWidth, '실제 innerWidth').toBe(conditions.viewport.width);
  expect.soft(actual.innerHeight, '실제 innerHeight').toBe(conditions.viewport.height);
  expect.soft(actual.dpr, '실제 DPR').toBe(conditions.deviceScaleFactor);
  expectTouch(actual, conditions, await hostTouchPoints(browser));
  for (const feature of ['elementAnimate', 'animationCtor', 'pause', 'play', 'cancel', 'currentTime', 'getAnimations', 'stepsEasing', 'svgGroupAnimate', 'pausePlay', 'currentTimeSet', 'getAnimationsIncludes', 'cancelEvent']) {
    expect.soft(waapi[feature], `WAAPI 필수 기능 ${feature}`).toBe(true);
  }
  expect.soft(raf.count, 'rAF 콜백 수').toBeGreaterThan(0);
  expect.soft(raf.fps, 'rAF 빈도').toBeGreaterThan(0);
});
