// 촬영·측정 동안 칩을 세워 두는 도우미(제품 코드 아님).
// 밖에서 animation.pause()를 부르면 제품은 1,000 ms 뒤 멈춘 칩을 오류로 보고 정지 자세로 바꾼다(plan D-25).
// 촬영이 그보다 오래 걸리는 PC에서도 결과가 같도록 사용자가 쓰는 정지 조작으로 멈춘다.
// 요소의 click()은 포커스를 옮기지 않으므로 포커스 검사에도 쓸 수 있다.
// 준비 단계라서 넉넉히(10초) 기다린다. 정지 계약의 1,000 ms는 motion-lifecycle.spec이 잰다.

const waitMode = (page, modes) =>
  page.waitForFunction((expected) => expected.includes(document.documentElement.getAttribute('data-bg')), modes, { timeout: 10000 });

// 정지는 다음 프레임에 확정된다. 그때까지(pending) 읽은 위치는 아직 움직이는 중의 값이다.
// 확정을 기다린 뒤 두 프레임을 더 보내 위치 기록에 마지막 값까지 남긴다. 기본 시한은 정지 계약과 같은 1,000 ms다.
export function waitPauseSettled(page, limitMs = 1000) {
  return page.evaluate(async (limit) => {
    const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
    const settled = await Promise.race([
      Promise.all(document.getAnimations().map((animation) => animation.ready)).then(() => true, () => false),
      new Promise((resolve) => setTimeout(() => resolve(false), limit)),
    ]);
    await frame();
    await frame();
    return settled && document.getAnimations().every((animation) => !animation.pending);
  }, limitMs);
}

// running·suspended → paused. 두 애니메이션은 남아 있어 currentTime을 옮길 수 있다.
// at을 주면 멈추는 것과 같은 순간에 그 위치(ms)로 옮긴다.
export async function holdMotion(page, { at = null } = {}) {
  // 시작하기 전(loading)에 누르면 제품은 아무 일도 하지 않는다. 그대로 재생이 시작되어 paused가 영영 오지 않는다.
  await waitMode(page, ['running', 'suspended']);
  await page.evaluate((position) => {
    document.querySelector('.motion-toggle').click();
    if (position !== null) for (const animation of document.getAnimations()) animation.currentTime = position;
  }, at);
  await waitMode(page, ['paused']);
  if (!await waitPauseSettled(page, 10000)) throw new Error('정지가 10,000 ms 안에 확정되지 않았다');
}

// paused → running(화면 밖이면 suspended)
export async function releaseMotion(page) {
  await page.evaluate(() => document.querySelector('.motion-toggle').click());
  await waitMode(page, ['running', 'suspended']);
}
