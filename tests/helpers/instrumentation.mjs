// 검사 전용 initScript 계측 골격(제품 코드 아님).
// 위치 갱신(rAF·계산 transform 변화), Element.prototype.animate·Animation 호출,
// EventTarget/MediaQueryList 리스너, IntersectionObserver, canvas/WebGL getContext 호출을 센다.
// 제품 코드는 어떤 시험용 전역 후크도 두지 않는다(plan D-20). 이 계측은 검사가 선택적으로 주입한다.

export function installInstrumentation(config = {}) {
  const key = '__v3Instrumentation';
  if (window[key]) return;

  const maxSamples = Number.isFinite(config.maxSamples) ? config.maxSamples : 20000;
  const plates = Array.isArray(config.plates) ? config.plates : [];

  const nativeAddEventListener = EventTarget.prototype.addEventListener;
  const nativeRemoveEventListener = EventTarget.prototype.removeEventListener;
  const nativeRaf = window.requestAnimationFrame;
  const nativeMatchMedia = window.matchMedia;
  const nativeAnimate = Element.prototype.animate;
  const nativeAnimationPause = typeof Animation !== 'undefined' ? Animation.prototype.pause : null;
  const nativeAnimationPlay = typeof Animation !== 'undefined' ? Animation.prototype.play : null;
  const nativeAnimationCancel = typeof Animation !== 'undefined' ? Animation.prototype.cancel : null;

  const fresh = () => ({
    createdAt: performance.now(),
    raf: { calls: 0, timestamps: [] },
    positions: { samples: [], last: null, frames: 0 },
    animations: {
      created: 0,
      active: new Set(),
      events: [],
      calls: { pause: 0, play: 0, cancel: 0 },
      keyframes: [],
      options: [],
    },
    listeners: { added: [], removed: [], active: [] },
    mediaQueries: { created: 0, media: [] },
    observers: { created: 0, observeCalls: 0, unobserveCalls: 0, disconnectCalls: 0, active: new Set(), targets: new Set() },
    canvas: { getContextCalls: 0 },
    webgl: { webglCalls: 0, contexts: [] },
    errors: [],
  });

  let state = fresh();

  const describeTarget = (target) => {
    try {
      if (target === window) return 'window';
      if (target === document) return 'document';
      if (target && target.nodeType === 1) {
        const id = target.id ? `#${target.id}` : '';
        const cls = typeof target.className === 'string' && target.className.trim()
          ? `.${target.className.trim().split(/\s+/).join('.')}`
          : '';
        return `${target.tagName.toLowerCase()}${id}${cls}`;
      }
      if (typeof MediaQueryList !== 'undefined' && target instanceof MediaQueryList) return `MediaQueryList(${target.media})`;
      return target && target.constructor ? target.constructor.name : typeof target;
    } catch {
      return 'unknown';
    }
  };

  const captureOf = (options) => (typeof options === 'boolean' ? options : Boolean(options && options.capture));

  EventTarget.prototype.addEventListener = function addEventListener(type, listener, options) {
    try {
      if (listener) {
        if (state.listeners.added.length < maxSamples) {
          state.listeners.added.push({ t: performance.now(), target: describeTarget(this), type: String(type) });
        }
        if (state.listeners.active.length < maxSamples) {
          state.listeners.active.push({ target: this, type: String(type), listener, capture: captureOf(options), t: performance.now() });
        }
      }
    } catch (error) {
      state.errors.push(String(error));
    }
    return nativeAddEventListener.call(this, type, listener, options);
  };

  EventTarget.prototype.removeEventListener = function removeEventListener(type, listener, options) {
    try {
      if (listener) {
        if (state.listeners.removed.length < maxSamples) {
          state.listeners.removed.push({ t: performance.now(), target: describeTarget(this), type: String(type) });
        }
        const capture = captureOf(options);
        const index = state.listeners.active.findIndex(
          (item) => item.target === this && item.type === String(type) && item.listener === listener && item.capture === capture,
        );
        if (index >= 0) state.listeners.active.splice(index, 1);
      }
    } catch (error) {
      state.errors.push(String(error));
    }
    return nativeRemoveEventListener.call(this, type, listener, options);
  };

  window.matchMedia = function matchMedia(query) {
    const list = nativeMatchMedia.call(window, query);
    state.mediaQueries.created += 1;
    if (state.mediaQueries.media.length < 200) state.mediaQueries.media.push(String(query));
    return list;
  };

  const samplePositions = (now) => {
    try {
      const values = {};
      for (const plate of plates) {
        const element = document.querySelector(plate.selector);
        if (!element) return;
        values[plate.name] = getComputedStyle(element).transform;
      }
      const last = state.positions.last;
      const changed = !last || Object.keys(values).some((name) => values[name] !== last[name]);
      if (!changed) return;
      state.positions.last = values;
      if (state.positions.samples.length < maxSamples) state.positions.samples.push({ t: now, ...values });
    } catch (error) {
      state.errors.push(String(error));
    }
  };

  if (typeof nativeRaf === 'function') {
    window.requestAnimationFrame = function requestAnimationFrame(callback) {
      return nativeRaf.call(window, (timestamp) => {
        state.raf.calls += 1;
        const now = performance.now();
        if (state.raf.timestamps.length < maxSamples) state.raf.timestamps.push(now);
        try {
          return callback(timestamp);
        } finally {
          if (plates.length) samplePositions(now);
        }
      });
    };
    // 화면이 갱신될 때마다 스스로도 본다. 제품의 rAF에만 얹혀 보면 제품이 프레임을 요청하지 않는 동안(정지·화면 밖·감시 쉬는 구간)
    // 무엇이 움직여도 "갱신 0"으로 보인다. 원래 rAF를 직접 쓰므로 제품의 호출 수에는 들어가지 않는다.
    if (plates.length) {
      const follow = () => {
        state.positions.frames += 1;
        samplePositions(performance.now());
        nativeRaf.call(window, follow);
      };
      nativeRaf.call(window, follow);
    }
  }

  if (typeof nativeAnimate === 'function') {
    Element.prototype.animate = function animate(...args) {
      state.animations.created += 1;
      if (state.animations.keyframes.length < 200) state.animations.keyframes.push(args[0]);
      if (state.animations.options.length < 200) state.animations.options.push(args[1]);
      const animation = nativeAnimate.apply(this, args);
      try {
        state.animations.active.add(animation);
        nativeAddEventListener.call(animation, 'cancel', () => {
          state.animations.active.delete(animation);
          if (state.animations.events.length < 1000) state.animations.events.push({ type: 'cancel', t: performance.now() });
        });
        nativeAddEventListener.call(animation, 'finish', () => {
          state.animations.active.delete(animation);
          if (state.animations.events.length < 1000) state.animations.events.push({ type: 'finish', t: performance.now() });
        });
        if (animation.finished && typeof animation.finished.catch === 'function') {
          animation.finished.catch(() => {});
        }
      } catch (error) {
        state.errors.push(String(error));
      }
      return animation;
    };
  }

  const wrapAnimationMethod = (name, nativeMethod) => {
    if (typeof nativeMethod !== 'function' || typeof Animation === 'undefined') return;
    Animation.prototype[name] = function wrappedAnimationMethod(...args) {
      state.animations.calls[name] = (state.animations.calls[name] ?? 0) + 1;
      return nativeMethod.apply(this, args);
    };
  };
  wrapAnimationMethod('pause', nativeAnimationPause);
  wrapAnimationMethod('play', nativeAnimationPlay);
  wrapAnimationMethod('cancel', nativeAnimationCancel);

  if (typeof IntersectionObserver === 'function') {
    const NativeIntersectionObserver = IntersectionObserver;
    const nativeObserve = NativeIntersectionObserver.prototype.observe;
    const nativeUnobserve = NativeIntersectionObserver.prototype.unobserve;
    const nativeDisconnect = NativeIntersectionObserver.prototype.disconnect;
    NativeIntersectionObserver.prototype.observe = function observe(target) {
      state.observers.observeCalls += 1;
      state.observers.active.add(this);
      state.observers.targets.add(target);
      return nativeObserve.call(this, target);
    };
    NativeIntersectionObserver.prototype.unobserve = function unobserve(target) {
      state.observers.unobserveCalls += 1;
      state.observers.targets.delete(target);
      return nativeUnobserve.call(this, target);
    };
    NativeIntersectionObserver.prototype.disconnect = function disconnect() {
      state.observers.disconnectCalls += 1;
      state.observers.active.delete(this);
      return nativeDisconnect.call(this);
    };
    window.IntersectionObserver = class InstrumentedIntersectionObserver extends NativeIntersectionObserver {
      constructor(callback, options) {
        super(callback, options);
        state.observers.created += 1;
      }
    };
  }

  const wrapGetContext = (proto) => {
    if (!proto || typeof proto.getContext !== 'function') return;
    const nativeGetContext = proto.getContext;
    proto.getContext = function getContext(type, ...rest) {
      state.canvas.getContextCalls += 1;
      if (type === 'webgl' || type === 'webgl2' || type === 'experimental-webgl') {
        state.webgl.webglCalls += 1;
        if (state.webgl.contexts.length < 200) state.webgl.contexts.push(String(type));
      }
      return nativeGetContext.call(this, type, ...rest);
    };
  };
  wrapGetContext(HTMLCanvasElement.prototype);
  if (typeof OffscreenCanvas !== 'undefined') wrapGetContext(OffscreenCanvas.prototype);

  const intervalsFrom = (timestamps) => {
    const intervals = [];
    for (let i = 1; i < timestamps.length; i += 1) intervals.push(timestamps[i] - timestamps[i - 1]);
    return intervals;
  };

  const snapshot = () => ({
    createdAt: state.createdAt,
    raf: {
      calls: state.raf.calls,
      timestamps: [...state.raf.timestamps],
      intervals: intervalsFrom(state.raf.timestamps),
    },
    positions: {
      samples: state.positions.samples.map((sample) => ({ ...sample })),
      frames: state.positions.frames,
    },
    animations: {
      created: state.animations.created,
      active: state.animations.active.size,
      events: state.animations.events.map((event) => ({ ...event })),
      calls: { ...state.animations.calls },
      keyframes: state.animations.keyframes,
      options: state.animations.options,
    },
    listeners: {
      added: state.listeners.added.length,
      removed: state.listeners.removed.length,
      active: state.listeners.active.map((item) => ({
        target: describeTarget(item.target),
        type: item.type,
        capture: item.capture,
        t: item.t,
      })),
    },
    mediaQueries: {
      created: state.mediaQueries.created,
      media: [...state.mediaQueries.media],
    },
    observers: {
      created: state.observers.created,
      observeCalls: state.observers.observeCalls,
      unobserveCalls: state.observers.unobserveCalls,
      disconnectCalls: state.observers.disconnectCalls,
      active: state.observers.active.size,
      targets: state.observers.targets.size,
    },
    canvas: {
      getContextCalls: state.canvas.getContextCalls,
      elements: document.querySelectorAll('canvas').length,
    },
    webgl: {
      webglCalls: state.webgl.webglCalls,
      contexts: [...state.webgl.contexts],
    },
    errors: [...state.errors],
  });

  const reset = () => {
    state = fresh();
  };

  window[key] = { config: { maxSamples, plates }, snapshot, reset };
}

export function addInstrumentation(target, options = {}) {
  return target.addInitScript(installInstrumentation, options);
}

export async function readInstrumentation(target) {
  return target.evaluate(() => window.__v3Instrumentation?.snapshot() ?? null);
}

export async function resetInstrumentation(target) {
  return target.evaluate(() => window.__v3Instrumentation?.reset() ?? null);
}
