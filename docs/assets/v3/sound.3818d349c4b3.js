(() => {
const button = document.querySelector('.sound-toggle');
const Engine = window.AudioContext || window.webkitAudioContext;
if (!button || !Engine) return;
const label = button.querySelector('.label');
const BEAT = 60 / 74;
const SWING = 0.58;
const LEVEL = 0.9;
const FLOOR = 0.0001;
const CHORDS = [[53, 57, 60, 64, 67], [52, 55, 59, 62], [50, 53, 57, 60, 64], [48, 52, 55, 59, 62]];
const ROOTS = [41, 40, 38, 36];
const MELODY = [
[[1.5, 76], [2, 79], [3, 81]],
[[0.5, 79], [2, 76]],
[[1, 74], [1.5, 76], [2.5, 72]],
[[2, 69], [3, 71]],
];
const pitch = (note) => 440 * 2 ** ((note - 69) / 12);
function random(seed) {
let state = seed >>> 0;
return () => {
state = (state + 0x6d2b79f5) >>> 0;
let t = state;
t = Math.imul(t ^ (t >>> 15), t | 1);
t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
}
function noise(ctx, seconds, decay) {
const length = Math.floor(ctx.sampleRate * seconds);
const buffer = ctx.createBuffer(2, length, ctx.sampleRate);
const next = random(11);
for (let channel = 0; channel < 2; channel += 1) {
const data = buffer.getChannelData(channel);
for (let i = 0; i < length; i += 1) data[i] = (next() * 2 - 1) * (decay ? (1 - i / length) ** decay : 1);
}
return buffer;
}
function filter(ctx, type, freq, q) {
const node = ctx.createBiquadFilter();
node.type = type;
node.frequency.value = freq;
if (q) node.Q.value = q;
return node;
}
function gainOf(ctx, value) {
const node = ctx.createGain();
node.gain.value = value;
return node;
}
function createRig(ctx) {
const master = gainOf(ctx, 0);
const comp = ctx.createDynamicsCompressor();
comp.threshold.value = -18;
comp.knee.value = 12;
comp.ratio.value = 3;
comp.attack.value = 0.008;
comp.release.value = 0.25;
const bus = gainOf(ctx, LEVEL);
bus.connect(comp).connect(master).connect(ctx.destination);
const reverb = ctx.createConvolver();
reverb.buffer = noise(ctx, 1.8, 3);
reverb.connect(gainOf(ctx, 0.5)).connect(bus);
const echo = ctx.createDelay(2);
echo.delayTime.value = BEAT * 0.75;
const damp = filter(ctx, 'lowpass', 2600);
echo.connect(damp);
damp.connect(gainOf(ctx, 0.34)).connect(echo);
damp.connect(bus);
return { ctx, master, bus, reverb, echo, noise: noise(ctx, 2, 0), rand: random(101) };
}
function route(rig, node, { pan = 0, rev = 0, dly = 0 } = {}) {
let tail = node;
if (pan && rig.ctx.createStereoPanner) {
tail = rig.ctx.createStereoPanner();
tail.pan.value = pan;
node.connect(tail);
}
tail.connect(rig.bus);
if (rev) tail.connect(gainOf(rig.ctx, rev)).connect(rig.reverb);
if (dly) tail.connect(gainOf(rig.ctx, dly)).connect(rig.echo);
}
function voice(rig, t, end, peak, attack, opts) {
const node = rig.ctx.createGain();
node.gain.setValueAtTime(FLOOR, t);
node.gain.linearRampToValueAtTime(peak, t + attack);
node.gain.exponentialRampToValueAtTime(FLOOR, end);
route(rig, node, opts);
return node;
}
function osc(rig, type, freq, t, end) {
const node = rig.ctx.createOscillator();
node.type = type;
node.frequency.setValueAtTime(freq, t);
node.start(t);
node.stop(end + 0.02);
return node;
}
function piano(rig, t, note, dur, vel, opts) {
const freq = pitch(note);
const end = t + dur + 0.5;
const amp = voice(rig, t, end, 0.15 * vel, 0.006, opts);
const carrier = osc(rig, 'sine', freq, t, end);
const depth = rig.ctx.createGain();
depth.gain.setValueAtTime(freq * 1.1 * vel, t);
depth.gain.exponentialRampToValueAtTime(freq * 0.05, t + 0.7);
osc(rig, 'sine', freq, t, end).connect(depth).connect(carrier.frequency);
carrier.connect(amp);
const tine = rig.ctx.createGain();
tine.gain.setValueAtTime(0.12, t);
tine.gain.exponentialRampToValueAtTime(FLOOR, t + 0.18);
osc(rig, 'sine', freq * 4, t, t + 0.18).connect(tine).connect(amp);
}
function bass(rig, t, note, dur, vel) {
const freq = pitch(note);
const amp = voice(rig, t, t + dur, 0.26 * vel, 0.02);
osc(rig, 'sine', freq, t, t + dur).connect(amp);
osc(rig, 'triangle', freq * 2, t, t + dur).connect(gainOf(rig.ctx, 0.12)).connect(amp);
}
function vibes(rig, t, note) {
const freq = pitch(note);
const end = t + Math.max(BEAT * 1.2, 1.3);
const amp = voice(rig, t, end, 0.072, 0.004, { dly: 0.4, rev: 0.35, pan: 0.2 });
const tremolo = rig.ctx.createGain();
tremolo.connect(amp);
osc(rig, 'sine', 5.4, t, end).connect(gainOf(rig.ctx, 0.22)).connect(tremolo.gain);
osc(rig, 'sine', freq, t, end).connect(tremolo);
const ring = rig.ctx.createGain();
ring.gain.setValueAtTime(0.18, t);
ring.gain.exponentialRampToValueAtTime(FLOOR, t + 0.4);
osc(rig, 'sine', freq * 4, t, t + 0.4).connect(ring).connect(tremolo);
}
function hit(rig, t, dur, peak, type, freq, q, attack, opts) {
const source = rig.ctx.createBufferSource();
source.buffer = rig.noise;
source.connect(filter(rig.ctx, type, freq, q)).connect(voice(rig, t, t + attack + dur, peak, attack, opts));
source.start(t, rig.rand() * 1.2, attack + dur + 0.02);
}
function kick(rig, t, vel) {
const tone = osc(rig, 'sine', 130, t, t + 0.32);
tone.frequency.exponentialRampToValueAtTime(46, t + 0.11);
tone.connect(voice(rig, t, t + 0.32, 0.46 * vel, 0.003));
}
function rim(rig, t) {
hit(rig, t, 0.035, 0.12, 'bandpass', 1900, 4, 0.001, { rev: 0.25, pan: -0.15 });
osc(rig, 'sine', 1650, t, t + 0.03).connect(voice(rig, t, t + 0.03, 0.0375, 0.001));
}
function bar(rig, n, start) {
const at = (b) => start + (Math.floor(b) + (b % 1 === 0.5 ? SWING : b % 1)) * BEAT;
const step = n % 4;
CHORDS[step].forEach((note, i) => piano(rig, at(0) + i * 0.022, note, BEAT * 2.4, 0.6, { rev: 0.3, pan: -0.15 + i * 0.07 }));
if (rig.rand() > 0.35) CHORDS[step].slice(1, 4).forEach((note) => piano(rig, at(2.5), note, BEAT * 1.2, 0.35, { rev: 0.3 }));
bass(rig, at(0), ROOTS[step], BEAT * 1.6, 0.85);
bass(rig, at(2.5), ROOTS[step] + 7, BEAT * 1.1, 0.6);
for (const b of [0, 1.5, 2.5]) kick(rig, at(b), b === 0 ? 0.8 : 0.55);
for (const b of [1, 3]) rim(rig, at(b));
for (let b = 0; b < 4; b += 0.5) hit(rig, at(b) + rig.rand() * 0.008, 0.045, b % 1 ? 0.03 : 0.047, 'highpass', 7500, 0.7, 0.002, { pan: 0.25 });
for (let i = 0; i < 6; i += 1) hit(rig, at(rig.rand() * 4), 0.004, 0.012 + rig.rand() * 0.02, 'highpass', 2500, 0.7, 0.002);
if (n % 8 >= 4) for (const [b, note] of MELODY[step]) vibes(rig, at(b), note);
}
let ctx = null;
let live = null;
let watching = false;
function paint() {
button.dataset.playing = String(Boolean(live));
label.textContent = live ? 'ON' : 'OFF';
button.setAttribute('aria-label', live ? 'BGM on' : 'BGM off');
button.title = live ? '배경 음악 끄기' : '배경 음악 켜기';
}
function stop(fade) {
if (!live) return;
const { rig, timer } = live;
live = null;
clearInterval(timer);
const now = ctx.currentTime;
rig.master.gain.cancelScheduledValues(now);
rig.master.gain.setValueAtTime(rig.master.gain.value, now);
rig.master.gain.linearRampToValueAtTime(0, now + fade);
setTimeout(() => {
rig.master.disconnect();
if (!live) ctx.suspend();
}, fade * 1000 + 60);
paint();
}
function play() {
ctx = ctx || new Engine();
ctx.resume();
const rig = createRig(ctx);
const now = ctx.currentTime;
rig.master.gain.setValueAtTime(0, now);
rig.master.gain.linearRampToValueAtTime(1, now + 0.6);
let next = now + 0.08;
let count = 0;
const fill = () => {
while (next < ctx.currentTime + 1.2) {
bar(rig, count, next);
count += 1;
next += BEAT * 4;
}
};
fill();
live = { rig, timer: setInterval(fill, 200) };
if (!watching) watch();
button.dataset.used = 'true';
paint();
}
function watch() {
watching = true;
document.addEventListener('visibilitychange', () => {
if (!live) return;
if (document.visibilityState === 'hidden') ctx.suspend();
else ctx.resume();
});
window.addEventListener('pagehide', () => {
stop(0);
ctx.suspend();
});
}
button.addEventListener('click', () => {
if (live) stop(0.25);
else play();
});
paint();
button.hidden = false;
})();
