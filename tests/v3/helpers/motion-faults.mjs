// T011 실패 주입 행렬 검사 도우미(제품 코드 아님).
// 제품에는 시험용 전역 후크를 두지 않는다(plan D-20). 모든 주입·계측은 검사가 initScript/route로만 넣는다.

export const MOTION_PATH_RE = /\/assets\/v3\/motion\.[0-9a-f]{12}\.js$/;

// 모든 사례 공통: 처리되지 않은 거부·window error를 페이지 안에서 기록한다.
export function installErrorProbe() {
  window.__v3Errors = { unhandled: [], errors: [] };
  window.addEventListener('unhandledrejection', (event) => {
    window.__v3Errors.unhandled.push(String(event.reason?.message ?? event.reason));
  });
  window.addEventListener('error', (event) => {
    window.__v3Errors.errors.push(String(event.message ?? event.error ?? 'error'));
  });
}

// F7c·F11·F11b·F15(F7c)용 선택 주입. 설치 시점에는 아무 것도 바꾸지 않고,
// 검사가 running 뒤 arm/start를 호출할 때만 해당 주입을 활성화한다.
export function installFaultHooks() {
  if (window.__v3Faults) return;
  const nativeRaf = window.requestAnimationFrame;
  const nativeAnimate = Element.prototype.animate;
  const state = {
    records: [],
    reads: [],
    busyMs: 0,
    injectedAt: null,
    slowActive: false,
    slowAt: null,
    armedCurrentTime: false,
    currentTimeThrowAt: null,
    resizeAt: null,
    resizeCount: 0,
    frameTs: null,
  };

  window.addEventListener('resize', () => {
    state.resizeCount += 1;
    if (state.resizeAt === null) state.resizeAt = performance.now();
  }, { capture: true });

  if (typeof nativeRaf === 'function') {
    window.requestAnimationFrame = function faultRaf(callback) {
      return nativeRaf.call(window, (timestamp) => {
        const t = performance.now();
        state.frameTs = timestamp;
        try {
          const animations = typeof document.getAnimations === 'function' ? document.getAnimations() : [];
          if (state.records.length < 20000) {
            state.records.push({
              t,
              bg: document.documentElement?.getAttribute('data-bg') ?? null,
              times: animations.map((animation) => animation.currentTime),
              keyframes: animations.map((animation) => animation.effect?.getKeyframes?.().length ?? null),
              rates: animations.map((animation) => animation.playbackRate),
              playStates: animations.map((animation) => animation.playState),
              targets: animations.map((animation) => animation.effect?.target?.getAttribute?.('data-a') ?? null),
              busy: state.busyMs > 0,
              slow: state.slowActive,
            });
          }
        } catch {
          // 기록 실패는 주입 대상 동작을 바꾸지 않는다.
        }
        const result = callback(timestamp);
        if (state.busyMs > 0) {
          // F11: rAF 콜백마다 주 스레드를 실제로 60ms 바쁘게 점유한다(동기 대기, 타이머를 막지 않는 위치).
          // 콜백 안에서 바로 기다리면 상태 기록(MutationObserver)이 대기 뒤로 밀려 제품의 전환이 늘 60 ms 늦게 보인다.
          // 같은 콜백의 마이크로태스크 끝에서 기다려 기록이 먼저 남게 한다.
          const { busyMs } = state;
          queueMicrotask(() => {
            const until = performance.now() + busyMs;
            while (performance.now() < until);
          });
        }
        return result;
      });
    };
  }

  if (typeof nativeAnimate === 'function') {
    Element.prototype.animate = function faultAnimate(...args) {
      const animation = nativeAnimate.apply(this, args);
      if (state.slowActive) {
        try {
          animation.playbackRate = 0.25;
        } catch {
          // 이미 취소된 객체 등은 무시한다.
        }
      }
      return animation;
    };
  }

  // 적응 판정이 실제로 읽은 currentTime 값과 시각을 주입 기록으로 남긴다(제품 내부 상태 접근 아님).
  try {
    const descriptor = Object.getOwnPropertyDescriptor(Animation.prototype, 'currentTime');
    if (descriptor && typeof descriptor.get === 'function' && typeof descriptor.set === 'function') {
      Object.defineProperty(Animation.prototype, 'currentTime', {
        configurable: true,
        enumerable: descriptor.enumerable,
        get() {
          const value = descriptor.get.call(this);
          try {
            if (state.reads.length < 20000
              && value > 0
              && this.playState === 'running'
              && document.documentElement?.getAttribute('data-bg') === 'running') {
              state.reads.push({
                t: performance.now(),
                ts: state.frameTs,
                value,
                target: this.effect?.target?.getAttribute?.('data-a') ?? null,
                keyframes: this.effect?.getKeyframes ? this.effect.getKeyframes().length : null,
                rate: this.playbackRate,
              });
            }
          } catch {
            // 기록 실패는 읽기 결과를 바꾸지 않는다.
          }
          return value;
        },
        set: descriptor.set,
      });
    }
  } catch {
    // 접근자 래핑 실패는 주입 기록만 생략한다.
  }

  window.__v3Faults = {
    startBusyRaf(ms) {
      state.busyMs = ms;
      state.injectedAt = performance.now();
      return state.injectedAt;
    },
    startSlowPlayback() {
      state.slowActive = true;
      state.slowAt = performance.now();
      try {
        for (const animation of document.getAnimations()) animation.playbackRate = 0.25;
      } catch {
        // 현재 객체에 적용 실패해도 새 객체 래퍼는 유지한다.
      }
      return state.slowAt;
    },
    armCurrentTimeThrow() {
      const descriptor = Object.getOwnPropertyDescriptor(Animation.prototype, 'currentTime');
      if (!descriptor || typeof descriptor.set !== 'function') {
        throw new Error('currentTime setter not found');
      }
      Object.defineProperty(Animation.prototype, 'currentTime', {
        configurable: true,
        enumerable: descriptor.enumerable,
        get: descriptor.get,
        set() {
          state.currentTimeThrowAt = performance.now();
          throw new Error('v3-fault-currentTime-setter');
        },
      });
      state.armedCurrentTime = true;
      return performance.now();
    },
    snapshot() {
      return {
        records: state.records.map((record) => ({
          ...record,
          times: [...record.times],
          keyframes: [...record.keyframes],
          rates: [...record.rates],
          playStates: [...record.playStates],
          targets: [...record.targets],
        })),
        reads: state.reads.map((read) => ({ ...read })),
        busyMs: state.busyMs,
        injectedAt: state.injectedAt,
        slowActive: state.slowActive,
        slowAt: state.slowAt,
        armedCurrentTime: state.armedCurrentTime,
        currentTimeThrowAt: state.currentTimeThrowAt,
        resizeAt: state.resizeAt,
        resizeCount: state.resizeCount,
      };
    },
  };
}

// F3b: load 뒤 제품이 처음 요청한 rAF 콜백 하나를 setTimeout으로 4,500ms 보류한다.
// 주 스레드를 막지 않으며, 보류된 콜백이 실제로 늦게 실행되는지 기록한다. 취소는 무시한다.
export function installDelayFirstRafAfterLoad({ delayMs = 4500 } = {}) {
  const nativeRaf = window.requestAnimationFrame;
  const nativeCancel = window.cancelAnimationFrame;
  const DELAYED_ID = 424242;
  const state = {
    delayMs,
    loadFired: false,
    requestedAt: null,
    lateExecutedAt: null,
    delayedRequests: 0,
    otherRequestsAfterDelay: 0,
  };
  window.addEventListener('load', () => {
    state.loadFired = true;
  }, { capture: true });
  window.requestAnimationFrame = function delayedRaf(callback) {
    if (state.loadFired && state.delayedRequests === 0) {
      state.delayedRequests += 1;
      state.requestedAt = performance.now();
      setTimeout(() => {
        state.lateExecutedAt = performance.now();
        callback(performance.now());
      }, delayMs);
      return DELAYED_ID;
    }
    if (state.delayedRequests > 0) state.otherRequestsAfterDelay += 1;
    return nativeRaf.call(window, callback);
  };
  window.cancelAnimationFrame = function delayedCancel(id) {
    if (id === DELAYED_ID) return;
    return nativeCancel.call(window, id);
  };
  window.__v3DelayFault = {
    snapshot() {
      return { ...state };
    },
  };
}

// F4: Element.prototype.animate 삭제(사전 부재 기록).
export function installDeleteAnimate() {
  try {
    delete Element.prototype.animate;
  } catch {
    // 아래에서 defineProperty로 한 번 더 시도한다.
  }
  if (typeof Element.prototype.animate === 'function') {
    try {
      Object.defineProperty(Element.prototype, 'animate', { value: undefined, configurable: true, writable: true });
    } catch {
      // 삭제 실패는 사전 단언에서 드러난다.
    }
  }
  window.__v3Precheck = { animateType: typeof Element.prototype.animate };
}

// F6: Animation.prototype의 pause / cancel / currentTime 접근자 제거(사전 부재 기록).
export function installDeleteAnimationMember({ member }) {
  const proto = Animation.prototype;
  try {
    delete proto[member];
  } catch {
    // 아래에서 함수면 undefined로 대체 시도.
  }
  if (member !== 'currentTime' && typeof proto[member] === 'function') {
    try {
      Object.defineProperty(proto, member, { value: undefined, configurable: true, writable: true });
    } catch {
      // 삭제 실패는 사전 단언에서 드러난다.
    }
  }
  window.__v3Precheck = {
    member,
    pauseType: typeof proto.pause,
    playType: typeof proto.play,
    cancelType: typeof proto.cancel,
    currentTimeIn: 'currentTime' in proto,
  };
}

// F5/F5b: animate를 지정한 호출 번호에서만 예외로 만든다.
export function installAnimateThrow({ throwOnCall }) {
  const nativeAnimate = Element.prototype.animate;
  let calls = 0;
  let thrown = 0;
  Element.prototype.animate = function throwingAnimate(...args) {
    calls += 1;
    if (calls === throwOnCall) {
      thrown += 1;
      throw new Error(`v3-fault-animate-${throwOnCall}`);
    }
    return nativeAnimate.apply(this, args);
  };
  window.__v3AnimateFault = {
    snapshot() {
      return { calls, thrown };
    },
  };
}

// F5c: 위치(currentTime) 설정이 예외를 낸다.
export function installCurrentTimeThrow() {
  const native = Object.getOwnPropertyDescriptor(Animation.prototype, 'currentTime');
  Object.defineProperty(Animation.prototype, 'currentTime', {
    ...native,
    set() {
      throw new Error('v3-fault-current-time');
    },
  });
}

// F8a/F8b: 하드웨어 동시성/메모리 중 하나만 2로 만든다(다른 값은 정상 8).
export function installLowEnd({ key, value }) {
  const apply = (target) => {
    try {
      Object.defineProperty(target, key, { configurable: true, get: () => value });
      return true;
    } catch {
      return false;
    }
  };
  if (!apply(navigator)) apply(Navigator.prototype);
  const other = key === 'hardwareConcurrency' ? 'deviceMemory' : 'hardwareConcurrency';
  if (!Object.prototype.hasOwnProperty.call(navigator, other)) {
    try {
      Object.defineProperty(navigator, other, { configurable: true, get: () => 8 });
    } catch {
      // 환경 기본값을 그대로 쓸 수 있다.
    }
  }
  window.__v3Precheck = {
    key,
    value: navigator[key],
    hardwareConcurrency: navigator.hardwareConcurrency,
    deviceMemory: navigator.deviceMemory,
  };
}

// F9: connection.saveData=true.
export function installSaveData() {
  const connection = { saveData: true };
  const apply = (target) => {
    try {
      Object.defineProperty(target, 'connection', { configurable: true, get: () => connection });
      return true;
    } catch {
      return false;
    }
  };
  if (!apply(navigator)) apply(Navigator.prototype);
  window.__v3Precheck = { saveData: navigator.connection?.saveData };
}

// F7d: 각 애니메이션의 finished를 검사가 통제하는 Promise로 바꿔, 정상 교체 뒤 이전 세대 거부를 실제로 주입한다.
// 제품이 거부를 소비하지 않으면 unhandledrejection으로 드러난다.
export function installFinishedControl() {
  const nativeAnimate = Element.prototype.animate;
  const controls = [];
  Element.prototype.animate = function controlledFinishedAnimate(...args) {
    const animation = nativeAnimate.apply(this, args);
    let reject;
    const promise = new Promise((resolve, rejectPromise) => {
      reject = rejectPromise;
    });
    controls.push({ animation, reject, target: animation.effect?.target?.getAttribute?.('data-a') ?? null });
    try {
      Object.defineProperty(animation, 'finished', { configurable: true, get: () => promise });
    } catch {
      // 정의 실패 시 기본 finished를 쓴다.
    }
    return animation;
  };
  window.__v3FinishedControl = {
    snapshot() {
      return {
        total: controls.length,
        items: controls.map((control) => ({
          target: control.target,
          playState: control.animation.playState,
          currentTime: control.animation.currentTime,
        })),
      };
    },
    rejectGeneration(startIndex, endIndex) {
      const rejected = [];
      for (let index = startIndex; index < Math.min(endIndex, controls.length); index += 1) {
        controls[index].reject(new DOMException('v3-fault-late-rejection', 'AbortError'));
        rejected.push(index);
      }
      return rejected;
    },
  };
}

// 모바일 프로젝트(coarse pointer)에서는 뷰포트 폭만 바꿔도 등급 조건이 바뀌지 않는다.
// F7c·F7d·F15(F7c)의 등급 조건 변화를 모바일 context에서도 실제 change 이벤트로 주입하기 위한 검사 전용 토글.
export function installGradeMediaControl() {
  const nativeMatchMedia = window.matchMedia.bind(window);
  const GRADE = '(max-width: 767px), (pointer: coarse)';
  const nativeList = nativeMatchMedia(GRADE);
  let matches = nativeList.matches;
  const listeners = new Set();
  const fake = {
    media: GRADE,
    get matches() {
      return matches;
    },
    onchange: null,
    addEventListener(type, listener) {
      if (type === 'change' && listener) listeners.add(listener);
    },
    removeEventListener(type, listener) {
      if (type === 'change') listeners.delete(listener);
    },
    addListener(listener) {
      if (listener) listeners.add(listener);
    },
    removeListener(listener) {
      listeners.delete(listener);
    },
  };
  window.matchMedia = function gradeMediaControl(media) {
    if (String(media) === GRADE) return fake;
    return nativeMatchMedia(media);
  };
  window.__v3GradeMedia = {
    set(next) {
      const value = Boolean(next);
      if (value !== matches) {
        matches = value;
        const event = { type: 'change', matches, media: GRADE, target: fake, currentTarget: fake };
        for (const listener of [...listeners]) {
          if (typeof listener === 'function') listener.call(fake, event);
          else listener?.handleEvent?.(event);
        }
      }
      return matches;
    },
    snapshot() {
      return { matches, listeners: listeners.size };
    },
  };
}

export async function waitForPage(page, predicate, { timeout = 6000, interval = 40 } = {}) {
  const started = Date.now();
  let lastError = null;
  while (Date.now() - started < timeout) {
    try {
      const result = await page.evaluate(predicate);
      if (result) return true;
      lastError = null;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
  if (lastError) throw lastError;
  return false;
}

export async function readMotionState(page) {
  return page.evaluate(() => {
    const root = document.documentElement;
    const button = document.querySelector('.motion-toggle');
    const animations = typeof document.getAnimations === 'function' ? document.getAnimations() : [];
    const split = [...document.querySelectorAll('#top .art svg[data-cue="split"]')].map((svg) => getComputedStyle(svg).transform);
    return {
      bg: root.getAttribute('data-bg'),
      reason: root.getAttribute('data-bg-reason'),
      button: {
        exists: Boolean(button),
        hidden: button ? button.hasAttribute('hidden') : null,
        visible: button ? button.checkVisibility({ visibilityProperty: true }) : false,
        pressed: button?.getAttribute('aria-pressed') ?? null,
        title: button?.getAttribute('title') ?? null,
      },
      animations: animations.map((animation) => ({
        target: animation.effect?.target?.getAttribute?.('data-a') ?? null,
        cue: animation.effect?.target?.getAttribute?.('data-cue') ?? null,
        playState: animation.playState,
        currentTime: animation.currentTime,
        keyframes: animation.effect?.getKeyframes?.().length ?? null,
        playbackRate: animation.playbackRate,
      })),
      alive: animations.length,
      running: animations.filter((animation) => animation.playState === 'running').length,
      split,
      overflow: root.scrollWidth - window.innerWidth,
      visibility: document.visibilityState,
      scrollY: window.scrollY,
    };
  });
}

export async function readCommonState(page) {
  return page.evaluate(() => {
    const root = document.documentElement;
    const copy = document.querySelector('#top .hero-copy')?.innerText ?? '';
    const links = [...document.querySelectorAll('#top a[href]')]
      .filter((anchor) => /blueseo-resume\/$/.test(anchor.href) || /^https:\/\/github\.com\/SeoYoung-like\/?$/.test(anchor.href))
      .map((anchor) => {
        const rect = anchor.getBoundingClientRect();
        const center = [rect.x + rect.width / 2, rect.y + rect.height / 2];
        const hit = document.elementFromPoint(center[0], center[1]);
        return {
          href: anchor.href,
          text: anchor.innerText.trim(),
          visible: anchor.checkVisibility({ visibilityProperty: true }),
          width: rect.width,
          height: rect.height,
          centerHit: Boolean(hit && (hit === anchor || anchor.contains(hit))),
        };
      });
    const art = document.querySelector('#top .art');
    return {
      copy,
      links,
      overflow: root.scrollWidth - window.innerWidth,
      artDisplay: art ? getComputedStyle(art).display : null,
      errors: window.__v3Errors ?? { unhandled: [], errors: [] },
    };
  });
}

export function changedPositionSamples(instrumentation) {
  return (instrumentation?.positions?.samples ?? []).filter((sample) => sample.bus !== 'none' || sample.core !== 'none');
}

export function percentile95(values) {
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1);
  return sorted[index];
}

export function runningRafRecords(fault) {
  return (fault?.records ?? []).filter((record) => record.bg === 'running'
    && Number.isFinite(record.times?.[0])
    && (record.keyframes?.[0] === 242 || record.keyframes?.[0] === 122));
}

// 제품 적응 루프가 같은 rAF에서 두 판의 currentTime을 읽은 쌍을 주입 기록에서 뽑는다.
export function adaptiveReadRecords(fault) {
  const reads = fault?.reads ?? [];
  const records = [];
  for (let index = 0; index < reads.length; index += 1) {
    const first = reads[index];
    if (first.target !== '1' || !Number.isFinite(first.value) || !Number.isFinite(first.t)) continue;
    if (first.keyframes !== 242 && first.keyframes !== 122) continue;
    let second = null;
    for (let next = index + 1; next < Math.min(reads.length, index + 6); next += 1) {
      const candidate = reads[next];
      if (candidate.target !== '2') continue;
      if (Math.abs(candidate.t - first.t) > 2) break;
      if (candidate.keyframes !== first.keyframes) continue;
      second = candidate;
      break;
    }
    if (!second || !Number.isFinite(second.value)) continue;
    records.push({
      t: first.t,
      ts: first.ts,
      times: [first.value, second.value],
      keyframes: [first.keyframes, second.keyframes],
      rates: [first.rate, second.rate],
    });
  }
  return records;
}

// 제품 적응 규칙(plan 렌더링 예산, D-25 r4)을 제품 상태가 아니라 주입 기록에서 독립 재계산한다.
// 기록: running 중 제품이 읽은 시각 t, 그 프레임 시각 ts, 두 객체 currentTime/keyframes.
// 유효 갱신 간격 = 프레임 간격 × max(1, 한 단계 ÷ 그 사이 두 객체 중 느린 쪽의 진행량).
// 꽉 찬 창이 기준 안이면 10,000 ms 쉰다. 쉬는 동안의 기록은 쓰지 않고, 쉰 뒤 첫 기록부터 새 창을 모은다.
export function computeAdaptiveTimeline(records) {
  const rules = {
    242: { grade: 'Q60', step: 4000 / 240, threshold: 20, limit: 2000 },
    122: { grade: 'Q30', step: 4000 / 120, threshold: 40, limit: 5000 },
  };
  const result = { initialGrade: null, expectedDowngradeAt: null, expectedFallbackAt: null, excessEvents: [] };
  let keyframes = null;
  let previous = null;
  let windowValues = [];
  let excessStart = null;
  let restUntil = null;

  for (const record of records) {
    const rule = rules[record.keyframes?.[0]];
    if (!rule || !record.times?.every(Number.isFinite) || !Number.isFinite(record.ts)) continue;
    result.initialGrade ??= rule.grade;
    const progress = Math.min(...record.times);
    if (record.keyframes[0] !== keyframes) {
      keyframes = record.keyframes[0];
      previous = { ts: record.ts, progress };
      windowValues = [];
      excessStart = null;
      restUntil = null;
      continue;
    }
    if (restUntil !== null) {
      if (record.t < restUntil) continue;
      restUntil = null;
      previous = { ts: record.ts, progress };
      continue;
    }
    const advanced = progress - previous.progress;
    if (!(advanced > 0)) continue;
    windowValues.push((record.ts - previous.ts) * Math.max(1, rule.step / advanced));
    previous = { ts: record.ts, progress };
    if (windowValues.length > 120) windowValues.shift();
    if (windowValues.length < 120) continue;
    const p95 = percentile95(windowValues);
    const expected = rule.grade === 'Q60' ? 'expectedDowngradeAt' : 'expectedFallbackAt';
    if (p95 <= rule.threshold) {
      // 시한 전에 회복했으면 그 초과는 없던 것이 된다.
      if (excessStart !== null && record.t < result[expected]) result[expected] = null;
      excessStart = null;
      windowValues = [];
      restUntil = record.t + 10000;
    } else if (excessStart === null) {
      excessStart = record.t;
      result.excessEvents.push({ grade: rule.grade, excessStart, p95 });
      result[expected] ??= excessStart + rule.limit;
    }
  }
  return result;
}
