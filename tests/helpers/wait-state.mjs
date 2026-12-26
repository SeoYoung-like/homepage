// 제품 상태(<html data-bg data-bg-reason>)를 기다린다. 오지 않으면 그때의 상태, 로딩 시각, 모듈 응답을 오류에 적는다.
// 바쁜 PC에서 제품이 계약대로 정지한 것과 제품 결함을 기록만 보고 가리기 위해서다. 로딩이 시작 시한 4,000 ms를 넘기면
// fallback/timeout이고, PC의 소켓이 모자라(net::ERR_NO_BUFFER_SPACE) 모듈을 받지 못하면 상태와 모듈 응답이 모두 없다.
export async function waitBg(page, bg, reason = null, timeout = 5000) {
  try {
    await page.waitForFunction(({ wantBg, wantReason }) => {
      const root = document.documentElement;
      return root.getAttribute('data-bg') === wantBg
        && (wantReason === null || root.getAttribute('data-bg-reason') === wantReason);
    }, { wantBg: bg, wantReason: reason }, { timeout });
  } catch (error) {
    const seen = await page.evaluate(() => {
      const { bg = '없음', bgReason = '사유 없음' } = document.documentElement.dataset;
      const [navigation] = performance.getEntriesByType('navigation');
      const [module] = performance.getEntriesByName(document.querySelector('script[type="module"]')?.src ?? '');
      return `지금 상태 ${bg}(${bgReason}), load ${Math.round(navigation.loadEventStart)} ms, 지금 ${Math.round(performance.now())} ms, `
        + `모듈 응답 ${module?.responseStatus || '없음'}`;
    }).catch(() => '페이지를 읽을 수 없음');
    throw new Error(`${timeout} ms 안에 ${bg}${reason === null ? '' : `/${reason}`} 상태가 되지 않았다: ${seen}`, { cause: error });
  }
}

export const waitRunning = (page, timeout = 4200) => waitBg(page, 'running', null, timeout);
