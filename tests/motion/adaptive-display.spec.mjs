import { expect, test } from '@playwright/test';
import { SCREEN_CONDITIONS, createTestContext } from '../helpers/context-mode.mjs';
import { installDisplaySim } from '../helpers/display-sim.mjs';
import { computeAdaptiveTimeline } from '../helpers/motion-faults.mjs';

// 적응 판정(plan D-25 개정)이 "느린 기기"만 잡고 "화면 주사율·위상"은 잡지 않는지 확인한다.
// 가상 화면(helpers/display-sim.mjs)이 실제 제품 모듈에 결정적인 프레임을 준다. 실제 시간으로 재는 F11·F11b와 짝이다.

// 화면 시간은 가상이지만 계산은 실제 CPU가 한다. 가장 긴 (k1)·(k6)은 보통 20~30초, PC가 바쁘면 90초쯤 걸린다.
test.describe.configure({ timeout: 240000 });

const KEYFRAMES = { Q60: 242, Q30: 122 };
// 실제 화면의 60Hz는 정확히 단계 길이(1/60초)와 같지 않다. 헤드리스 실측 표류(약 -0.04 ms/s)를 그대로 쓴다.
const DRIFTING = (hz) => hz * (1 - 4e-5);

const gradeOf = (testInfo) => {
  const { width, height } = testInfo.project.use.viewport;
  return SCREEN_CONDITIONS[`${width}x${height}`].grade;
};

// before만큼 정상으로 재생한 뒤 configure(화면 조건) 또는 act(도구 동작)를 적용하고 ms만큼 더 재생한다.
async function simulate(browser, testInfo, { hz, ms, timerMs = 0, startDelayMs = 0, before = 0, configure = null, act = null, withFrames = false }) {
  const context = await createTestContext(browser, testInfo, { mode: 'motion', baseURL: testInfo.project.use.baseURL });
  try {
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await page.addInitScript(installDisplaySim, { hz, timerMs, startDelayMs });
    await page.goto('/');
    const started = await page.evaluate(() => window.__v3Sim.start());
    const result = await page.evaluate(async ([lead, options, action, duration, frames]) => {
      const sim = window.__v3Sim;
      if (lead > 0) await sim.run(lead);
      let changedAt = null;
      if (options) changedAt = sim.configure(options);
      else if (action) changedAt = sim[action[0]](...action.slice(1));
      return { ...(await sim.run(duration, { withFrames: frames })), changedAt };
    }, [before, configure, act, ms, withFrames]);
    return { ...result, startedBg: started.bg, pageErrors };
  } finally {
    await context.close();
  }
}

const describeRun = (result) => {
  const start = result.states.find((state) => state.bg === 'running')?.t ?? 0;
  const at = (t) => `${((t - start) / 1000).toFixed(1)}s`;
  const grades = result.created.filter((_, index) => index % 2 === 0).map((item) => `${item.keyframes}@${at(item.t)}`);
  const last = result.states.at(-1);
  return `${grades.join('→')} 끝=${last.bg}${last.reason ? `/${last.reason}` : ''}@${at(last.t)}`;
};

function expectHealthy(result, label, keyframes) {
  expect.soft(result.startedBg, `${label}: 시작 running`).toBe('running');
  expect.soft(`${result.bg}/${result.reason}`, `${label}: 정상 프레임이면 running 유지 (${describeRun(result)})`).toBe('running/null');
  expect.soft(result.alive.map((item) => item.keyframes), `${label}: 갱신 등급 유지 (${describeRun(result)})`).toEqual([keyframes, keyframes]);
  expect.soft(result.pageErrors, `${label}: pageerror 0`).toEqual([]);
}

test('(k1) 주사율: 프레임이 제때 나오는 화면(60~240Hz)은 등급을 유지하고 저속 화면(30·45·48·50Hz)도 계속 재생한다', async ({ browser }, testInfo) => {
  const grade = gradeOf(testInfo);
  const summary = [];
  for (const hz of [59.94, 60, 72, 75, 90, 100, 120, 144, 165, 240]) {
    const result = await simulate(browser, testInfo, { hz, ms: 30000 });
    expectHealthy(result, `${hz}Hz`, KEYFRAMES[grade]);
    summary.push(`${hz}Hz ${describeRun(result)}`);
  }
  // Safari는 rAF 시각과 currentTime을 1 ms 단위로 내린다. 반올림 때문에 프레임이 늦은 것으로 보이면 안 된다.
  for (const hz of [60, 120]) {
    const result = await simulate(browser, testInfo, { hz, timerMs: 1, ms: 30000 });
    expectHealthy(result, `${hz}Hz·1ms 시계`, KEYFRAMES[grade]);
    summary.push(`${hz}Hz·1ms 시계 ${describeRun(result)}`);
  }
  // 프레임 간격이 Q60 기준(20 ms) 이상인 화면은 Q30으로 내려갈 수 있지만 모션을 끄지 않는다.
  for (const hz of [30, 45, 48, 50]) {
    const result = await simulate(browser, testInfo, { hz, ms: 30000 });
    expect.soft(`${result.bg}/${result.reason}`, `${hz}Hz: 저속 화면도 running 유지 (${describeRun(result)})`).toBe('running/null');
    expect.soft(result.alive.length, `${hz}Hz: 객체 2`).toBe(2);
    summary.push(`${hz}Hz ${describeRun(result)}`);
  }
  console.log(`(k1) grade=${grade} ${summary.join(' | ')}`);
});

test('(k2) 위상 표류: 60·120Hz 실제 화면처럼 위상이 표본 경계를 지나도 10분 동안 등급과 running을 유지한다', async ({ browser }, testInfo) => {
  const grade = gradeOf(testInfo);
  const summary = [];
  for (const hz of [60, 120]) {
    const result = await simulate(browser, testInfo, { hz: DRIFTING(hz), ms: 600000 });
    expectHealthy(result, `${hz}Hz 표류`, KEYFRAMES[grade]);
    summary.push(`${hz}Hz ${describeRun(result)}`);
  }
  console.log(`(k2) grade=${grade} ${summary.join(' | ')}`);
});

test('(k3) 저성능: 늦은 프레임·느린 진행은 규칙대로 하강·종료하고 시각이 독립 산출과 맞는다', async ({ browser }, testInfo) => {
  const grade = gradeOf(testInfo);
  const summary = [];
  const cases = [
    { name: '프레임마다 60ms 지연', configure: { busyMs: 60 }, slowFrame: 1000 / 15 },
    { name: '프레임마다 40ms 지연', configure: { busyMs: 40 }, slowFrame: 50 },
    { name: '진행 속도 0.25배', configure: { playbackRate: 0.25 }, slowFrame: 1000 / 60 },
  ];
  for (const { name, configure, slowFrame } of cases) {
    const result = await simulate(browser, testInfo, { hz: 60, ms: 60000, configure, withFrames: true });
    const timeline = computeAdaptiveTimeline(result.frames);
    const tolerance = slowFrame + 1;
    expect.soft(`${result.bg}/${result.reason}`, `${name}: 최저 등급에서도 느리면 perf (${describeRun(result)})`).toBe('fallback/perf');
    const downgrade = result.created.find((item, index) => index >= 2 && item.keyframes === KEYFRAMES.Q30);
    if (grade === 'Q60') {
      expect.soft(downgrade, `${name}: Q60 → Q30 하강`).toBeTruthy();
      expect.soft(Math.abs((downgrade?.t ?? 0) - (timeline.expectedDowngradeAt ?? NaN)), `${name}: 하강 시각 = 초과 시작 + 2,000 ms`).toBeLessThanOrEqual(tolerance);
      expect.soft(downgrade?.t ?? 0, `${name}: 하강은 저하 뒤`).toBeGreaterThan(result.changedAt);
    } else {
      expect.soft(downgrade, `${name}: 모바일은 하강 없이 종료`).toBeUndefined();
    }
    const ended = result.states.find((state) => state.bg === 'fallback');
    expect.soft(Math.abs((ended?.t ?? 0) - (timeline.expectedFallbackAt ?? NaN)), `${name}: 종료 시각 = 초과 시작 + 5,000 ms`).toBeLessThanOrEqual(tolerance);
    expect.soft(result.alive.length, `${name}: 종료 뒤 객체 0`).toBe(0);
    summary.push(`${name} ${describeRun(result)}`);
  }
  // 30fps는 낼 수 있는 기기(간격 p95 ≤ 40 ms): 데스크톱은 Q30으로 내려가고, 두 등급 모두 모션은 계속된다.
  for (const { name, configure } of [
    { name: '꾸준한 30fps', configure: { busyMs: 20 } },
    { name: '프레임 15% 누락(연속 누락 약 2%)', configure: { dropRate: 0.15 } },
  ]) {
    const result = await simulate(browser, testInfo, { hz: 60, ms: 60000, configure });
    expectHealthy(result, name, KEYFRAMES.Q30);
    summary.push(`${name} ${describeRun(result)}`);
  }
  // 연속 누락(50 ms 간격)이 5%를 넘으면 30fps도 못 내는 기기다.
  const heavy = await simulate(browser, testInfo, { hz: 60, ms: 60000, configure: { dropRate: 0.3 } });
  expect.soft(`${heavy.bg}/${heavy.reason}`, `프레임 30% 누락(연속 누락 약 9%): perf (${describeRun(heavy)})`).toBe('fallback/perf');
  summary.push(`30% 누락 ${describeRun(heavy)}`);
  console.log(`(k3) grade=${grade} ${summary.join(' | ')}`);
});

// 제품이 본 프레임 시각에서 매 프레임 이어 본 구간(측정)의 수를 센다.
const measuredWindows = (looks, frameMs) => {
  let windows = 0;
  let streak = 1;
  for (let index = 1; index < looks.length; index += 1) {
    streak = looks[index] - looks[index - 1] <= frameMs * 1.5 ? streak + 1 : 1;
    if (streak === 121) windows += 1;
  }
  return windows;
};

test('(k4) 감시 비용: 정상 화면은 창 하나를 잰 뒤 10초 쉬고, 쉬는 동안은 1초에 한 번만 프레임을 요청한다', async ({ browser }, testInfo) => {
  const grade = gradeOf(testInfo);
  const summary = [];
  for (const hz of [60, 120]) {
    const frameMs = 1000 / hz;
    const result = await simulate(browser, testInfo, { hz, ms: 60000 });
    expectHealthy(result, `${hz}Hz`, KEYFRAMES[grade]);
    const share = result.looks.length / (60 * hz);
    const longest = Math.max(...result.looks.slice(1).map((t, index) => t - result.looks[index]));
    const windows = measuredWindows(result.looks, frameMs);
    // 창은 120개 간격이라 60Hz는 12초마다 2초, 120Hz는 11초마다 1초를 잰다.
    expect.soft(share, `${hz}Hz: 제품이 요청한 프레임 비율`).toBeLessThanOrEqual(0.2);
    expect.soft(longest, `${hz}Hz: 쉬는 동안에도 1초마다 위치를 본다`).toBeLessThanOrEqual(1000 + 2 * frameMs);
    expect.soft(windows, `${hz}Hz: 60초 동안 다시 잰 횟수`).toBeGreaterThanOrEqual(5);
    summary.push(`${hz}Hz 요청 비율 ${(share * 100).toFixed(1)}% 최장 공백 ${longest.toFixed(0)}ms 측정 ${windows}회`);
  }
  console.log(`(k4) grade=${grade} ${summary.join(' | ')}`);
});

test('(k5) 쉬는 동안 시작된 저하: 다음 측정에서 잡아 규칙대로 하강·종료한다', async ({ browser }, testInfo) => {
  const grade = gradeOf(testInfo);
  const summary = [];
  for (const { name, configure, slowFrame } of [
    { name: '프레임마다 60ms 지연', configure: { busyMs: 60 }, slowFrame: 1000 / 15 },
    { name: '진행 속도 0.25배', configure: { playbackRate: 0.25 }, slowFrame: 1000 / 60 },
  ]) {
    // 60Hz 첫 측정은 약 2초에 끝난다. 쉬기 시작한 직후와 끝나기 직전에 각각 느려진다.
    for (const before of [3000, 11000]) {
      const label = `${name}·${before / 1000}초 뒤`;
      const result = await simulate(browser, testInfo, { hz: 60, before, ms: 60000, configure, withFrames: true });
      const timeline = computeAdaptiveTimeline(result.frames);
      const tolerance = slowFrame + 1;
      const detectBy = result.changedAt + 10000 + 121 * slowFrame;
      expect.soft(`${result.bg}/${result.reason}`, `${label}: 최저 등급에서도 느리면 perf (${describeRun(result)})`).toBe('fallback/perf');
      const downgrade = result.created.find((item, index) => index >= 2 && item.keyframes === KEYFRAMES.Q30);
      if (grade === 'Q60') {
        expect.soft(downgrade?.t ?? Infinity, `${label}: 늦어도 쉬는 시간 + 창 하나 + 2,000 ms 안에 하강`).toBeLessThanOrEqual(detectBy + 2000 + tolerance);
        expect.soft(downgrade?.t ?? 0, `${label}: 하강은 저하 뒤`).toBeGreaterThan(result.changedAt);
        expect.soft(Math.abs((downgrade?.t ?? 0) - (timeline.expectedDowngradeAt ?? NaN)), `${label}: 하강 시각이 독립 산출과 같다`).toBeLessThanOrEqual(tolerance);
      } else {
        expect.soft(downgrade, `${label}: 모바일은 하강 없이 종료`).toBeUndefined();
      }
      const ended = result.states.find((state) => state.bg === 'fallback');
      expect.soft(Math.abs((ended?.t ?? 0) - (timeline.expectedFallbackAt ?? NaN)), `${label}: 종료 시각이 독립 산출과 같다`).toBeLessThanOrEqual(tolerance);
      expect.soft(result.alive.length, `${label}: 종료 뒤 객체 0`).toBe(0);
      summary.push(`${label} ${describeRun(result)}`);
    }
  }
  console.log(`(k5) grade=${grade} ${summary.join(' | ')}`);
});

test('(k6) 정체: 재는 동안이든 쉬는 동안이든 밖에서 멈추면 약 1,000ms에 runtime-error, 메인 스레드가 한 번 막힌 것은 정체가 아니다', async ({ browser }, testInfo) => {
  const grade = gradeOf(testInfo);
  const summary = [];
  // 앞의 둘은 재는 동안, 나머지는 쉬는 동안이다. 1초에 한 번 보는 시점과 어긋나게 여러 번 멈춰 본다.
  for (const before of [200, 1500, 3000, 3250, 3500, 3750, 9900]) {
    const result = await simulate(browser, testInfo, { hz: 60, before, act: ['pause'], ms: 3000 });
    const ended = result.states.find((state) => state.bg === 'fallback');
    const elapsed = (ended?.t ?? Infinity) - result.changedAt;
    expect.soft(`${result.bg}/${result.reason}`, `${before}ms 뒤 정지`).toBe('fallback/runtime-error');
    expect.soft(elapsed, `${before}ms 뒤 정지: 너무 이르지 않다`).toBeGreaterThanOrEqual(900);
    expect.soft(elapsed, `${before}ms 뒤 정지: 1,000ms + 프레임 안팎`).toBeLessThanOrEqual(1100);
    summary.push(`${before}→${elapsed.toFixed(0)}ms`);
  }
  // 제품이 위치를 보는 바로 그 프레임에서 멈추면 정지가 아직 확정되지 않았다. 앞은 재는 동안, 뒤는 쉬는 동안이다.
  for (const before of [200, 3000]) {
    const result = await simulate(browser, testInfo, { hz: 60, before, act: ['pauseAtLook'], ms: 4000 });
    const ended = result.states.find((state) => state.bg === 'fallback');
    const elapsed = (ended?.t ?? Infinity) - result.pausedAt;
    expect.soft(`${result.bg}/${result.reason}`, `${before}ms 뒤 보는 순간 정지`).toBe('fallback/runtime-error');
    expect.soft(elapsed, `${before}ms 뒤 보는 순간 정지: 너무 이르지 않다`).toBeGreaterThanOrEqual(900);
    expect.soft(elapsed, `${before}ms 뒤 보는 순간 정지: 1,000ms + 프레임 안팎`).toBeLessThanOrEqual(1100);
    summary.push(`보는 순간 ${before}→${elapsed.toFixed(0)}ms`);
  }
  for (const before of [500, 3000]) {
    const result = await simulate(browser, testInfo, { hz: 60, before, act: ['block', 3000], ms: 30000 });
    expectHealthy(result, `${before}ms 뒤 3초 막힘`, KEYFRAMES[grade]);
  }
  console.log(`(k6) grade=${grade} ${summary.join(' | ')}`);
});

test('(k7) 시작 대기: 화면을 그리는 일이 밀려 재생 시작이 1초 넘게 늦어도 정체가 아니고, 시작한 뒤의 정체는 그대로 잡는다', async ({ browser }, testInfo) => {
  const grade = gradeOf(testInfo);
  const summary = [];
  // 실제 브라우저는 합성이 밀리면 play() 뒤에도 pending으로 남는다. 그동안 프레임이 계속 오기도 하고 한 번 길게 끊기기도 한다.
  for (const { name, startDelayMs, before, act } of [
    { name: '프레임은 오는데 시작만 1.3초 늦음', startDelayMs: 1300 },
    { name: '프레임은 오는데 시작만 2.5초 늦음', startDelayMs: 2500 },
    { name: '1.3초 끊긴 뒤 시작', startDelayMs: 1300, before: 34, act: ['block', 1300] },
    { name: '1.3초 끊긴 뒤에도 시작 전', startDelayMs: 1500, before: 34, act: ['block', 1300] },
  ]) {
    const result = await simulate(browser, testInfo, { hz: 60, startDelayMs, before, act, ms: 6000, withFrames: true });
    expectHealthy(result, name, KEYFRAMES[grade]);
    const [first, last] = [result.frames[0], result.frames.at(-1)].map((frame) => Math.min(...(frame?.times ?? [NaN])));
    expect.soft(last - first, `${name}: 시작한 뒤 움직인다`).toBeGreaterThan(3000);
    summary.push(`${name} ${describeRun(result)}`);
  }
  const stopped = await simulate(browser, testInfo, { hz: 60, startDelayMs: 1300, before: 3000, act: ['pause'], ms: 3000 });
  const elapsed = (stopped.states.find((state) => state.bg === 'fallback')?.t ?? Infinity) - stopped.changedAt;
  expect.soft(`${stopped.bg}/${stopped.reason}`, '늦게 시작한 뒤 정지').toBe('fallback/runtime-error');
  expect.soft(elapsed, '늦게 시작한 뒤 정지: 너무 이르지 않다').toBeGreaterThanOrEqual(900);
  expect.soft(elapsed, '늦게 시작한 뒤 정지: 1,000ms + 프레임 안팎').toBeLessThanOrEqual(1100);
  console.log(`(k7) grade=${grade} ${summary.join(' | ')} 정지→${elapsed.toFixed(0)}ms`);
});
