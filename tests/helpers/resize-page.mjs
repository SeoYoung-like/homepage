// 화면 크기를 바꾸고, 페이지가 새 크기로 프레임을 그릴 때까지 기다리는 도우미(제품 코드 아님).
// setViewportSize는 요청만 보내고 돌아온다. resize와 미디어 쿼리 change는 새 크기로 그리는 첫 프레임에 온다.
// PC가 바쁘면 스크립트는 돌면서 그리기만 몇 초 멈추기도 한다. 그동안 innerWidth는 먼저 바뀌므로 너비만 봐서는 알 수 없다.
// 이 대기를 제품의 반응 시한과 나눈다. 여기서 실패하면 제품이 아니라 브라우저가 새 크기를 전하지 못한 것이다.

// evaluate: 페이지를 읽는 방법. 힙 측정처럼 Playwright의 주입을 피해야 하면 원시 CDP 평가를 넘긴다.
export async function resizePage(page, { width, height }, { evaluate = (expression) => page.evaluate(expression), limitMs = 15000 } = {}) {
  await page.setViewportSize({ width, height });
  const drawn = await evaluate(`new Promise((resolve) => {
    let frames = 0;
    let request = requestAnimationFrame(function frame() {
      frames = innerWidth === ${width} && innerHeight === ${height} ? frames + 1 : 0;
      if (frames < 2) {
        request = requestAnimationFrame(frame);
        return;
      }
      clearTimeout(timer);
      resolve(true);
    });
    const timer = setTimeout(() => {
      cancelAnimationFrame(request);
      resolve(false);
    }, ${limitMs});
  })`);
  if (drawn) return;
  const seen = await evaluate('`${innerWidth}x${innerHeight}`');
  throw new Error(`브라우저가 ${limitMs} ms 안에 새 화면 크기로 그리지 않았다(요청 ${width}x${height}, 페이지 ${seen})`);
}
