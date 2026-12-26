import { defineConfig } from '@playwright/test';

const port = 4173;
const baseURL = `http://127.0.0.1:${port}`;

// 네 기준 화면. 모바일 화면은 에뮬레이션 context 조건(hasTouch·isMobile·DPR 2/3)을 프로젝트 설정에 둔다.
// 모드(모션 사용·JavaScript 비활성·미디어 에뮬레이션·initScript 주입)는 프로젝트가 아니라 test 수준 설정이다.
const viewports = [
  { name: '1280x720', width: 1280, height: 720 },
  { name: '1440x900', width: 1440, height: 900 },
  { name: '360x740', width: 360, height: 740, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
  { name: '390x844', width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 3 },
];

const contextUse = ({ isMobile, hasTouch, deviceScaleFactor }) =>
  isMobile === undefined ? {} : { isMobile, hasTouch, deviceScaleFactor };

// 엔진(Playwright Chromium·설치 Chrome)을 프로젝트로 구분해 엔진·화면별 통과 수를 남긴다.
// 기본 모션·부드러운 스크롤은 표준 브라우저 그대로 실행한다(스크롤 동작을 끄는 실행 인자 없음).
const projects = [
  ...viewports.map((viewport) => ({
    name: `chromium-${viewport.name}`,
    use: {
      browserName: 'chromium',
      viewport: { width: viewport.width, height: viewport.height },
      ...contextUse(viewport),
    },
  })),
  ...viewports.map((viewport) => ({
    name: `chrome-${viewport.name}`,
    use: {
      browserName: 'chromium',
      channel: 'chrome',
      viewport: { width: viewport.width, height: viewport.height },
      ...contextUse(viewport),
      // 설치 Chrome의 GPU 래스터는 스크린샷 사이에 배경 타일을 늦게 다시 그려 픽셀 검사가 흔들린다.
      // 소프트웨어 래스터로 고정해 같은 픽셀 판정을 재현한다(스크롤 동작과 무관, Chrome 스크린샷 비교 전용).
      launchOptions: { args: ['--disable-gpu-rasterization'] },
    },
  })),
];

export default defineConfig({
  // tests/v3 를 포함하고 지원 도구 tests/ops-v3 는 Playwright Test 수집에서 제외한다.
  testDir: './tests',
  testIgnore: ['**/ops-v3/**'],
  forbidOnly: true,
  retries: 0,
  // 멈춘 검사를 끊는 총 시간이다. 제품 시한이 아니며, 그것은 검사마다 따로 잰다.
  // 기본값 30초는 페이지를 여러 번 열거나 촬영이 많은 검사가 바쁜 PC에서 정상으로 끝나기에도 모자란다.
  timeout: 120000,
  // 실제 시간으로 재는 검사(±100 ms)가 많아 브라우저를 한꺼번에 많이 띄우면 시각이 밀린다.
  // PC마다 달라지는 기본값(코어 수의 절반) 대신 고정한다.
  // 개발 중에는 npm run test:quick -- <spec>, 최종 QA에는 전체 브라우저 행렬을 사용한다.
  workers: 2,
  reporter: 'list',
  use: {
    baseURL,
    trace: 'retain-on-failure',
  },
  projects,
  webServer: {
    // Pages MIME 표(.js application/javascript; charset=utf-8)와 텍스트 LF 정규화를 쓰는 Node 서버.
    command: `node tests/v3/helpers/static-server.mjs --root docs --port ${port}`,
    url: baseURL,
    // 여러 worktree가 같은 포트를 쓴다. 떠 있는 서버를 재사용하면 다른 worktree의 docs/를 검사하게 된다.
    reuseExistingServer: false,
  },
});
