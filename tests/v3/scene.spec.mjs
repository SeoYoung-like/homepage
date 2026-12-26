import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { test, expect } from '@playwright/test';
import { chromium as playwrightChromium } from 'playwright';
import { createTestContext, SCREEN_CONDITIONS, buildContextOptions } from './helpers/context-mode.mjs';
import { holdMotion } from './helpers/hold-motion.mjs';
import { closeBrowser } from './helpers/motion-lifecycle.mjs';
import { resizePage } from './helpers/resize-page.mjs';
import { waitRunning } from './helpers/wait-state.mjs';
import {
  addMotionProbe,
  readMotionProbe,
  REFERENCE_FRAMES,
  MOTION_CONTROL,
  matrixTranslateY,
  parseCssRgb,
  maxChannelDelta,
  productForbiddenListeners,
  sampleScreenshotColors,
  startGzipPagesServer,
} from './helpers/motion-probe.mjs';

// T008 장면(모션) 검사(FR-006·011~014·017, SC-004·006·008·011, D-08·D-15·D-16·D-20·D-23).
// 사례 (a)~(h)는 tasks.md T008과 r2-motion-state-contract·r6-motion-visual-contract·r6-reference-measurements에서 고정한다.
// T008(i) 모션 단계 이관은 tests/v1/focus-motion.spec.mjs, tests/v2/motion.spec.mjs, tests/v2/brand-layout.spec.mjs에 있다.
// T007 제품(모듈 없음)에서는 (a)(b)(c)(d)(e)의 JS 부분·지문 스크립트 JS 확장, (f)가 Red이고 (g)(h)는 특성화다.

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
// 색 기준 프레임 대조는 r6 캡처와 같은 Chrome GPU 래스터 조건이 필요하다. 추적 스크린샷이 GPU 래스터와
// 경합해 1px 가장자리 합성값이 흔들리지 않도록 이 파일의 검사는 추적을 끈다(판정·임계값과 무관).
test.use({ trace: 'off' });
const BASELINE = 'a30c8f63813d3b0ad2967b96989dbbfda0397db2';
const RESUME = 'https://seoyoung-like.github.io/blueseo-resume/';
const LEGACY = ['.nojekyll', 'brand.png'];
const MODULE_TAG = /<script\b[^>]*\btype="module"[^>]*>/gi;
const MODULE_SRC = /src="(\.\/assets\/v3\/motion\.([0-9a-f]{12})\.js)"/;
const CSS_LINK = /<link\b[^>]*\brel="stylesheet"[^>]*\bhref="(\.\/site\.([0-9a-f]{12})\.css)"/;
const RUNTIME_REFERENCES = [
  /\bimport\s*\(/,
  /\bimport\s+[^;]*?\bfrom\s*["']/,
  /\bimport\s*["']/,
  /\bnew\s+URL\s*\(/,
  /\bfetch\s*\(/,
  /\bimportScripts\s*\(/,
  /\bnew\s+Worker\s*\(/,
  /\bsendBeacon\s*\(/,
];
const FORBIDDEN_SOURCE = [/Copyright/i, /@license/i, /sourceMappingURL/, /[A-Za-z]:\\/, /\/Users\//, /\/home\//, /file:\/\//];

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const lfFingerprint = (bytes) => sha256(Buffer.from(bytes.toString('utf8').replaceAll('\r\n', '\n'), 'utf8')).slice(0, 12);
// 게시 모듈은 원본에서 주석 줄·들여쓰기·빈 줄만 뺀 것이다(plan 빌드·지문). 빌드 스크립트를 쓰지 않고 여기서 따로 만든다.
const publishedModule = (source) => {
  const kept = [];
  for (const line of source.split('\n')) {
    const code = line.trim();
    if (code !== '' && !/^\/\//.test(code)) kept.push(`${code}\n`);
  }
  return Buffer.from(kept.join(''), 'utf8');
};
const MODULE_BUDGET = { decoded: 12_000, gzip: 5_000 };
const gitComparable = (bytes, path) => {
  const text = /\.(?:html|css|js|svg|json)$/i.test(path) || path === '.nojekyll';
  return text ? Buffer.from(bytes.toString('utf8').replaceAll('\r\n', '\n'), 'utf8') : bytes;
};
const viewportKey = (page) => {
  const { width, height } = page.viewportSize();
  return `${width}x${height}`;
};
const walk = (dir) => {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
};
const artWidth = (page) =>
  page.evaluate(() => document.querySelector('#top .art')?.getBoundingClientRect().width ?? null);
const expectedStart = (grade) => {
  const sample = grade === 'Q60' ? 57 : 28;
  const fps = grade === 'Q60' ? 60 : 30;
  const valueAt = (index) => 42 - 58 * Math.cos((2 * Math.PI * (index / fps)) / 4 - 2.25);
  return {
    sample,
    center: valueAt(sample),
    min: Math.min(valueAt(sample - 1), valueAt(sample), valueAt(sample + 1)),
    max: Math.max(valueAt(sample - 1), valueAt(sample), valueAt(sample + 1)),
  };
};

test('(a) 모듈 응답 보류 중 정적 칩·문구·링크 표시와 링크 동작, 해제 뒤 정상 진행', async ({ page, request }) => {
  const html = await (await request.get('/')).text();
  const moduleTags = [...html.matchAll(MODULE_TAG)];
  expect.soft(moduleTags.length, 'HTML module script 1개').toBe(1);
  const src = moduleTags[0]?.[0].match(MODULE_SRC)?.[1] ?? null;
  expect.soft(src, 'HTML module src 경로').toMatch(/^\.\/assets\/v3\/motion\.[0-9a-f]{12}\.js$/);
  if (!src) return;

  // 시작 시한(4,000 ms)은 탐색 시작부터 센다. 보류 중 확인이 그보다 오래 걸리면 제품은 계약대로 정지 자세로 끝나
  // "해제 뒤 정상 진행"을 볼 수 없다. 느린 PC에서는 조건이 갖춰질 때까지 다시 연다(제품 결과를 보고 다시 하지 않는다).
  const HELD_LIMIT = 2500;
  let visit = null;
  await page.route('**/assets/v3/motion.*.js', async (route) => {
    const own = visit;
    own.requested = true;
    await own.gate;
    await route.continue().catch(() => {});
  });

  let held = null;
  let clicks = null;
  let heldMs = Infinity;
  for (let attempt = 1; attempt <= 3 && heldMs > HELD_LIMIT; attempt += 1) {
    let release;
    visit = { requested: false, gate: new Promise((resolveGate) => { release = resolveGate; }) };
    await page.goto('/', { waitUntil: 'commit' });
    await page.waitForSelector('#top .art');
    await expect.poll(() => visit.requested, { message: '모듈 요청 보류', timeout: 3000 }).toBe(true);

    held = await page.evaluate(() => {
      const art = document.querySelector('#top .art');
      const button = document.querySelector('button[aria-pressed]');
      const copy = document.querySelector('#top .hero-copy');
      const resume = document.querySelector('a[href="https://seoyoung-like.github.io/blueseo-resume/"]');
      const rect = (el) => {
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return [r.x, r.y, r.width, r.height];
      };
      return {
        bg: document.documentElement.getAttribute('data-bg'),
        artBox: rect(art),
        copyBox: rect(copy),
        resumeBox: rect(resume),
        artPointer: art ? getComputedStyle(art).pointerEvents : null,
        split: [...document.querySelectorAll('#top .art svg[data-cue="split"]')].map((svg) => getComputedStyle(svg).transform),
        buttonHidden: button?.hasAttribute('hidden') ?? null,
        buttonVisible: button ? button.checkVisibility({ visibilityProperty: true }) : null,
        copyText: copy?.innerText ?? '',
        resumeText: resume?.innerText ?? '',
        resumeHref: resume?.href ?? null,
        scrollY: window.scrollY,
      };
    });
    expect.soft(held.bg, '보류 중 모듈 미실행 data-bg 없음').toBeNull();
    expect.soft(held.split, '보류 중 정적 자세 transform 없음').toEqual(['none', 'none']);
    expect.soft(held.artPointer, '보류 중 칩 pointer-events none').toBe('none');
    expect.soft(held.buttonHidden, '보류 중 조작 숨김').toBe(true);
    expect.soft(held.buttonVisible, '보류 중 조작 비표시').toBe(false);
    expect.soft(held.artBox?.every((value) => Number.isFinite(value)), '보류 중 칩 상자').toBe(true);
    expect.soft(held.copyBox?.every((value) => Number.isFinite(value)), '보류 중 문구 상자').toBe(true);
    expect.soft(held.copyText.includes('AI-Native Developer'), '보류 중 Hero 문구 표시').toBe(true);
    expect.soft(held.resumeText.includes('Resume'), '보류 중 Resume 링크 표시').toBe(true);
    expect.soft(held.resumeHref, '보류 중 Resume 주소').toBe(RESUME);

    await page.evaluate(() => {
      window.__v3LinkClicks = [];
      const link = document.querySelector('a[href="https://seoyoung-like.github.io/blueseo-resume/"]');
      link.addEventListener('click', (event) => {
        event.preventDefault();
        window.__v3LinkClicks.push(link.href);
      });
    });
    await page.locator('a[href="https://seoyoung-like.github.io/blueseo-resume/"]').click();
    clicks = await page.evaluate(() => window.__v3LinkClicks);
    expect.soft(clicks, '보류 중 Resume 링크 클릭 동작').toEqual([RESUME]);

    heldMs = await page.evaluate(() => performance.now());
    release();
  }
  expect(heldMs, '보류 중 확인이 시작 시한 전에 끝남(아니면 PC가 느려 판정할 수 없음)').toBeLessThanOrEqual(HELD_LIMIT);

  await waitRunning(page, 4200);
  const after = await page.evaluate(() => ({
    bg: document.documentElement.getAttribute('data-bg'),
    animations: document.getAnimations().length,
    split: [...document.querySelectorAll('#top .art svg[data-cue="split"]')].map((svg) => getComputedStyle(svg).transform),
    buttonVisible: document.querySelector('button[aria-pressed]')?.checkVisibility({ visibilityProperty: true }) ?? false,
  }));
  expect.soft(after.bg, '해제 뒤 running').toBe('running');
  expect.soft(after.animations, '해제 뒤 애니메이션 2개').toBe(2);
  expect.soft(after.split.every((value) => value !== 'none'), '해제 뒤 이동판 transform 적용').toBe(true);
  expect.soft(after.buttonVisible, '해제 뒤 조작 표시').toBe(true);
  console.log(`(a) heldMs=${heldMs.toFixed(0)} held=${JSON.stringify({ bg: held.bg, split: held.split, buttonHidden: held.buttonHidden })} clicks=${clicks.length} after=${JSON.stringify({ bg: after.bg, animations: after.animations, buttonVisible: after.buttonVisible })}`);
});

test('(b) 정상 실행: static→loading→running, 첫 갱신 ≤4000ms, 시작 위상, 정적 자세, 조작 배치, 숨김/앵커 대기', async ({ browser, baseURL, page }, testInfo) => {
  await addMotionProbe(page);
  await page.goto('/');
  await waitRunning(page, 4200);

  const { probe, instrumentation } = await readMotionProbe(page);
  const nav = await page.evaluate(() => {
    const entry = performance.getEntriesByType('navigation')[0];
    return { timeOrigin: performance.timeOrigin, loadEventEnd: entry?.loadEventEnd ?? null };
  });
  const key = viewportKey(page);
  const grade = SCREEN_CONDITIONS[key].grade;
  const expectedCount = grade === 'Q60' ? 242 : 122;
  const startMs = grade === 'Q60' ? 950 : 4000 * 28 / 120;
  const bgSequence = probe.states.filter((state) => state.bg).map((state) => state.bg);
  expect.soft(bgSequence.slice(0, 3), 'data-bg 전이 static→loading→running').toEqual(['static', 'loading', 'running']);
  for (const state of probe.states.filter((entry) => entry.bg === 'static' || entry.bg === 'loading')) {
    expect.soft(state.button?.hidden, `${state.bg}에서 조작 숨김`).toBe(true);
  }
  const runningState = probe.states.find((entry) => entry.bg === 'running');
  expect.soft(runningState?.button?.hidden, 'running에서 조작 표시(hidden 제거)').toBe(false);
  expect.soft(runningState?.button?.visible, 'running에서 조작 보임').toBe(true);

  expect.soft(probe.errors, '계측 오류 없음').toEqual([]);
  expect.soft(probe.animations.length, '생성 애니메이션 2개').toBe(2);
  for (const created of probe.animations) {
    expect.soft(created.cue, '애니메이션 대상 data-cue').toBe('split');
    expect.soft(created.keyframes, '생성 키프레임 수').toBe(expectedCount);
    expect.soft(created.options.duration, '생성 duration').toBe(4000);
    expect.soft(created.options.iterations, '생성 iterations').toBe('Infinity');
    expect.soft(created.t, '애니메이션 생성 시각 > loadEventEnd').toBeGreaterThan(nav.loadEventEnd);
  }
  const playCalls = probe.calls.play.filter((call) => call.cue === 'split');
  expect.soft(playCalls.length, '재생 호출 2개').toBeGreaterThanOrEqual(2);
  for (const dataA of ['1', '2']) {
    const firstPlay = playCalls.find((call) => call.target === dataA);
    expect.soft(firstPlay, `data-a=${dataA} 재생 호출`).toBeTruthy();
    if (firstPlay) {
      expect.soft(Math.abs(firstPlay.currentTime - startMs), `data-a=${dataA} 시작 currentTime ${firstPlay.currentTime} ≈ ${startMs}`).toBeLessThanOrEqual(1);
    }
  }

  const positions = instrumentation.positions.samples;
  const firstChanged = positions.find((sample) => sample.bus !== 'none' || sample.core !== 'none');
  expect.soft(firstChanged, '첫 위치 갱신 표본 존재').toBeTruthy();
  if (firstChanged) {
    expect.soft(firstChanged.t, '첫 위치 갱신 ≤4000ms').toBeLessThanOrEqual(4000);
    const width = await artWidth(page);
    const busPx = matrixTranslateY(firstChanged.bus);
    const corePx = matrixTranslateY(firstChanged.core);
    expect.soft(busPx, '첫 BUS CSS px').not.toBeNull();
    expect.soft(corePx, '첫 CORE CSS px').not.toBeNull();
    if (busPx !== null && corePx !== null && width) {
      const busSvg = (busPx * 720) / width;
      const coreSvg = (corePx * 720) / width;
      const range = expectedStart(grade);
      expect.soft(busSvg, `첫 BUS SVG ${busSvg} ∈ [${range.min}, ${range.max}]`).toBeGreaterThanOrEqual(range.min - 0.08);
      expect.soft(busSvg, `첫 BUS SVG ${busSvg} ∈ [${range.min}, ${range.max}]`).toBeLessThanOrEqual(range.max + 0.08);
      expect.soft(Math.abs(coreSvg - 2 * busSvg), '첫 CORE/BUS 2:1').toBeLessThanOrEqual(0.1);
      console.log(`(b) firstUpdate t=${firstChanged.t.toFixed(1)}ms grade=${grade} startMs=${startMs} busPx=${busPx.toFixed(3)} corePx=${corePx.toFixed(3)} busSvg=${busSvg.toFixed(3)} coreSvg=${coreSvg.toFixed(3)} range=[${range.min.toFixed(3)},${range.max.toFixed(3)}]`);
    }
  }
  const shifts = probe.shifts.reduce((sum, entry) => sum + entry.value, 0);
  expect.soft(shifts, '정상 실행 layout-shift 0').toBe(0);

  await expect(page.locator('button[aria-pressed]')).toBeVisible();
  const controlBox = await page.locator('button[aria-pressed]').evaluate((el) => {
    const r = el.getBoundingClientRect();
    return [r.x, r.y, r.width, r.height];
  });
  MOTION_CONTROL[key].forEach((expected, index) => {
    expect.soft(Math.abs(controlBox[index] - expected), `${key} 조작 상자[${index}] ${controlBox[index]} ≈ ${expected}`).toBeLessThanOrEqual(2);
  });
  console.log(`(b) ${key} states=${bgSequence.join('>')} control=${JSON.stringify(controlBox)} loadEventEnd=${nav.loadEventEnd} created=${probe.animations.map((item) => Math.round(item.t)).join(',')}`);

  // 앵커 #about으로 첫 화면을 벗어난 채 진입: 첫 갱신 전에는 loading·조작 숨김·정적 자세로 대기한다.
  const anchorContext = await createTestContext(browser, testInfo, { mode: 'motion', baseURL });
  const anchorPage = await anchorContext.newPage();
  try {
    await anchorPage.goto('/#about', { waitUntil: 'load' });
    await anchorPage.waitForFunction(() => window.scrollY > 0, null, { timeout: 3000 }).catch(() => {});
    await anchorPage.waitForTimeout(500);
    const waiting = await anchorPage.evaluate(() => ({
      bg: document.documentElement.getAttribute('data-bg'),
      buttonHidden: document.querySelector('button[aria-pressed]')?.hasAttribute('hidden') ?? null,
      buttonVisible: document.querySelector('button[aria-pressed]')?.checkVisibility({ visibilityProperty: true }) ?? null,
      split: [...document.querySelectorAll('#top .art svg[data-cue="split"]')].map((svg) => getComputedStyle(svg).transform),
      animations: document.getAnimations().length,
      scrollY: window.scrollY,
    }));
    expect.soft(waiting.bg, '#about 대기 data-bg loading').toBe('loading');
    expect.soft(waiting.buttonHidden, '#about 대기 조작 숨김').toBe(true);
    expect.soft(waiting.buttonVisible, '#about 대기 조작 비표시').toBe(false);
    expect.soft(waiting.split, '#about 대기 정적 자세').toEqual(['none', 'none']);
    await anchorPage.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    await waitRunning(anchorPage, 3000);
    const started = await anchorPage.evaluate(() => ({
      bg: document.documentElement.getAttribute('data-bg'),
      buttonVisible: document.querySelector('button[aria-pressed]')?.checkVisibility({ visibilityProperty: true }) ?? false,
      split: [...document.querySelectorAll('#top .art svg[data-cue="split"]')].map((svg) => getComputedStyle(svg).transform),
    }));
    expect.soft(started.bg, '#about 뒤 첫 화면 시작 running').toBe('running');
    expect.soft(started.buttonVisible, '#about 뒤 조작 표시').toBe(true);
    expect.soft(started.split.every((value) => value !== 'none'), '#about 뒤 이동판 갱신').toBe(true);
    console.log(`(b) anchor waiting=${JSON.stringify(waiting)} started=${JSON.stringify({ bg: started.bg, buttonVisible: started.buttonVisible })}`);
  } finally {
    await anchorContext.close();
  }

  // 숨김 탭(검사가 visibilityState를 주입해 재현): 보일 때까지 loading·조작 숨김으로 대기한다.
  const hiddenContext = await createTestContext(browser, testInfo, { mode: 'motion', baseURL });
  const hiddenPage = await hiddenContext.newPage();
  try {
    await addMotionProbe(hiddenPage, { visibilityControl: true, initialVisibility: 'hidden' });
    await hiddenPage.goto('/', { waitUntil: 'load' });
    await hiddenPage.waitForTimeout(500);
    const hidden = await hiddenPage.evaluate(() => ({
      visibility: document.visibilityState,
      bg: document.documentElement.getAttribute('data-bg'),
      buttonHidden: document.querySelector('button[aria-pressed]')?.hasAttribute('hidden') ?? null,
      buttonVisible: document.querySelector('button[aria-pressed]')?.checkVisibility({ visibilityProperty: true }) ?? null,
      split: [...document.querySelectorAll('#top .art svg[data-cue="split"]')].map((svg) => getComputedStyle(svg).transform),
      animations: document.getAnimations().length,
    }));
    expect.soft(hidden.visibility, '숨김 탭 visibilityState').toBe('hidden');
    expect.soft(hidden.bg, '숨김 탭 대기 data-bg loading').toBe('loading');
    expect.soft(hidden.buttonHidden, '숨김 탭 조작 숨김').toBe(true);
    expect.soft(hidden.buttonVisible, '숨김 탭 조작 비표시').toBe(false);
    expect.soft(hidden.split, '숨김 탭 정적 자세').toEqual(['none', 'none']);
    await hiddenPage.evaluate(() => window.__v3SetVisibility('visible'));
    await waitRunning(hiddenPage, 3000);
    const shown = await hiddenPage.evaluate(() => ({
      visibility: document.visibilityState,
      bg: document.documentElement.getAttribute('data-bg'),
      buttonVisible: document.querySelector('button[aria-pressed]')?.checkVisibility({ visibilityProperty: true }) ?? false,
      split: [...document.querySelectorAll('#top .art svg[data-cue="split"]')].map((svg) => getComputedStyle(svg).transform),
    }));
    expect.soft(shown.visibility, '보임 탭 visibilityState').toBe('visible');
    expect.soft(shown.bg, '보임 탭 시작 running').toBe('running');
    expect.soft(shown.buttonVisible, '보임 탭 조작 표시').toBe(true);
    expect.soft(shown.split.every((value) => value !== 'none'), '보임 탭 이동판 갱신').toBe(true);
    console.log(`(b) hidden waiting=${JSON.stringify(hidden)} shown=${JSON.stringify({ visibility: shown.visibility, bg: shown.bg, buttonVisible: shown.buttonVisible })}`);
  } finally {
    await hiddenContext.close();
  }
});

test('(c) 절대 currentTime 28 프레임이 r6 기준 프레임과 일치한다(4 화면×7 시각, 색 ±5RGB, 이동 ±2px, 2:1, 위상)', async ({ page, request, baseURL }, testInfo) => {
  test.setTimeout(180000);
  const html = await (await request.get('/')).text();
  const moduleTags = [...html.matchAll(MODULE_TAG)];
  expect.soft(moduleTags.length, 'HTML module script 1개').toBe(1);
  if (moduleTags.length !== 1) return;

  await page.goto('/');
  await waitRunning(page, 4200);
  const key = viewportKey(page);
  const reference = REFERENCE_FRAMES[key];
  expect(reference, `${key} 기준 프레임 존재`).toBeTruthy();
  if (!reference) return;

  const order = await page.evaluate(() => [...document.querySelectorAll('#top .art > svg')].map((svg) => ({
    cue: svg.getAttribute('data-cue'),
    a: svg.getAttribute('data-a'),
  })));
  expect.soft(order, '레이어 순서 고정 I/O→BUS→CORE').toEqual([
    { cue: null, a: null },
    { cue: 'split', a: '1' },
    { cue: 'split', a: '2' },
  ]);

  // 정지 조작으로 멈춘 뒤 위치만 옮긴다. 한 시각을 재는 데 1초가 넘게 걸려도 제품이 멈춘 칩을 오류로 보지 않는다.
  const seekTo = (target, timeMs) => target.evaluate(async (ms) => {
    for (const animation of document.getAnimations()) animation.currentTime = ms;
    await new Promise((resolveFrame) => requestAnimationFrame(() => requestAnimationFrame(resolveFrame)));
  }, timeMs);
  const heldState = (target) => target.evaluate(() => ({
    bg: document.documentElement.getAttribute('data-bg'),
    playStates: document.getAnimations().map((animation) => animation.playState),
  }));
  const HELD = { bg: 'paused', playStates: ['paused', 'paused'] };

  // 프로젝트 엔진에서 절대 currentTime·위상·이동 행렬·비율을 잰다.
  await holdMotion(page);
  for (const frame of reference.frames) {
    const timeMs = frame.time_s * 1000;
    await seekTo(page, timeMs);
    const state = await page.evaluate(() => ({
      animations: document.getAnimations().map((animation) => ({
        currentTime: animation.currentTime,
        target: animation.effect?.target?.getAttribute?.('data-a') ?? null,
        cue: animation.effect?.target?.getAttribute?.('data-cue') ?? null,
        transform: getComputedStyle(animation.effect.target).transform,
      })),
      split: [...document.querySelectorAll('#top .art svg[data-cue="split"]')].map((svg) => ({
        a: svg.getAttribute('data-a'),
        transform: getComputedStyle(svg).transform,
      })),
    }));
    expect.soft(state.animations.length, `${key} t=${frame.time_s} 애니메이션 2개`).toBe(2);
    for (const animation of state.animations) {
      expect.soft(animation.cue, `${key} t=${frame.time_s} 애니메이션 대상`).toBe('split');
      expect.soft(Math.abs(animation.currentTime - timeMs), `${key} t=${frame.time_s} currentTime 위상`).toBeLessThanOrEqual(1);
    }
    const expectedTransforms = frame.scene_transforms.map(([, matrix]) => matrix);
    for (let index = 0; index < 2; index += 1) {
      const expectedY = matrixTranslateY(expectedTransforms[index]);
      const actualY = matrixTranslateY(state.split[index]?.transform);
      expect.soft(actualY, `${key} t=${frame.time_s} split[${index}] translateY 존재`).not.toBeNull();
      if (actualY !== null && expectedY !== null) {
        expect.soft(Math.abs(actualY - expectedY), `${key} t=${frame.time_s} split[${index}] ${actualY} ≈ ${expectedY} (±2 CSS px)`).toBeLessThanOrEqual(2);
      }
    }
    const busY = matrixTranslateY(state.split[0]?.transform);
    const coreY = matrixTranslateY(state.split[1]?.transform);
    if (busY !== null && coreY !== null) {
      expect.soft(Math.abs(coreY - 2 * busY), `${key} t=${frame.time_s} CORE/BUS 2:1`).toBeLessThanOrEqual(0.1);
    }
    console.log(`(c) ${key} t=${frame.time_s} splitY=${state.split.map((item) => matrixTranslateY(item.transform)?.toFixed(3)).join(',')}`);
  }
  expect.soft(await heldState(page), `${key} 측정 끝까지 멈춘 칩 유지`).toEqual(HELD);

  // 기준 프레임 색 표본은 r6 캡처와 같은 설치 Chrome 기본 래스터 조건에서 대조한다(소프트웨어 래스터는 1px 가장자리 합성값이 달라짐).
  const colorBrowser = await playwrightChromium.launch({
    channel: 'chrome',
    headless: true,
    args: ['--enable-gpu-rasterization', '--use-angle=d3d11', '--ignore-gpu-blocklist'],
  });
  let colorContext = null;
  try {
    const built = buildContextOptions(testInfo.project.use, { mode: 'motion', baseURL });
    colorContext = await colorBrowser.newContext(built.options);
    const colorPage = await colorContext.newPage();
    await colorPage.goto('/');
    // 기준 촬영 때의 소개 문구 길이와 여백으로 되돌려 칩을 같은 픽셀에 놓는다. 지금 문구에서의 위치는 static-layer (c)가 잰다.
    await colorPage.evaluate(() => {
      const [first, second] = document.querySelectorAll('.hero-intro p');
      first.textContent = '웹 크롤링·Python·AI/AX에 특화된 개발자입니다.';
      second.textContent = '프로토타입을 풀스택·모바일·GUI 앱으로 제품화하며 배포와 운영까지 맡습니다.';
      if (innerWidth <= 760) {
        document.querySelector('.hero-role').style.marginTop = '8px';
        for (const selector of ['.hero-intro', '.hero-links']) document.querySelector(selector).style.marginTop = '24px';
      }
    });
    await waitRunning(colorPage, 4200);
    const browserVersion = colorBrowser.version();
    // Chrome은 멈춘 직후 한 번 그린 위치를 기준으로 칩 층을 다시 쓴다. 기준 캡처는 조작 모양이 바뀌지 않은 채 t=0에서 멈췄으므로
    // 조작을 먼저 화면에서 빼고, 정지와 동시에 t=0으로 옮긴다. 다르게 멈추면 가장자리 표본이 10~50RGB 어긋난다.
    await colorPage.addStyleTag({ content: '.motion-toggle { visibility: hidden !important; }' });
    await colorPage.evaluate(() => new Promise((resolveFrame) => requestAnimationFrame(() => requestAnimationFrame(resolveFrame))));
    await holdMotion(colorPage, { at: 0 });
    // 느린 PC의 촬영을 한 번 흉내 낸다. 1초 정체 규칙에 걸리는 절차면 아래 색과 상태가 모두 어긋난다.
    await colorPage.waitForTimeout(1200);
    for (const frame of reference.frames) {
      const timeMs = frame.time_s * 1000;
      await seekTo(colorPage, timeMs);
      const samplePoints = {
        base: reference.base,
        primary_cta: reference.primary_cta,
        chip_phase_sample: frame.chip_phase_sample,
        chip_face: frame.chip_face,
        chip_dark_edge: frame.chip_dark_edge,
      };
      await colorPage.waitForTimeout(80);
      const entries = Object.entries(samplePoints);
      const points = entries.map(([, sample]) => ({ x: sample.point[0], y: sample.point[1] }));
      let colors = null;
      let stableAt = 0;
      for (let attempt = 0; attempt < 5; attempt += 1) {
        await colorPage.waitForTimeout(attempt === 0 ? 60 : 80);
        const next = await sampleScreenshotColors(colorPage, points);
        if (colors && next.every((color, index) => maxChannelDelta(color, colors[index]) <= 2)) {
          colors = next;
          stableAt = attempt;
          break;
        }
        colors = next;
        stableAt = attempt;
      }
      entries.forEach(([name, sample], index) => {
        const actual = colors[index];
        const delta = maxChannelDelta(actual, sample.rgb);
        expect.soft(delta, `${key} t=${frame.time_s} ${name} RGB ${actual.slice(0, 3)} ≈ ${sample.rgb} (Δ${delta})`).toBeLessThanOrEqual(5);
      });
      console.log(`(c) ${key} t=${frame.time_s} colorBrowser=${browserVersion} stableAt=${stableAt} colors=${colors.map((color) => color.slice(0, 3).join('/')).join('|')}`);
    }
    expect.soft(await heldState(colorPage), `${key} 촬영 끝까지 멈춘 칩 유지`).toEqual(HELD);
  } finally {
    if (colorContext) await colorContext.close().catch(() => {});
    await closeBrowser(colorBrowser).catch(() => {});
  }
});

test('(d) 갱신 등급 Q60/Q30: 정확히 242/122 키프레임, 4000ms, transform 전용 2 애니메이션, 금지 리스너 0·칩 포인터 무반응', async ({ page, request }) => {
  const html = await (await request.get('/')).text();
  const moduleTags = [...html.matchAll(MODULE_TAG)];
  expect.soft(moduleTags.length, 'HTML module script 1개').toBe(1);
  if (moduleTags.length !== 1) return;

  await addMotionProbe(page);
  await page.goto('/');
  await waitRunning(page, 4200);
  const key = viewportKey(page);
  const grade = SCREEN_CONDITIONS[key].grade;
  const expectedCount = grade === 'Q60' ? 242 : 122;
  const info = await page.evaluate(() => {
    const animations = document.getAnimations().map((animation) => {
      const timing = animation.effect.getTiming();
      const keyframes = animation.effect.getKeyframes();
      const metadata = new Set(['offset', 'computedOffset', 'easing', 'composite']);
      return {
        target: animation.effect.target?.getAttribute?.('data-a') ?? null,
        cue: animation.effect.target?.getAttribute?.('data-cue') ?? null,
        duration: timing.duration,
        iterations: String(timing.iterations),
        fill: timing.fill,
        keyframeCount: keyframes.length,
        properties: [...new Set(keyframes.flatMap((keyframe) => Object.keys(keyframe).filter((name) => !metadata.has(name))))],
        easings: [...new Set(keyframes.map((keyframe) => keyframe.easing))],
      };
    });
    const moving = [];
    let checked = 0;
    for (const element of document.querySelectorAll('*')) {
      for (const pseudo of [null, '::before', '::after']) {
        const style = getComputedStyle(element, pseudo);
        checked += 1;
        const animationNames = style.animationName.split(',').map((name) => name.trim()).filter((name) => name && name !== 'none');
        const animationDuration = style.animationDuration.split(',').reduce((sum, value) => sum + parseFloat(value), 0);
        const transitionDuration = style.transitionDuration.split(',').reduce((sum, value) => sum + parseFloat(value), 0);
        if (animationNames.length > 0 || animationDuration > 0.3 || transitionDuration > 0.3) {
          moving.push({
            name: `${element.tagName.toLowerCase()}.${element.getAttribute('class') ?? ''}${pseudo ?? ''}`,
            animationNames,
            animationDuration,
            transitionDuration,
          });
        }
      }
    }
    const art = document.querySelector('#top .art');
    const rect = art?.getBoundingClientRect();
    const center = rect ? [rect.x + rect.width / 2, rect.y + rect.height / 2] : null;
    const hit = center ? document.elementFromPoint(center[0], center[1]) : null;
    return {
      animations,
      moving,
      checked,
      artPointer: art ? getComputedStyle(art).pointerEvents : null,
      artTabindex: art?.getAttribute('tabindex') ?? null,
      hitInsideArt: Boolean(hit?.closest?.('.art')),
      center,
    };
  });

  expect.soft(info.animations.length, '애니메이션 정확히 2개').toBe(2);
  expect.soft(info.animations.map((item) => item.target).sort(), '두 이동판 대상').toEqual(['1', '2']);
  for (const animation of info.animations) {
    expect.soft(animation.cue, '대상 data-cue').toBe('split');
    expect.soft(animation.duration, 'duration 4000ms').toBe(4000);
    expect.soft(animation.iterations, 'iterations Infinity').toBe('Infinity');
    expect.soft(animation.fill, 'fill both').toBe('both');
    expect.soft(animation.keyframeCount, `${grade} 키프레임 수`).toBe(expectedCount);
    expect.soft(animation.properties, 'transform 전용 키프레임').toEqual(['transform']);
    expect.soft(animation.easings.every((easing) => /^steps\(1(?:,\s*(?:end|jump-end))?\)$/.test(easing)), 'keyframe easing steps(1,end)').toBe(true);
  }
  expect.soft(info.moving, 'B-10 CSS 애니메이션·전환 없음(또는 ≤300ms)').toEqual([]);
  expect.soft(info.artPointer, '.art pointer-events none').toBe('none');
  expect.soft(info.artTabindex, '.art tabindex 없음').toBeNull();
  expect.soft(info.hitInsideArt, '칩 중심 hit-test가 칩 밖').toBe(false);

  const { probe, instrumentation } = await readMotionProbe(page);
  const forbidden = ['wheel', 'touchstart', 'touchmove', 'touchend', 'touchcancel', 'scroll', 'pointerdown', 'pointermove', 'pointerup', 'pointercancel'];
  const productForbidden = productForbiddenListeners(probe);
  expect.soft(productForbidden, '휠·터치·스크롤·포인터 리스너 0(제품)').toEqual([]);
  const activeForbidden = instrumentation.listeners.active.filter((item) => forbidden.includes(item.type));
  const listenerTypes = instrumentation.listeners.active.map((item) => `${item.target}:${item.type}`);

  const before = await page.evaluate(() => ({
    bg: document.documentElement.getAttribute('data-bg'),
    animations: document.getAnimations().length,
    currentTime: document.getAnimations().map((animation) => animation.currentTime),
    scrollY: window.scrollY,
    split: [...document.querySelectorAll('#top .art svg[data-cue="split"]')].map((svg) => getComputedStyle(svg).transform),
  }));
  await page.evaluate((center) => {
    const art = document.querySelector('#top .art');
    const init = { bubbles: true, cancelable: true, pointerType: 'mouse', clientX: center[0], clientY: center[1] };
    art.dispatchEvent(new PointerEvent('pointermove', init));
    art.dispatchEvent(new PointerEvent('pointerdown', init));
    art.dispatchEvent(new PointerEvent('pointerup', init));
    art.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 120, clientX: center[0], clientY: center[1] }));
  }, info.center);
  await page.waitForTimeout(80);
  const after = await page.evaluate(() => ({
    bg: document.documentElement.getAttribute('data-bg'),
    animations: document.getAnimations().length,
    currentTime: document.getAnimations().map((animation) => animation.currentTime),
    scrollY: window.scrollY,
    split: [...document.querySelectorAll('#top .art svg[data-cue="split"]')].map((svg) => getComputedStyle(svg).transform),
  }));
  expect.soft(after.bg, '칩 포인터·휠 뒤 상태 유지').toBe(before.bg);
  expect.soft(after.animations, '칩 포인터·휠 뒤 애니메이션 수 유지').toBe(before.animations);
  expect.soft(after.scrollY, '칩 포인터·휠 뒤 스크롤 위치 유지').toBe(before.scrollY);
  expect.soft(after.split.every((value) => value !== 'none'), '칩 포인터·휠 뒤 이동판 transform 유지').toBe(true);
  for (let index = 0; index < after.currentTime.length; index += 1) {
    expect.soft(after.currentTime[index], `칩 포인터·휠 뒤 애니메이션 자연 진행 ${index}`).toBeGreaterThanOrEqual(before.currentTime[index] ?? 0);
    expect.soft(after.currentTime[index], `칩 포인터·휠 뒤 애니메이션 시간 비정상 점프 없음 ${index}`).toBeLessThanOrEqual((before.currentTime[index] ?? 0) + 1000);
  }
  console.log(`(d) ${key} grade=${grade} animations=${info.animations.map((item) => `${item.target}:${item.keyframeCount}:${item.properties.join('+')}`).join(',')} listeners=${listenerTypes.join(',')} activeForbidden=${activeForbidden.length} harnessForbidden=${probe.listenerStacks.length - productForbidden.length} productForbidden=${productForbidden.length} cssChecked=${info.checked} pointerBefore=${before.currentTime.map((value) => Math.round(value)).join(',')} after=${after.currentTime.map((value) => Math.round(value)).join(',')}`);
});

test('(e) 지문 계약: 잠금·V2 불변, 2지문 일치, 런타임 참조 0, HTML 모듈 1·요청 1, 관찰 창 모듈 기원 요청 0, JS 지문 스크립트', async ({ page }) => {
  const pkg = JSON.parse(readFileSync(resolve(ROOT, 'package.json'), 'utf8'));
  const basePkg = JSON.parse(execFileSync('git', ['show', `${BASELINE}:package.json`], { cwd: ROOT, encoding: 'utf8' }));
  const pkgWithoutScripts = { ...pkg };
  const baseWithoutScripts = { ...basePkg };
  delete pkgWithoutScripts.scripts;
  delete baseWithoutScripts.scripts;
  expect.soft(pkgWithoutScripts, 'package.json 의존성·설정 불변').toEqual(baseWithoutScripts);
  expect.soft(pkg.scripts?.['build:v3'], 'package.json scripts.build:v3').toBe('node scripts/fingerprint-v3.mjs');
  const lock = readFileSync(resolve(ROOT, 'package-lock.json'));
  const baseLock = execFileSync('git', ['show', `${BASELINE}:package-lock.json`], { cwd: ROOT });
  expect.soft(sha256(gitComparable(lock, 'package-lock.json')), 'package-lock.json 불변(특성화)').toBe(sha256(gitComparable(baseLock, 'package-lock.json')));
  for (const path of LEGACY) {
    const current = readFileSync(resolve(ROOT, 'docs', path));
    const baseline = execFileSync('git', ['show', `${BASELINE}:docs/${path}`], { cwd: ROOT });
    expect.soft(sha256(gitComparable(current, path)), `V2 2경로 바이트 불변 ${path}(특성화)`).toBe(sha256(gitComparable(baseline, path)));
  }
  const docsFiles = walk(resolve(ROOT, 'docs')).map((file) => relative(resolve(ROOT, 'docs'), file).replaceAll('\\', '/'));
  expect.soft(docsFiles.filter((file) => file.endsWith('.map')), '.map 파일 없음').toEqual([]);

  const htmlBytes = readFileSync(resolve(ROOT, 'docs/index.html'));
  expect.soft(htmlBytes.includes(Buffer.from('\r')), 'docs/index.html LF').toBe(false);
  const html = htmlBytes.toString('utf8');
  const moduleTags = [...html.matchAll(MODULE_TAG)];
  expect.soft(moduleTags.length, 'HTML module 참조 1개').toBe(1);
  const moduleMatch = moduleTags[0]?.[0].match(MODULE_SRC);
  expect.soft(moduleMatch?.[1], 'HTML module src 상대 경로·지문').toMatch(/^\.\/assets\/v3\/motion\.[0-9a-f]{12}\.js$/);
  const cssMatch = html.match(CSS_LINK);
  expect.soft(cssMatch?.[1], 'HTML stylesheet 참조 1개').toMatch(/^\.\/site\.[0-9a-f]{12}\.css$/);

  const sourceCssPath = resolve(ROOT, 'src/v3/site.css');
  const sourceJsPath = resolve(ROOT, 'src/v3/motion.js');
  const cssSource = readFileSync(sourceCssPath, 'utf8').replaceAll('\r\n', '\n');
  const cssFp = lfFingerprint(Buffer.from(cssSource, 'utf8'));
  expect.soft(cssMatch?.[2], 'CSS 지문 = 원본 LF SHA-256 앞 12자리').toBe(cssFp);
  const cssOutputPath = resolve(ROOT, 'docs', cssMatch?.[1]?.replace(/^\.\//, '') ?? '');
  if (cssMatch && existsSync(cssOutputPath)) {
    const cssOutput = readFileSync(cssOutputPath);
    expect.soft(cssOutput.equals(Buffer.from(cssSource, 'utf8')), '게시 CSS = LF 원본').toBe(true);
    expect.soft(cssOutput.includes(Buffer.from('\r')), '게시 CSS CR 없음').toBe(false);
    for (const pattern of FORBIDDEN_SOURCE) expect.soft(pattern.test(cssSource), `CSS 금지 패턴 ${pattern}`).toBe(false);
  } else {
    expect.soft(false, '게시 CSS 존재').toBe(true);
  }

  const jsExists = existsSync(sourceJsPath);
  expect.soft(jsExists, 'src/v3/motion.js 존재').toBe(true);
  let jsSource = null;
  let jsPublished = null;
  let jsFp = null;
  if (jsExists) {
    jsSource = readFileSync(sourceJsPath, 'utf8').replaceAll('\r\n', '\n');
    jsPublished = publishedModule(jsSource);
    jsFp = sha256(jsPublished).slice(0, 12);
    expect.soft(moduleMatch?.[2], 'JS 지문 = 게시 바이트 SHA-256 앞 12자리').toBe(jsFp);
    const jsOutputPath = resolve(ROOT, 'docs', moduleMatch?.[1]?.replace(/^\.\//, '') ?? '');
    if (moduleMatch && existsSync(jsOutputPath)) {
      const jsOutput = readFileSync(jsOutputPath);
      expect.soft(jsOutput.equals(jsPublished), '게시 JS = 원본에서 주석 줄·들여쓰기·빈 줄만 뺀 것').toBe(true);
      expect.soft(jsOutput.includes(Buffer.from('\r')), '게시 JS CR 없음').toBe(false);
      expect.soft(jsOutput.length, '게시 JS 크기(압축 전)').toBeLessThanOrEqual(MODULE_BUDGET.decoded);
      expect.soft(gzipSync(jsOutput, { level: 6 }).length, '게시 JS 크기(gzip)').toBeLessThanOrEqual(MODULE_BUDGET.gzip);
    } else {
      expect.soft(false, '게시 JS 존재').toBe(true);
    }
    const runtimeRefs = RUNTIME_REFERENCES.filter((pattern) => pattern.test(jsSource)).map((pattern) => String(pattern));
    expect.soft(runtimeRefs, '모션 런타임 참조 0').toEqual([]);
    for (const pattern of FORBIDDEN_SOURCE) expect.soft(pattern.test(jsSource), `JS 금지 패턴 ${pattern}`).toBe(false);
  }

  // T008(e) JS 지문 스크립트 확장: CSS·JS 지문 생성·HTML 참조 갱신·결정성·원본 변경·이전 생성물 삭제·V2/lock 불변.
  const scriptPath = resolve(ROOT, 'scripts/fingerprint-v3.mjs');
  const temp = mkdtempSync(join(tmpdir(), 'v3-fp-js-'));
  try {
    mkdirSync(join(temp, 'src/v3'), { recursive: true });
    mkdirSync(join(temp, 'docs/assets/v3'), { recursive: true });
    mkdirSync(join(temp, 'scripts'), { recursive: true });
    cpSync(sourceCssPath, join(temp, 'src/v3/site.css'));
    if (jsExists) cpSync(sourceJsPath, join(temp, 'src/v3/motion.js'));
    cpSync(resolve(ROOT, 'docs'), join(temp, 'docs'), { recursive: true });
    cpSync(scriptPath, join(temp, 'scripts/fingerprint-v3.mjs'));
    cpSync(resolve(ROOT, 'package.json'), join(temp, 'package.json'));
    cpSync(resolve(ROOT, 'package-lock.json'), join(temp, 'package-lock.json'));
    const legacyBefore = Object.fromEntries(LEGACY.map((path) => [path, sha256(readFileSync(join(temp, 'docs', path)))]));
    const lockBefore = sha256(readFileSync(join(temp, 'package-lock.json')));
    writeFileSync(join(temp, 'docs/site.aaaaaaaaaaaa.css'), 'stale css\n');
    writeFileSync(join(temp, 'docs/assets/v3/motion.aaaaaaaaaaaa.js'), 'stale js\n');
    const run = () => execFileSync(process.execPath, [join(temp, 'scripts/fingerprint-v3.mjs')], { cwd: temp, encoding: 'utf8' });

    run();
    if (jsExists) {
      const generatedJs = readFileSync(join(temp, `docs/assets/v3/motion.${jsFp}.js`));
      expect.soft(generatedJs.equals(jsPublished), '지문 스크립트 생성 JS = 주석 줄·들여쓰기·빈 줄만 뺀 원본').toBe(true);
      expect.soft(generatedJs.includes(Buffer.from('\r')), '지문 스크립트 생성 JS CR 없음').toBe(false);
      const tempHtml = readFileSync(join(temp, 'docs/index.html'), 'utf8');
      expect.soft(tempHtml, '지문 스크립트 HTML 모듈 참조 갱신').toContain(`src="./assets/v3/motion.${jsFp}.js"`);
      expect.soft(tempHtml, '지문 스크립트 HTML CSS 참조 갱신').toContain(`href="./site.${cssFp}.css"`);
      expect.soft(existsSync(join(temp, 'docs/site.aaaaaaaaaaaa.css')), '이전 V3 CSS 삭제').toBe(false);
      expect.soft(existsSync(join(temp, 'docs/assets/v3/motion.aaaaaaaaaaaa.js')), '이전 V3 JS 삭제').toBe(false);
      for (const path of LEGACY) expect.soft(sha256(readFileSync(join(temp, 'docs', path))), `지문 스크립트 V2 불변 ${path}`).toBe(legacyBefore[path]);
      expect.soft(sha256(readFileSync(join(temp, 'package-lock.json'))), '지문 스크립트 lock 불변').toBe(lockBefore);
      const once = {
        html: readFileSync(join(temp, 'docs/index.html')),
        css: readFileSync(join(temp, `docs/site.${cssFp}.css`)),
        js: readFileSync(join(temp, `docs/assets/v3/motion.${jsFp}.js`)),
      };
      run();
      expect.soft(readFileSync(join(temp, 'docs/index.html')).equals(once.html), '두 번 실행 HTML 동일').toBe(true);
      expect.soft(readFileSync(join(temp, `docs/site.${cssFp}.css`)).equals(once.css), '두 번 실행 CSS 동일').toBe(true);
      expect.soft(readFileSync(join(temp, `docs/assets/v3/motion.${jsFp}.js`)).equals(once.js), '두 번 실행 JS 동일').toBe(true);

      // 주석과 들여쓰기만 바꾸면 게시 바이트도 지문도 그대로여서 방문자의 캐시가 유지된다.
      writeFileSync(join(temp, 'src/v3/motion.js'), `// comment only\n\n${jsSource.replace('\n', '\n    // https://example.invalid/not-code\n')}`);
      run();
      expect.soft(readFileSync(join(temp, 'docs/index.html')).equals(once.html), '주석만 바꾸면 HTML 동일').toBe(true);
      expect.soft(readFileSync(join(temp, `docs/assets/v3/motion.${jsFp}.js`)).equals(once.js), '주석만 바꾸면 JS 동일').toBe(true);

      // 줄 단위로 빼면 뜻이 바뀔 수 있는 원본은 만들지 않고 멈추며 게시 파일을 건드리지 않는다.
      for (const [label, extra] of [
        ['여러 줄 템플릿 문자열', 'const text = `first\n  // kept inside a string\nlast`;'],
        ['중첩 템플릿이 줄을 넘김', 'const list = (items) => `<ul>${items.map((item) => `\n  // kept inside a string\n  <li>${item}</li>`)}</ul>`;'],
        ['백틱 문자를 이어 붙인 여러 줄 문자열', "const text = 'a' + '`' + `first\n  // kept inside a string\nlast` + '`';"],
        ['줄 끝 역슬래시로 이은 문자열', "const text = 'first\\\n  // kept inside a string';"],
        ['블록 주석', '/* first\n   second */'],
        ['문법 오류', 'const = 1;'],
      ]) {
        writeFileSync(join(temp, 'src/v3/motion.js'), `${jsSource}\n${extra}\n`);
        let status = 0;
        try {
          execFileSync(process.execPath, [join(temp, 'scripts/fingerprint-v3.mjs')], { cwd: temp, stdio: 'pipe' });
        } catch (error) {
          status = error.status;
        }
        expect.soft(status, `${label}: 빌드 중단`).not.toBe(0);
        expect.soft(readFileSync(join(temp, 'docs/index.html')).equals(once.html), `${label}: HTML 그대로`).toBe(true);
        expect.soft(readdirSync(join(temp, 'docs/assets/v3')), `${label}: 게시 모듈 그대로`).toEqual([`motion.${jsFp}.js`]);
      }

      const changed = `${jsSource}\nconst fingerprintProbe = 1;\n`;
      writeFileSync(join(temp, 'src/v3/motion.js'), changed);
      const changedPublished = publishedModule(changed);
      const jsFp2 = sha256(changedPublished).slice(0, 12);
      expect.soft(jsFp2, 'JS 원본 변경 뒤 새 지문').not.toBe(jsFp);
      run();
      expect.soft(existsSync(join(temp, `docs/assets/v3/motion.${jsFp}.js`)), '이전 지문 JS 삭제').toBe(false);
      expect.soft(existsSync(join(temp, `docs/assets/v3/motion.${jsFp2}.js`)), '새 지문 JS 생성').toBe(true);
      expect.soft(readFileSync(join(temp, `docs/assets/v3/motion.${jsFp2}.js`)).equals(changedPublished), '새 JS = 주석 줄·들여쓰기·빈 줄만 뺀 원본').toBe(true);
      expect.soft(readFileSync(join(temp, 'docs/index.html'), 'utf8'), 'HTML 새 모듈 참조').toContain(`src="./assets/v3/motion.${jsFp2}.js"`);
      expect.soft(readFileSync(join(temp, 'docs/index.html'), 'utf8'), 'CSS 참조 유지').toContain(`href="./site.${cssFp}.css"`);
      for (const path of LEGACY) expect.soft(sha256(readFileSync(join(temp, 'docs', path))), `JS 변경 뒤 V2 불변 ${path}`).toBe(legacyBefore[path]);
      expect.soft(sha256(readFileSync(join(temp, 'package-lock.json'))), 'JS 변경 뒤 lock 불변').toBe(lockBefore);
      console.log(`(e) fp css=${cssFp} js=${jsFp} js2=${jsFp2} moduleBytes=${jsPublished.length} gzip=${gzipSync(jsPublished, { level: 6 }).length} sourceBytes=${Buffer.byteLength(jsSource)}`);
    } else {
      expect.soft(existsSync(join(temp, `docs/assets/v3/motion.${moduleMatch?.[2] ?? 'none'}.js`)), 'JS 지문 스크립트 생성 JS(원본 없음)').toBe(true);
    }
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }

  if (!jsExists || !moduleMatch) {
    console.log('(e) 모듈·JS 원본이 없어 관찰 창 네트워크 검사는 수행하지 않음(Red)');
    return;
  }

  // 관찰 창: 첫 탐색 → running → 정지·재생 → 등급 교체 → 숨김·복귀 → pageshow 복원(주입 관찰).
  await addMotionProbe(page, { visibilityControl: true });
  const requests = [];
  const moduleResponses = [];
  page.on('request', (request) => requests.push({ url: request.url(), type: request.resourceType() }));
  page.on('response', (response) => {
    if (new URL(response.url()).pathname === moduleMatch[1].replace(/^\.\//, '/')) {
      moduleResponses.push({ status: response.status(), encoding: response.headers()['content-encoding'] ?? null });
    }
  });
  await page.goto('/');
  await waitRunning(page, 4200);
  const initialRequests = requests.slice();
  const moduleRequests = initialRequests.filter((item) => /\/assets\/v3\/motion\.[0-9a-f]{12}\.js$/.test(new URL(item.url).pathname));
  expect.soft(moduleRequests.length, '모듈 요청 정확히 1건').toBe(1);
  expect.soft(moduleResponses.length, '모듈 응답 1건').toBe(1);
  expect.soft(moduleResponses[0]?.status, '모듈 응답 200').toBe(200);
  const servedJs = await page.request.get(moduleMatch[1].replace(/^\.\//, '/'));
  expect.soft(servedJs.status(), '게시 JS GET 200').toBe(200);
  expect.soft(sha256(await servedJs.body()).slice(0, 12), '게시 JS 지문 일치').toBe(jsFp);

  const button = page.locator('button[aria-pressed]');
  await expect(button).toBeVisible();
  await button.click();
  await page.waitForTimeout(100);
  const stopped = await page.evaluate(() => ({
    bg: document.documentElement.getAttribute('data-bg'),
    pressed: document.querySelector('button[aria-pressed]')?.getAttribute('aria-pressed'),
    title: document.querySelector('button[aria-pressed]')?.getAttribute('title'),
    currentTime: document.getAnimations()[0]?.currentTime ?? null,
    animations: document.getAnimations().length,
  }));
  await button.click();
  await page.waitForTimeout(100);
  const resumed = await page.evaluate(() => ({
    bg: document.documentElement.getAttribute('data-bg'),
    pressed: document.querySelector('button[aria-pressed]')?.getAttribute('aria-pressed'),
    title: document.querySelector('button[aria-pressed]')?.getAttribute('title'),
    currentTime: document.getAnimations()[0]?.currentTime ?? null,
    animations: document.getAnimations().length,
  }));

  const originalViewport = page.viewportSize();
  const switchedViewport = originalViewport.width === 390 ? { width: 360, height: 740 } : { width: 390, height: 844 };
  await resizePage(page, switchedViewport);
  await page.waitForTimeout(150);
  const gradeSwitched = await page.evaluate(() => ({
    bg: document.documentElement.getAttribute('data-bg'),
    animations: document.getAnimations().length,
    keyframes: document.getAnimations().map((animation) => animation.effect.getKeyframes().length),
  }));
  await resizePage(page, originalViewport);
  await page.waitForTimeout(150);
  const gradeRestored = await page.evaluate(() => ({
    bg: document.documentElement.getAttribute('data-bg'),
    animations: document.getAnimations().length,
    keyframes: document.getAnimations().map((animation) => animation.effect.getKeyframes().length),
  }));

  await page.evaluate(() => window.__v3SetVisibility('hidden'));
  await page.waitForTimeout(120);
  const hidden = await page.evaluate(() => ({
    visibility: document.visibilityState,
    bg: document.documentElement.getAttribute('data-bg'),
    reason: document.documentElement.getAttribute('data-bg-reason'),
    animations: document.getAnimations().map((animation) => animation.playState),
  }));
  await page.evaluate(() => window.__v3SetVisibility('visible'));
  await page.waitForTimeout(120);
  const visible = await page.evaluate(() => ({
    visibility: document.visibilityState,
    bg: document.documentElement.getAttribute('data-bg'),
    reason: document.documentElement.getAttribute('data-bg-reason'),
    animations: document.getAnimations().map((animation) => animation.playState),
  }));

  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
  await page.waitForTimeout(120);
  const pageShow = await page.evaluate(() => ({
    bg: document.documentElement.getAttribute('data-bg'),
    animations: document.getAnimations().length,
  }));
  await page.waitForTimeout(150);

  const afterInitial = requests.slice(initialRequests.length);
  const moduleOrigin = afterInitial.filter((item) => ['fetch', 'xhr', 'script', 'other', 'eventsource', 'websocket'].includes(item.type));
  expect.soft(afterInitial, '관찰 창 추가 요청 0').toEqual([]);
  expect.soft(moduleOrigin, '모듈 기원 요청 0').toEqual([]);
  expect.soft(requests.filter((item) => /\/assets\/v3\/motion\.[0-9a-f]{12}\.js$/.test(new URL(item.url).pathname)).length, '관찰 창 모듈 요청 1건 유지').toBe(1);
  console.log(`(e) observation initialRequests=${initialRequests.map((item) => `${item.type}:${new URL(item.url).pathname}`).join('|')} stopped=${JSON.stringify(stopped)} resumed=${JSON.stringify(resumed)} gradeSwitched=${JSON.stringify(gradeSwitched)} gradeRestored=${JSON.stringify(gradeRestored)} hidden=${JSON.stringify(hidden)} visible=${JSON.stringify(visible)} pageShow=${JSON.stringify(pageShow)} after=${afterInitial.length} moduleOrigin=${moduleOrigin.length} (pageshow persisted는 주입 관찰; 실제 bfcache는 T014)`);
});

test('(f) gzip Git 게시 바이트 첫 방문 running 표본: B-01 ≤150,000 B·B-03 load 뒤 모션 요청 0·B-04 ≤1,000,000 B', async ({ browser }, testInfo) => {
  const server = await startGzipPagesServer({ root: resolve(ROOT, 'docs') });
  let context = null;
  try {
    context = await createTestContext(browser, testInfo, { mode: 'motion', baseURL: server.url });
    const page = await context.newPage();
    const responses = [];
    const pending = [];
    page.on('response', (response) => {
      pending.push((async () => {
        try {
          const body = await response.body();
          responses.push({
            url: response.url(),
            path: new URL(response.url()).pathname,
            status: response.status(),
            bytes: body.length,
            type: response.request().resourceType(),
            encoding: response.headers()['content-encoding'] ?? null,
          });
        } catch {
          // 응답 본문을 읽지 못한 항목은 성공 표본 판정에서 제외한다.
        }
      })());
    });
    await page.goto(`${server.url}/`, { waitUntil: 'load' });
    await waitRunning(page, 3200);
    const perf = await page.evaluate(() => {
      const navigation = performance.getEntriesByType('navigation')[0];
      return {
        loadEventEnd: navigation?.loadEventEnd ?? null,
        domContentLoadedEventEnd: navigation?.domContentLoadedEventEnd ?? null,
        resources: performance.getEntriesByType('resource').map((entry) => ({
          name: entry.name,
          path: new URL(entry.name).pathname,
          initiatorType: entry.initiatorType,
          startTime: entry.startTime,
          responseEnd: entry.responseEnd,
          decodedBodySize: entry.decodedBodySize,
          transferSize: entry.transferSize,
        })),
      };
    });
    await page.waitForTimeout(150);
    await Promise.all(pending);

    const html = readFileSync(resolve(ROOT, 'docs/index.html'), 'utf8');
    const modulePath = `/${html.match(MODULE_SRC)?.[1]?.replace(/^\.\//, '') ?? ''}`;
    const moduleResponses = responses.filter((response) => response.path === modulePath);
    expect.soft(modulePath, 'HTML 모듈 경로').toMatch(/^\/assets\/v3\/motion\.[0-9a-f]{12}\.js$/);
    expect.soft(moduleResponses.length, '첫 탐색 모듈 응답 1건').toBe(1);
    expect.soft(moduleResponses[0]?.status, '모듈 응답 200').toBe(200);
    expect.soft(moduleResponses[0]?.encoding, '모듈 응답 gzip').toBe('gzip');
    const moduleResource = perf.resources.find((entry) => entry.path === modulePath);
    expect.soft(moduleResource, '모듈 Resource Timing 존재').toBeTruthy();
    if (moduleResource) {
      expect.soft(moduleResource.startTime, '모듈 요청 시작 < loadEventEnd').toBeLessThan(perf.loadEventEnd);
      expect.soft(moduleResource.initiatorType, '모듈 initiator script').toBe('script');
    }

    const responseBytes = new Map();
    for (const response of responses) {
      if (!responseBytes.has(response.path)) responseBytes.set(response.path, response.bytes);
    }
    const brandPath = '/brand.png';
    const brandBytes = statSync(resolve(ROOT, 'docs/brand.png')).size;
    const preLoadResources = perf.resources.filter((entry) => entry.startTime < perf.loadEventEnd);
    const afterLoadResources = perf.resources.filter((entry) => entry.startTime >= perf.loadEventEnd && entry.path !== brandPath);
    const brandObserved = perf.resources.some((entry) => entry.path === brandPath);
    const parts = [{ path: '/', bytes: responseBytes.get('/') ?? 0 }];
    for (const entry of preLoadResources) {
      if (entry.path === '/') continue;
      const bytes = responseBytes.get(entry.path) ?? entry.decodedBodySize ?? 0;
      parts.push({ path: entry.path, bytes, decoded: entry.decodedBodySize, transfer: entry.transferSize });
    }
    if (!brandObserved) parts.push({ path: brandPath, bytes: brandBytes, faviconCorrection: true });
    const b01 = parts.reduce((sum, part) => sum + part.bytes, 0);
    const afterLoadBytes = afterLoadResources.reduce((sum, entry) => sum + (responseBytes.get(entry.path) ?? entry.decodedBodySize ?? 0), 0);
    const b04 = b01 + afterLoadBytes;
    const b03Motion = afterLoadResources.filter((entry) => /\/assets\/v3\/|\/motion\.|\.js$/.test(entry.path) || entry.initiatorType === 'script');

    expect.soft(b01, `B-01 ${b01} ≤ 150,000 B`).toBeLessThanOrEqual(150000);
    expect.soft(b04, `B-04 ${b04} ≤ 1,000,000 B`).toBeLessThanOrEqual(1000000);
    expect.soft(afterLoadResources, 'load 뒤 추가 요청 0(B-03)').toEqual([]);
    expect.soft(b03Motion, 'load 뒤 모션 관련 요청 0(B-03)').toEqual([]);
    const gzipRequests = server.requests.filter((entry) => entry.status === 200 && entry.encoding === 'gzip');
    expect.soft(gzipRequests.length, 'gzip 제공 요청 존재').toBeGreaterThan(0);
    const bg = await page.evaluate(() => document.documentElement.getAttribute('data-bg'));
    expect.soft(bg, '표본 running 도달').toBe('running');
    console.log(`(f) bg=${bg} B-01=${b01} B-04=${b04} parts=${JSON.stringify(parts)} afterLoad=${JSON.stringify(afterLoadResources)} gzip=${gzipRequests.map((entry) => `${entry.path}:${entry.rawBytes}->${entry.sentBytes}`).join('|')} responses=${responses.map((response) => `${response.path}:${response.bytes}:${response.encoding}`).join('|')}`);
  } finally {
    if (context) await context.close().catch(() => {});
    await server.close();
  }
});

test('(g) 정상 로딩 콘솔 오류·잡히지 않은 예외 0', async ({ page }) => {
  const errors = [];
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(() => {
    window.__v3Unhandled = [];
    window.addEventListener('unhandledrejection', (event) => window.__v3Unhandled.push(String(event.reason)));
    window.addEventListener('error', (event) => window.__v3Unhandled.push(String(event.message)));
  });
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(500);
  const unhandled = await page.evaluate(() => window.__v3Unhandled ?? []);
  const bg = await page.evaluate(() => document.documentElement.getAttribute('data-bg'));
  expect.soft(errors, '콘솔 오류').toEqual([]);
  expect.soft(unhandled, '잡히지 않은 예외').toEqual([]);
  console.log(`(g) bg=${bg} consoleErrors=${errors.length} unhandled=${unhandled.length}`);
});

test('(h) 제3자 요청·저장소 쓰기·서비스 워커·캔버스/WebGL 0', async ({ page, baseURL }) => {
  const requests = [];
  page.on('request', (request) => requests.push(request.url()));
  await page.addInitScript(() => {
    window.__v3Storage = { writes: 0, idbOpens: 0, cookieSets: 0 };
    const wrapStorage = (name) => {
      const original = Storage.prototype[name];
      if (typeof original !== 'function') return;
      Storage.prototype[name] = function wrappedStorage(...args) {
        window.__v3Storage.writes += 1;
        return original.apply(this, args);
      };
    };
    for (const name of ['setItem', 'removeItem', 'clear']) wrapStorage(name);
    if (window.indexedDB) {
      const originalOpen = indexedDB.open.bind(indexedDB);
      indexedDB.open = (...args) => {
        window.__v3Storage.idbOpens += 1;
        return originalOpen(...args);
      };
    }
    const cookieDescriptor = Object.getOwnPropertyDescriptor(Document.prototype, 'cookie');
    if (cookieDescriptor?.set) {
      Object.defineProperty(Document.prototype, 'cookie', {
        configurable: true,
        get: cookieDescriptor.get,
        set(value) {
          window.__v3Storage.cookieSets += 1;
          return cookieDescriptor.set.call(this, value);
        },
      });
    }
    window.__v3Sw = { register: 0, getRegistrations: 0 };
    if (navigator.serviceWorker) {
      const sw = navigator.serviceWorker;
      if (typeof sw.register === 'function') {
        const original = sw.register.bind(sw);
        sw.register = (...args) => {
          window.__v3Sw.register += 1;
          return original(...args);
        };
      }
      if (typeof sw.getRegistrations === 'function') {
        const original = sw.getRegistrations.bind(sw);
        sw.getRegistrations = (...args) => {
          window.__v3Sw.getRegistrations += 1;
          return original(...args);
        };
      }
    }
  });
  await addMotionProbe(page);
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(500);
  const info = await page.evaluate(() => ({
    storage: window.__v3Storage,
    sw: window.__v3Sw,
    canvasElements: document.querySelectorAll('canvas').length,
    bg: document.documentElement.getAttribute('data-bg'),
  }));
  const { instrumentation } = await readMotionProbe(page);
  const origin = new URL(baseURL).origin;
  const thirdParty = requests.filter((url) => new URL(url).origin !== origin);
  expect.soft(thirdParty, '제3자 요청 0').toEqual([]);
  expect.soft(info.storage, '저장소 쓰기 0').toEqual({ writes: 0, idbOpens: 0, cookieSets: 0 });
  expect.soft(info.sw, '서비스 워커 등록·조회 0').toEqual({ register: 0, getRegistrations: 0 });
  expect.soft(info.canvasElements, 'canvas 요소 0').toBe(0);
  expect.soft(instrumentation.canvas.getContextCalls, 'canvas getContext 0').toBe(0);
  expect.soft(instrumentation.webgl.webglCalls, 'WebGL getContext 0').toBe(0);
  console.log(`(h) bg=${info.bg} requests=${requests.length} thirdParty=${thirdParty.length} storage=${JSON.stringify(info.storage)} sw=${JSON.stringify(info.sw)} canvas=${info.canvasElements} getContext=${instrumentation.canvas.getContextCalls} webgl=${instrumentation.webgl.webglCalls}`);
});
