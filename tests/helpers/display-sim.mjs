// 적응 판정(plan D-25) 검사용 가상 화면(제품 코드 아님).
// 실제 브라우저에서 실제 제품 모듈을 그대로 실행하고, 제품이 보는 시계만 정한 주사율의 결정적 프레임으로 바꾼다.
// (performance.now · setTimeout · requestAnimationFrame · Animation.currentTime/playState/pending)
// timerMs를 주면 Safari처럼 모든 시각을 그 단위로 내림한다.
// startDelayMs를 주면 화면을 그리는 일이 밀린 기기처럼 play() 뒤 그만큼 지나야 실제로 움직이기 시작한다.
// 검사 PC의 부하와 무관하게 "프레임이 제때 나오는 기기"와 "늦는 기기"를 나누고, 10분 재생을 몇 초 안에 재현한다.

export function installDisplaySim({ hz = 60, jitterMs = 0.05, timerMs = 0, startDelayMs = 0, seed = 20261224 } = {}) {
  if (window.__v3Sim) return;
  const nativeRaf = window.requestAnimationFrame.bind(window);
  const nativeClearTimeout = window.clearTimeout.bind(window);
  const nativeAnimate = Element.prototype.animate;
  const nativePause = Animation.prototype.pause;
  const nativeCancel = Animation.prototype.cancel;

  const config = { hz, jitterMs, busyMs: 0, dropRate: 0, playbackRate: 1 };
  let base = performance.now();
  let vsyncIndex = 0;
  let now = base;
  let frameTs = base;
  let randomState = seed >>> 0;
  const random = () => {
    randomState = (randomState + 0x6d2b79f5) >>> 0;
    let t = randomState;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  const animations = [];
  const created = [];
  const states = [];
  const frames = [];
  const looks = [];
  const timers = new Map();
  const rafQueue = new Map();
  let nextId = 1_000_000;
  let pauseAtNextLook = false;
  let pausedAt = null;

  const quantize = (value) => (timerMs > 0 ? Math.floor(value / timerMs) * timerMs : value);
  performance.now = () => quantize(now);
  window.setTimeout = (callback, delay = 0, ...args) => {
    const id = (nextId += 1);
    timers.set(id, { id, due: now + Math.max(0, Number(delay) || 0), callback, args });
    return id;
  };
  window.clearTimeout = (id) => {
    if (!timers.delete(id)) nativeClearTimeout(id);
  };
  window.requestAnimationFrame = (callback) => {
    const id = (nextId += 1);
    rafQueue.set(id, callback);
    return id;
  };
  window.cancelAnimationFrame = (id) => {
    rafQueue.delete(id);
  };

  // 실제 Animation 객체를 돌려주되 진행은 가상 프레임 시각만 따른다. 재생과 정지는 브라우저처럼 나중에 확정되고
  // 그때까지 pending이다. 재생은 다음 프레임(또는 startDelayMs 뒤)에, 정지는 다음 프레임의 콜백이 끝난 뒤에 확정된다.
  Element.prototype.animate = function simulatedAnimate(...args) {
    const animation = nativeAnimate.apply(this, args);
    nativePause.call(animation);
    const model = { playState: 'running', pausing: false, held: 0, startTs: null, playedAt: now, rate: config.playbackRate, keyframes: args[0]?.length ?? null };
    const current = () => {
      if (model.playState === 'idle') return null;
      if (model.startTs === null) return model.held;
      return model.held + (frameTs - model.startTs) * model.rate;
    };
    const hold = () => {
      model.held = current() ?? 0;
      model.startTs = null;
      model.pausing = false;
    };
    Object.defineProperties(animation, {
      currentTime: {
        configurable: true,
        get: current,
        set(value) {
          model.held = value;
          model.startTs = null;
          model.pausing = false;
        },
      },
      playState: { configurable: true, get: () => model.playState },
      pending: { configurable: true, get: () => model.pausing || (model.playState === 'running' && model.startTs === null) },
      playbackRate: {
        configurable: true,
        get: () => model.rate,
        set(value) {
          hold();
          model.startTs = model.playState === 'running' ? frameTs : null;
          model.rate = value;
        },
      },
      play: {
        configurable: true,
        value() {
          if (model.playState === 'running') return;
          hold();
          model.playState = 'running';
          model.playedAt = now;
        },
      },
      pause: {
        configurable: true,
        value() {
          model.playState = 'paused';
          model.pausing = model.startTs !== null;
        },
      },
      cancel: {
        configurable: true,
        value() {
          model.playState = 'idle';
          model.pausing = false;
          nativeCancel.call(animation);
        },
      },
    });
    animations.push({ animation, model, hold });
    created.push({ t: now, keyframes: model.keyframes });
    return animation;
  };

  const alive = () => animations.filter(({ model }) => model.playState !== 'idle');

  const runTimers = (until) => {
    for (;;) {
      let next = null;
      for (const timer of timers.values()) {
        if (timer.due <= until && (next === null || timer.due < next.due || (timer.due === next.due && timer.id < next.id))) next = timer;
      }
      if (next === null) return;
      timers.delete(next.id);
      now = Math.max(now, next.due);
      next.callback(...next.args);
    }
  };

  const noteState = () => {
    const bg = document.documentElement.getAttribute('data-bg');
    const reason = document.documentElement.getAttribute('data-bg-reason');
    const last = states.at(-1);
    if (!last || last.bg !== bg || last.reason !== reason) states.push({ t: now, bg, reason });
    return bg;
  };

  const frame = () => {
    const period = 1000 / config.hz;
    // 앞 프레임의 작업이 끝난 뒤 첫 수직 동기에서 다음 프레임이 나온다. 늦은 기기는 그 사이 프레임을 건너뛴다.
    vsyncIndex = Math.max(vsyncIndex + 1, Math.ceil((now - base) / period - 1e-6));
    while (config.dropRate > 0 && random() < config.dropRate) vsyncIndex += 1;
    const vsync = base + vsyncIndex * period;
    runTimers(vsync);
    frameTs = quantize(vsync + (random() * 2 - 1) * config.jitterMs);
    now = Math.max(now, frameTs + 0.2);
    const live = alive();
    for (const { model } of live) {
      if (model.playState === 'running' && model.startTs === null && now - model.playedAt >= startDelayMs) model.startTs = frameTs;
    }
    if (noteState() === 'running' && live.length === 2 && frames.length < 60000) {
      frames.push({
        t: now,
        ts: frameTs,
        times: live.map(({ animation }) => animation.currentTime),
        keyframes: live.map(({ model }) => model.keyframes),
      });
    }
    const callbacks = [...rafQueue.values()];
    rafQueue.clear();
    // 페이지에 rAF를 쓰는 것은 제품뿐이다. running 동안 제품이 프레임을 요청해 받은 시각을 남긴다.
    if (callbacks.length > 0 && noteState() === 'running') {
      looks.push(now);
      if (pauseAtNextLook) {
        pauseAtNextLook = false;
        pausedAt = now;
        for (const { animation } of live) animation.pause();
      }
    }
    for (const callback of callbacks) callback(frameTs);
    for (const { model, hold } of live) {
      if (model.pausing) hold();
    }
    // 상태는 제품이 바꾼 때로 남긴다. 그 프레임의 나머지 작업(busyMs)은 그 뒤에 걸린다.
    const bg = noteState();
    now += config.busyMs;
    return bg;
  };

  const snapshot = ({ withFrames = false } = {}) => ({
    now,
    bg: document.documentElement.getAttribute('data-bg'),
    reason: document.documentElement.getAttribute('data-bg-reason'),
    states: states.map((item) => ({ ...item })),
    created: created.map((item) => ({ ...item })),
    alive: alive().map(({ model }) => ({ playState: model.playState, keyframes: model.keyframes })),
    looks: [...looks],
    pausedAt,
    frames: withFrames ? frames : undefined,
  });

  window.__v3Sim = {
    // load·IntersectionObserver는 실제 렌더링을 기다려야 하므로 running까지는 실제 프레임마다 가상 프레임 하나를 낸다.
    start() {
      return new Promise((resolve) => {
        const loop = () => {
          const bg = frame();
          if (bg === 'running' || bg === 'fallback') resolve(snapshot());
          else nativeRaf(loop);
        };
        nativeRaf(loop);
      });
    },
    configure(next) {
      if (Number.isFinite(next.hz) && next.hz !== config.hz) {
        base += vsyncIndex * (1000 / config.hz);
        vsyncIndex = 0;
      }
      Object.assign(config, next);
      if (Number.isFinite(next.playbackRate)) {
        for (const { animation } of alive()) animation.playbackRate = next.playbackRate;
      }
      return now;
    },
    // 제품 밖에서 두 판을 멈춘다.
    pause() {
      for (const { animation } of alive()) animation.pause();
      return now;
    },
    // 제품이 다음에 위치를 보는 바로 그 프레임에서 멈춘다. 제품은 아직 확정되지 않은(pending) 정지를 본다.
    pauseAtLook() {
      pauseAtNextLook = true;
      return now;
    },
    // 메인 스레드가 한 번 오래 막힌다. 그사이 프레임과 타이머는 나오지 않지만 재생 시간은 흐른다.
    block(ms) {
      now += ms;
      return now;
    },
    // 가상 프레임 하나를 태스크 하나로 돌려 제품의 마이크로태스크가 프레임 사이에 실행되게 한다.
    run(durationMs, options) {
      const until = now + durationMs;
      return new Promise((resolve) => {
        const channel = new MessageChannel();
        channel.port1.onmessage = () => {
          const bg = frame();
          if (bg === 'fallback' || now >= until) {
            channel.port1.close();
            resolve(snapshot(options));
          } else {
            channel.port2.postMessage(null);
          }
        };
        channel.port2.postMessage(null);
      });
    },
  };
}
