const root = document.documentElement;
const hero = document.querySelector('#top');
const button = document.querySelector('.motion-toggle');
const resumeLink = document.querySelector('#top .hero-links a[href^="https://seoyoung-like.github.io/blueseo-resume"]');
const plates = document.querySelectorAll('#top .art svg[data-cue="split"]');
const CYCLE = 4000;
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
let pair = null;
let watch = null;
let inView = false;
let anchorPending = false;
let userPaused = false;
let downgraded = false;
let blurredAt = -Infinity;
let deadline = START_LIMIT;
let deadlineTimer = null;
let hiddenAt = null;
let generation = 0;
const cleanups = new Set();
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
function moveFocusOut() {
const active = document.activeElement;
if (active === button || (active === document.body && performance.now() - blurredAt <= 300)) {
resumeLink?.focus({ preventScroll: true });
}
}
function unsupportedReason() {
const api = typeof Animation === 'function' ? Animation.prototype : {};
const methods = [Element.prototype.animate, api.pause, api.play, api.cancel];
if (!('currentTime' in api) || methods.some((method) => typeof method !== 'function')) return 'no-animation';
if (navigator.hardwareConcurrency <= 2 || navigator.deviceMemory <= 2) return 'low-end';
if (navigator.connection?.saveData) return 'save-data';
return hero && button && plates.length === 2 ? null : 'init-error';
}
function settingsReason() {
if (forcedColors.matches) return 'forced-colors';
return reducedMotion.matches ? 'reduced-motion' : null;
}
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
function createPair(nextGrade, phase, active) {
dropPair();
grade = nextGrade;
const own = { animations: [], started: active };
pair = own;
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
function holdPair() {
stopWatch();
for (const animation of pair.animations) {
if (animation.playState === 'running') animation.pause();
}
}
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
const position = Math.min(...times);
const moved = seen ? position - seen.position : 0;
const started = !animations.some((animation) => animation.pending);
const stalled = seen?.started && moved <= 0 && now - own.aliveAt >= STALL_LIMIT;
if (stalled || !times.every(Number.isFinite)) {
terminate('runtime-error');
return;
}
if (!seen?.started || moved > 0) {
own.seen = { now, frameTime, position, started };
own.aliveAt = seen?.started ? Math.min(now, seen.now + moved) : now;
if (moved > 0 && !own.restUntil) measure(now, frameTime - seen.frameTime, moved);
if (own !== watch) return;
}
if (now >= own.restUntil) own.restUntil = 0;
scheduleLook(own.restUntil && started ? Math.min(own.aliveAt + STALL_LIMIT, own.restUntil) - now : 0);
}
function measure(now, gap, moved) {
const { count, maxInterval, excessLimit } = GRADES[grade];
const { slow } = watch;
slow.push(gap * Math.max(1, CYCLE / count / moved) > maxInterval);
if (slow.length > WINDOW) slow.shift();
if (slow.length < WINDOW) return;
if (slow.filter(Boolean).length <= WINDOW * 0.05) {
watch.slow = [];
watch.slowSince = null;
watch.restUntil = now + REST;
return;
}
watch.slowSince = watch.slowSince ?? now;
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
function prepare() {
if (mode !== 'loading') return;
clearTimeout(deadlineTimer);
createAtStart(false);
startPair();
}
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
function onPageShow(event) {
if (!event.persisted || mode === 'fallback') return;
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
