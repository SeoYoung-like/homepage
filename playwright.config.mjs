import { defineConfig } from '@playwright/test';

const port = 4173;
const baseURL = `http://127.0.0.1:${port}`;

const viewports = [
  { name: '1280x720', width: 1280, height: 720 },
  { name: '1440x900', width: 1440, height: 900 },
  { name: '360x740', width: 360, height: 740 },
  { name: '390x844', width: 390, height: 844 },
];

// 엔진(Playwright Chromium·설치 Chrome)을 프로젝트로 구분해 엔진·화면별 통과 수를 남긴다.
// --disable-smooth-scrolling: V2 CSS의 부드러운 스크롤은 유지하되, 기존 V1 검사가 스크롤 완료를 즉시 단언하므로
//   테스트 브라우저에서 스크롤 애니메이션만 끈다(계산 스타일 scroll-behavior 값과 CSS 원문은 그대로다).
const projects = [
  ...viewports.map(({ name, width, height }) => ({
    name: `chromium-${name}`,
    use: {
      browserName: 'chromium',
      viewport: { width, height },
      launchOptions: { args: ['--disable-smooth-scrolling'] },
    },
  })),
  ...viewports.map(({ name, width, height }) => ({
    name: `chrome-${name}`,
    use: {
      browserName: 'chromium',
      channel: 'chrome',
      viewport: { width, height },
      // 설치 Chrome의 GPU 래스터는 스크린샷 사이에 배경 타일을 늦게 다시 그려 픽셀 검사가 흔들린다.
      // 소프트웨어 래스터로 고정해 같은 픽셀 판정을 재현한다.
      launchOptions: { args: ['--disable-gpu-rasterization', '--disable-smooth-scrolling'] },
    },
  })),
];

export default defineConfig({
  testDir: './tests',
  forbidOnly: true,
  retries: 0,
  reporter: 'list',
  use: {
    baseURL,
    trace: 'retain-on-failure',
  },
  projects,
  webServer: {
    command: `python -m http.server ${port} --bind 127.0.0.1 --directory docs`,
    url: baseURL,
    // 여러 worktree가 같은 포트를 쓴다. 떠 있는 서버를 재사용하면 다른 worktree의 docs/를 검사하게 된다.
    reuseExistingServer: false,
  },
});
