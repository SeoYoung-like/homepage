// V3 Hero 칩 모션. 정지 자세로 시작해 load 뒤 두 이동판을 Web Animations로 재생한다.
// 지원 판정, 실패 처리, 설정 전환, 저성능 하강도 여기서 맡는다. 외부 요청·저장소·시험용 훅은 두지 않는다.
// 밖에서 보는 상태는 <html data-bg data-bg-reason>뿐이다.
// 주석은 줄을 따로 쓴다. 빌드(scripts/fingerprint-v3.mjs)가 주석 줄과 들여쓰기를 빼고 게시한다.

const root = document.documentElement;
const hero = document.querySelector('#top');
const button = document.querySelector('.motion-toggle');
const resumeLink = document.querySelector('#top .hero-links a[href^="https://seoyoung-like.github.io/blueseo-resume"]');
// 움직이는 두 판. 앞이 BUS, 뒤가 CORE다.
const plates = document.querySelectorAll('#top .art svg[data-cue="split"]');

const CYCLE = 4000;
// count: 한 바퀴의 단계 수. start: 정지 자세에 가장 가까운 시작 위치(ms).
// 유효 갱신 간격 p95가 maxInterval(ms)을 넘은 채 excessLimit(ms) 이어지면 저성능으로 본다.
const GRADES = {
  Q60: { count: 240, start: 950, maxInterval: 20, excessLimit: 2000 },
  Q30: { count: 120, start: (CYCLE * 28) / 120, maxInterval: 40, excessLimit: 5000 },
};
const START_LIMIT = 4000;
const STALL_LIMIT = 1000;
const WINDOW = 120;
const REST = 10000;

const forcedColors = matchMedia('(forced-colors: active)');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const lowGrade = matchMedia('(max-width: 767px), (pointer: coarse)');

let mode = 'static';
let grade = null;
// 살아 있는 애니메이션 한 쌍 { animations, started }. 정지 자세만 보이는 상태에는 없다.
let pair = null;
// 재생 감시. running에만 있다.
let watch = null;
let inView = false;
let anchorPending = false;
let userPaused = false;
// 성능 때문에 한 번 내렸으면 페이지가 끝날 때까지 Q30을 넘지 않는다.
let downgraded = false;
let blurredAt = -Infinity;
// 시작 시한. 모듈이 실행된 뒤 문서가 숨어 있던 만큼만 늦춘다.
let deadline = START_LIMIT;
let deadlineTimer = null;
let hiddenAt = null;
// 장면을 거둘 때마다 올린다. 그 전에 예약한 프레임 콜백은 늦게 와도 아무 일도 하지 않는다.
let generation = 0;
const cleanups = new Set();

// 브라우저가 부르는 함수는 모두 여기를 거친다. 예외가 나면 정지 자세로 끝낸다.
const guard = (callback) => (...args) => {
  try {
    callback(...args);
  } catch {
    terminate(mode === 'static' || mode === 'loading' ? 'init-error' : 'runtime-error');
  }
};

function onFrame(callback) {
  const own = generation;
  requestAnimationFrame(guard((frameTime) => {
    if (own === generation) callback(frameTime);
  }));
}

function listen(target, type, handler) {
  // 구형 Safari의 MediaQueryList에는 addEventListener가 없다. 그때는 이후 설정 변화를 따라가지 않는다.
  if (!target.addEventListener) return null;
  const guarded = guard(handler);
  const remove = () => {
    target.removeEventListener(type, guarded);
    cleanups.delete(remove);
  };
  target.addEventListener(type, guarded);
  cleanups.add(remove);
  return remove;
}

// 조작은 움직임을 다룰 수 있는 상태에서만 보이고 paused일 때만 눌린 모습이다.
function setMode(next, reason) {
  mode = next;
  root.dataset.bg = next;
  if (reason) root.dataset.bgReason = reason;
  else delete root.dataset.bgReason;
  const paused = next === 'paused';
  const shown = paused || next === 'running' || next === 'suspended';
  if (!shown) moveFocusOut();
  button.hidden = !shown;
  button.setAttribute('aria-pressed', paused);
  button.title = paused ? '움직임 재생' : '움직임 정지';
}

// 포커스가 조작에 있는 채로 숨기면 Resume 링크로 옮긴다. 강제 색상은 CSS가 먼저 조작을 숨겨
// 포커스가 body로 빠져 있으므로, 300 ms 안에 조작을 떠난 포커스도 같게 본다.
function moveFocusOut() {
  const active = document.activeElement;
  if (active === button || (active === document.body && performance.now() - blurredAt <= 300)) {
    resumeLink?.focus({ preventScroll: true });
  }
}

// 페이지가 끝날 때까지 움직이지 않을 이유
function unsupportedReason() {
  const api = typeof Animation === 'function' ? Animation.prototype : {};
  const methods = [Element.prototype.animate, api.pause, api.play, api.cancel];
  if (!('currentTime' in api) || methods.some((method) => typeof method !== 'function')) return 'no-animation';
  if (navigator.hardwareConcurrency <= 2 || navigator.deviceMemory <= 2) return 'low-end';
  if (navigator.connection?.saveData) return 'save-data';
  return hero && button && plates.length === 2 ? null : 'init-error';
}

// 설정이 풀리면 다시 움직일 수 있는 이유. 둘 다 켜져 있으면 강제 색상이 먼저다.
function settingsReason() {
  if (forcedColors.matches) return 'forced-colors';
  return reducedMotion.matches ? 'reduced-motion' : null;
}

// 설정이 켜져 있으면 still로 보내고 true를 돌려준다. 재생하거나 시한으로 끝내기 직전에 확인한다.
function stillBySettings() {
  const reason = settingsReason();
  if (reason) enterStill(reason);
  return reason !== null;
}

function heroInView() {
  const { top, bottom } = hero.getBoundingClientRect();
  return bottom > 2 && top < window.innerHeight - 2;
}

const heroShown = () => document.visibilityState === 'visible' && inView && !anchorPending;

const currentGrade = () => (downgraded || lowGrade.matches ? 'Q30' : 'Q60');

// 각 단계는 가장 가까운 표본 시점의 위치를 유지한다. CORE(layer 2)는 BUS의 두 배로 움직인다.
function keyframesFor(layer) {
  const { count } = GRADES[grade];
  const frames = [];
  for (let index = 0; index <= count; index += 1) {
    const y = (42 - 58 * Math.cos((2 * Math.PI * index) / count - 2.25)) * layer;
    frames.push({
      offset: Math.max(0, (index - 0.5) / count),
      easing: 'steps(1, end)',
      transform: `translate3d(0, ${(y / 7.2).toFixed(6)}%, 0)`,
    });
  }
  frames.push({ ...frames[0], offset: 1 });
  return frames;
}

// 두 판의 애니메이션을 phase(ms)에 멈춘 채 만든다. active가 아니면 효과가 아직 나타나지 않아 정지 자세가 보인다.
function createPair(nextGrade, phase, active) {
  dropPair();
  grade = nextGrade;
  const own = { animations: [], started: active };
  pair = own;
  // 제품이 거두지 않았는데 취소되었다(cancel 이벤트·finished 거부). 거둔 뒤에는 pair가 달라 무시된다.
  const lost = () => {
    if (pair === own) terminate('runtime-error');
  };
  plates.forEach((plate, index) => {
    const animation = plate.animate(keyframesFor(index + 1), {
      duration: CYCLE,
      iterations: Infinity,
      fill: active ? 'both' : 'none',
      delay: active ? 0 : 1e9,
    });
    own.animations.push(animation);
    animation.oncancel = lost;
    animation.finished?.catch(lost);
    animation.pause();
    animation.currentTime = phase;
  });
}

function createAtStart(active) {
  const next = currentGrade();
  createPair(next, GRADES[next].start, active);
}

// 같은 위치에서 등급만 바꾼다.
function replacePair(nextGrade) {
  createPair(nextGrade, pair.animations[0].currentTime % CYCLE, true);
  if (mode === 'running' || mode === 'loading') playPair();
  if (mode === 'running') startWatch();
}

function dropPair() {
  const animations = pair ? pair.animations : [];
  pair = null;
  for (const animation of animations) animation.cancel();
}

function playPair() {
  for (const animation of pair.animations) {
    if (animation.playState !== 'running') animation.play();
  }
}

// 그 자리에 멈춘다.
function holdPair() {
  stopWatch();
  for (const animation of pair.animations) {
    if (animation.playState === 'running') animation.pause();
  }
}

// 재생 감시(plan D-25). 위치가 1,000 ms 동안 그대로면 오류이고, 유효 갱신 간격이 계속 길면 저성능이다.
// 매 프레임 재면 그것만으로 메인 스레드를 약 3% 쓴다. 그래서 창 하나가 정상이면 10초 쉬고, 그동안은 1초마다 위치만 본다.
function startWatch() {
  stopWatch();
  watch = { timer: null, seen: null, aliveAt: 0, slow: [], slowSince: null, restUntil: 0 };
  scheduleLook(0);
}

function stopWatch() {
  clearTimeout(watch?.timer);
  watch = null;
}

function scheduleLook(wait) {
  const own = watch;
  const request = () => onFrame((frameTime) => {
    if (own === watch) look(frameTime);
  });
  if (wait > 0) own.timer = setTimeout(request, wait);
  else request();
}

function look(frameTime) {
  const own = watch;
  const { seen } = own;
  const { animations } = pair;
  const now = performance.now();
  const times = animations.map((animation) => animation.currentTime);
  // 느린 쪽 판의 위치로 본다.
  const position = Math.min(...times);
  const moved = seen ? position - seen.position : 0;
  // 화면을 그리는 일이 밀리면 브라우저가 재생을 1초 넘게 늦게 시작하기도 한다(pending). 시작한 것을 본 뒤부터 정체를 센다.
  const started = !animations.some((animation) => animation.pending);
  const stalled = seen?.started && moved <= 0 && now - own.aliveAt >= STALL_LIMIT;
  if (stalled || !times.every(Number.isFinite)) {
    terminate('runtime-error');
    return;
  }
  if (!seen?.started || moved > 0) {
    own.seen = { now, frameTime, position, started };
    // 지난번에 본 뒤 나아간 만큼만 움직이고 멈췄을 수 있다. 정체는 그때부터 센다.
    own.aliveAt = seen?.started ? Math.min(now, seen.now + moved) : now;
    if (moved > 0 && !own.restUntil) measure(now, frameTime - seen.frameTime, moved);
    if (own !== watch) return;
  }
  // 쉬는 시간이 끝나면 이 프레임을 기준으로 새 창을 잰다.
  if (now >= own.restUntil) own.restUntil = 0;
  scheduleLook(own.restUntil && started ? Math.min(own.aliveAt + STALL_LIMIT, own.restUntil) - now : 0);
}

// 유효 갱신 간격 = 프레임 간격 × max(1, 한 단계 ÷ 그 사이 진행량). 프레임이 늦거나 진행이 느리면 커지고,
// 둘 다 제때면 화면 주사율이나 표본 경계와의 위상에 상관없이 한 단계 이하다.
function measure(now, gap, moved) {
  const { count, maxInterval, excessLimit } = GRADES[grade];
  const { slow } = watch;
  slow.push(gap * Math.max(1, CYCLE / count / moved) > maxInterval);
  if (slow.length > WINDOW) slow.shift();
  if (slow.length < WINDOW) return;
  // 느린 간격이 5% 이하면 p95가 기준 안이다.
  if (slow.filter(Boolean).length <= WINDOW * 0.05) {
    watch.slow = [];
    watch.slowSince = null;
    watch.restUntil = now + REST;
    return;
  }
  watch.slowSince = watch.slowSince ?? now;
  // 시한에 가장 가까운 프레임에서 정한다(앞당기는 폭은 50 ms까지). Q60은 한 단계 내리고, 최저 등급 Q30은 모션을 끝낸다.
  if (now + Math.min(gap / 2, 50) < watch.slowSince + excessLimit) return;
  if (grade === 'Q60') {
    downgraded = true;
    replacePair('Q30');
  } else {
    terminate('perf');
  }
}

function enterRunning() {
  playPair();
  setMode('running');
  startWatch();
}

function suspend() {
  setMode('suspended', document.visibilityState === 'visible' ? 'offscreen' : 'hidden');
}

function resume() {
  if (!heroShown()) suspend();
  else if (!stillBySettings()) enterRunning();
}

// 준비를 마쳤고 Hero가 보이면 재생한다. 첫 프레임이 나온 뒤에 running으로 알린다.
function startPair() {
  if (!pair || pair.started || !heroShown() || stillBySettings()) return;
  pair.started = true;
  for (const animation of pair.animations) {
    animation.effect.updateTiming({ delay: 0, fill: 'both' });
    animation.currentTime = GRADES[grade].start;
  }
  playPair();
  onFrame(() => {
    enterRunning();
    // 그사이 탭이 숨었거나 Hero가 화면을 벗어났을 수 있다. 관찰자는 바뀔 때만 알리므로 한 번 더 본다.
    handlePresence();
  });
}

function handlePresence() {
  if (mode === 'loading') {
    startPair();
  } else if (mode === 'running' && !heroShown()) {
    holdPair();
    suspend();
  } else if (mode === 'suspended' && heroShown()) {
    resume();
  }
}

// 준비 완료: 시작 위치에 멈춰 둔 한 쌍. 시작 시한은 여기까지다.
function prepare() {
  // load를 기다리는 사이 설정이 바뀌었거나 사용자가 이미 재생했으면 그 상태를 따른다.
  if (mode !== 'loading') return;
  clearTimeout(deadlineTimer);
  createAtStart(false);
  startPair();
}

// 문서가 숨어 있는 동안은 시한을 멈추고, 다시 보이면 숨어 있던 만큼 늦춘다.
function followDeadline() {
  clearTimeout(deadlineTimer);
  const now = performance.now();
  if (document.visibilityState === 'hidden') {
    hiddenAt = hiddenAt ?? now;
    return;
  }
  if (hiddenAt !== null) deadline += now - hiddenAt;
  hiddenAt = null;
  deadlineTimer = setTimeout(guard(() => {
    if (!stillBySettings()) terminate('timeout');
  }), Math.ceil(deadline - now));
}

// 앵커로 들어왔으면 브라우저가 그 위치로 옮긴 뒤에 Hero가 보이는지 판단한다(최대 1,500 ms).
// 해시는 CSS 선택자가 아니다. 추적 값·경로·한글 해시도 예외 없이 "대상 없음"으로 본다.
function waitForAnchor() {
  const target = document.getElementById(location.hash.slice(1));
  if (!target || hero.contains(target) || target.contains(hero)) return;
  const giveUpAt = performance.now() + 1500;
  anchorPending = true;
  const check = () => {
    const arrived = window.scrollY > 0 && Math.abs(target.getBoundingClientRect().top) < 1;
    if (!arrived && performance.now() < giveUpAt) {
      onFrame(check);
      return;
    }
    anchorPending = false;
    inView = heroInView();
    handlePresence();
  };
  check();
}

// 예약한 일과 애니메이션을 모두 거둔다. 다음 상태는 부르는 쪽이 정한다.
function release() {
  generation += 1;
  clearTimeout(deadlineTimer);
  anchorPending = false;
  stopWatch();
  dropPair();
}

function detach() {
  for (const remove of cleanups) remove();
  cleanups.clear();
}

function enterStill(reason) {
  release();
  setMode('still', reason);
}

function terminate(reason) {
  if (mode === 'fallback') return;
  release();
  detach();
  setMode('fallback', reason);
}

function onButtonClick() {
  if (mode === 'running' || mode === 'suspended') {
    userPaused = true;
    holdPair();
    setMode('paused');
  } else if (mode === 'paused') {
    userPaused = false;
    // 설정 해제나 뒤로 가기 복원으로 온 paused에는 애니메이션이 없다. 처음 시작할 때처럼 시작 위치에서 만든다.
    if (!pair) {
      try {
        createAtStart(true);
      } catch {
        terminate('init-error');
        return;
      }
    }
    resume();
  }
}

function onSettingsChange() {
  const reason = settingsReason();
  if (reason) {
    if (root.dataset.bgReason !== reason) enterStill(reason);
  } else if (mode === 'still') {
    // 설정이 풀려도 저절로 움직이지 않는다. 사용자가 재생을 누르면 그때 새로 만든다.
    userPaused = true;
    setMode('paused');
  }
}

function onGradeChange() {
  const next = currentGrade();
  if (!pair || next === grade) return;
  if (pair.started) {
    replacePair(next);
  } else {
    createAtStart(false);
    startPair();
  }
}

function onVisibilityChange() {
  if (mode === 'loading' && !pair) followDeadline();
  handlePresence();
}

function attach() {
  listen(forcedColors, 'change', onSettingsChange);
  listen(reducedMotion, 'change', onSettingsChange);
  listen(lowGrade, 'change', onGradeChange);
  listen(button, 'click', onButtonClick);
  listen(button, 'blur', () => {
    blurredAt = performance.now();
  });
  listen(document, 'visibilitychange', onVisibilityChange);
  listen(window, 'pagehide', onPageHide);
  const observer = new IntersectionObserver(guard((entries) => {
    inView = entries[entries.length - 1].isIntersecting && heroInView();
    handlePresence();
  }), { threshold: 0.01 });
  observer.observe(hero);
  cleanups.add(() => observer.disconnect());
}

function onPageHide() {
  release();
  detach();
  mode = 'away';
}

// 뒤로 가기로 되살아난 문서는 판정부터 다시 한다. 시작 시한은 적용하지 않는다.
function onPageShow(event) {
  if (!event.persisted || mode === 'fallback') return;
  // 떠날 때 이미 거뒀다. 그때 예외가 났어도 리스너와 애니메이션이 겹치지 않게 다시 비운다.
  release();
  detach();
  inView = heroInView();
  attach();
  if (stillBySettings()) return;
  if (userPaused) {
    setMode('paused');
    return;
  }
  setMode('loading');
  prepare();
}

function initialize() {
  const unsupported = unsupportedReason();
  if (unsupported) {
    setMode('fallback', unsupported);
    return;
  }
  attach();
  if (stillBySettings()) return;
  if (performance.now() >= START_LIMIT) {
    terminate('timeout');
    return;
  }
  setMode('loading');
  waitForAnchor();
  followDeadline();
  if (document.readyState === 'complete') {
    onFrame(prepare);
    return;
  }
  const stopWaiting = listen(window, 'load', () => {
    stopWaiting();
    onFrame(prepare);
  });
}

window.addEventListener('pageshow', guard(onPageShow));
root.dataset.bg = 'static';
queueMicrotask(guard(initialize));
