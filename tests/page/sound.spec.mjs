// 배경 음악 버튼. 기본은 꺼짐이고, 누른 뒤에만 소리가 난다.
import { test, expect } from '@playwright/test';
import { waitRunning } from '../helpers/wait-state.mjs';

// 페이지가 만든 소리 장치를 세고, 출력으로 가는 신호를 분석기에도 흘려 실제 소리 크기를 잰다.
function tapAudio() {
  const Real = window.AudioContext;
  const connect = AudioNode.prototype.connect;
  window.__audio = { made: [], analyser: null };
  window.AudioContext = class extends Real {
    constructor(...args) {
      super(...args);
      window.__audio.made.push(this);
      window.__audio.analyser = this.createAnalyser();
    }
  };
  AudioNode.prototype.connect = function tapped(target, ...rest) {
    if (window.__audio.analyser && target === this.context.destination) connect.call(this, window.__audio.analyser);
    return connect.call(this, target, ...rest);
  };
}

const audio = (page) => page.evaluate(() => {
  const { made, analyser } = window.__audio;
  let level = 0;
  if (analyser) {
    const data = new Float32Array(analyser.fftSize);
    analyser.getFloatTimeDomainData(data);
    level = data.reduce((max, value) => Math.max(max, Math.abs(value)), 0);
  }
  return { devices: made.length, state: made[0]?.state ?? null, level };
});

async function loudest(page, ms = 1500) {
  let level = 0;
  for (const until = Date.now() + ms; Date.now() < until;) {
    level = Math.max(level, (await audio(page)).level);
    await page.waitForTimeout(50);
  }
  return level;
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(tapAudio);
});

test('(a) 누르기 전에는 OFF이고 소리 장치를 만들지 않는다', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/');
  const button = page.locator('.sound-toggle');
  await expect(button).toBeVisible();
  await expect(button).toHaveText('OFF');
  await expect(button).toHaveAccessibleName('BGM off');
  await expect(button).not.toHaveAttribute('aria-pressed');
  await waitRunning(page);
  expect(await audio(page)).toEqual({ devices: 0, state: null, level: 0 });
  expect(await page.evaluate(() => [localStorage.length, sessionStorage.length, document.cookie])).toEqual([0, 0, '']);
  expect(errors).toEqual([]);
});

test('(b) 누르면 ON과 함께 소리가 나고, 다시 누르면 꺼진다. 칩은 계속 움직인다', async ({ page }) => {
  await page.goto('/');
  await waitRunning(page);
  const button = page.locator('.sound-toggle');
  await button.click();
  await expect(button).toHaveText('ON');
  await expect(button).toHaveAccessibleName('BGM on');
  await expect.poll(async () => (await audio(page)).level, { message: '출력 신호', timeout: 8000 }).toBeGreaterThan(0.01);
  // 몇 마디가 지나도 소리가 이어지고 칩이 저성능으로 내려가지 않는다.
  await page.waitForTimeout(6000);
  expect(await loudest(page), '6초 뒤에도 출력 신호').toBeGreaterThan(0.01);
  await expect(page.locator('html')).toHaveAttribute('data-bg', 'running');

  await button.click();
  await expect(button).toHaveText('OFF');
  await expect.poll(async () => (await audio(page)).state, { message: '끈 뒤 소리 장치' }).toBe('suspended');
  expect((await audio(page)).devices).toBe(1);
});

test('(c) 키보드로도 켜고 끈다', async ({ page }) => {
  await page.goto('/');
  const button = page.locator('.sound-toggle');
  await button.focus();
  await page.keyboard.press('Enter');
  await expect(button).toHaveText('ON');
  await page.keyboard.press('Space');
  await expect(button).toHaveText('OFF');
});

test('(d) 오른쪽 위에 있고 움직임 정지 버튼과 겹치지 않으며, 한 번 켜면 화면을 따라다닌다', async ({ page }) => {
  await page.goto('/');
  await waitRunning(page);
  const sound = page.locator('.sound-toggle');
  const motion = page.locator('.motion-toggle');
  const { width } = page.viewportSize();
  const at = await sound.boundingBox();
  const other = await motion.boundingBox();
  expect(at.x + at.width, '화면 안').toBeLessThanOrEqual(width);
  expect(at.x, '오른쪽 절반').toBeGreaterThan(width / 2);
  expect(at.y, '위쪽').toBeLessThan(100);
  expect(at.x - (other.x + other.width), '움직임 버튼과 간격').toBeGreaterThanOrEqual(8);
  expect(Math.min(at.width, at.height), '누르는 크기').toBeGreaterThanOrEqual(44);

  const bottom = () => page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }));
  await bottom();
  await expect(sound, '켜기 전에는 첫 화면에 남는다').not.toBeInViewport();
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
  await sound.click();
  await bottom();
  await expect(sound, '켠 뒤에는 따라온다').toBeInViewport();
  await sound.click();
  await expect(sound, '끈 뒤에도 다시 켤 수 있다').toBeInViewport();
});

test('(e) 자바스크립트가 없으면 버튼을 보이지 않는다', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await page.goto(baseURL);
  await expect(page.locator('.sound-toggle')).toBeHidden();
  await context.close();
});
