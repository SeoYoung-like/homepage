// 검사 모드·화면(context) 조건 공용 함수.
// 모드(모션 사용·JavaScript 비활성·미디어 에뮬레이션·initScript 주입)는 프로젝트가 아니라
// test 수준 설정(test.use / page.emulateMedia / addInitScript)으로 두고, 검사가 직접
// browser.newContext 를 만들 때도 프로젝트 설정의 화면·모드 조건을 그대로 넘긴다.

export const MODE_TAGS = Object.freeze({
  COMMON: '두 모드 공통',
  MOTION: '모션 전용',
  NOJS: 'JS 비활성 전용',
  INJECTION: '주입',
});

export const MODES = Object.freeze(['motion', 'nojs', 'media', 'initScript']);

// 네 기준 화면의 실제 context 조건. 모바일 화면은 P-mobile 에뮬레이션(hasTouch·isMobile·DPR 2/3)을 쓴다.
export const SCREEN_CONDITIONS = Object.freeze({
  '1280x720': Object.freeze({ isMobile: false, hasTouch: false, deviceScaleFactor: 1, grade: 'Q60' }),
  '1440x900': Object.freeze({ isMobile: false, hasTouch: false, deviceScaleFactor: 1, grade: 'Q60' }),
  '360x740': Object.freeze({ isMobile: true, hasTouch: true, deviceScaleFactor: 2, grade: 'Q30' }),
  '390x844': Object.freeze({ isMobile: true, hasTouch: true, deviceScaleFactor: 3, grade: 'Q30' }),
});

export const MEDIA_PRESETS = Object.freeze({
  normal: Object.freeze({}),
  reducedMotion: Object.freeze({ reducedMotion: 'reduce' }),
  forcedColors: Object.freeze({ forcedColors: 'active' }),
  reducedAndForced: Object.freeze({ reducedMotion: 'reduce', forcedColors: 'active' }),
});

// test.use(...) 에 그대로 넘기는 test 수준 모드 설정.
export const TEST_USE = Object.freeze({
  motion: Object.freeze({}),
  nojs: Object.freeze({ javaScriptEnabled: false }),
  mediaReducedMotion: Object.freeze({ reducedMotion: 'reduce' }),
  mediaForcedColors: Object.freeze({ forcedColors: 'active' }),
});

export function screenConditions(viewport) {
  const width = Math.round(viewport?.width ?? 1280);
  const height = Math.round(viewport?.height ?? 720);
  const key = `${width}x${height}`;
  if (SCREEN_CONDITIONS[key]) return { ...SCREEN_CONDITIONS[key], key };
  const mobile = width <= 767;
  return {
    key,
    isMobile: mobile,
    hasTouch: mobile,
    deviceScaleFactor: mobile ? 2 : 1,
    grade: mobile ? 'Q30' : 'Q60',
  };
}

export function projectConditions(projectUse = {}) {
  const viewport = { ...(projectUse.viewport ?? { width: 1280, height: 720 }) };
  const screen = screenConditions(viewport);
  const channel = projectUse.channel ?? null;
  return {
    engine: channel === 'chrome' ? 'chrome' : 'chromium',
    channel,
    browserName: projectUse.browserName ?? 'chromium',
    viewport,
    ...screen,
    baseURL: projectUse.baseURL,
    headless: projectUse.headless ?? true,
    launchArgs: [...(projectUse.launchOptions?.args ?? [])],
    javaScriptEnabled: projectUse.javaScriptEnabled ?? true,
    reducedMotion: projectUse.reducedMotion ?? 'no-preference',
    forcedColors: projectUse.forcedColors ?? 'none',
  };
}

export function buildContextOptions(
  projectUse = {},
  { mode = 'motion', media = {}, initScripts = [], viewport, baseURL, javaScriptEnabled, extra = {} } = {},
) {
  if (!MODES.includes(mode)) throw new Error(`unknown mode: ${mode}`);
  const base = projectConditions(projectUse);
  const chosenViewport = viewport ?? base.viewport;
  const screen = screenConditions(chosenViewport);
  const options = {
    viewport: chosenViewport,
    isMobile: screen.isMobile,
    hasTouch: screen.hasTouch,
    deviceScaleFactor: screen.deviceScaleFactor,
    javaScriptEnabled: mode === 'nojs' ? false : (javaScriptEnabled ?? base.javaScriptEnabled),
  };
  if (baseURL ?? base.baseURL) options.baseURL = baseURL ?? base.baseURL;
  Object.assign(options, media);
  Object.assign(options, extra);
  const scripts = [...initScripts];
  const conditions = {
    ...base,
    viewport: chosenViewport,
    isMobile: options.isMobile,
    hasTouch: options.hasTouch,
    deviceScaleFactor: options.deviceScaleFactor,
    grade: screen.grade,
    mode,
    javaScriptEnabled: options.javaScriptEnabled,
    reducedMotion: options.reducedMotion ?? base.reducedMotion,
    forcedColors: options.forcedColors ?? base.forcedColors,
    initScriptCount: scripts.length,
  };
  return { options, initScripts: scripts, conditions };
}

// 터치를 켜지 않은 context에서 이 PC가 보고하는 터치 포인트 수. 터치 화면이나 원격 데스크톱이 연결되어 있으면 0이 아니다.
export async function hostTouchPoints(browser) {
  const context = await browser.newContext({ isMobile: false, hasTouch: false });
  try {
    return await (await context.newPage()).evaluate(() => navigator.maxTouchPoints);
  } finally {
    await context.close();
  }
}

// testInfo.project.use(또는 projectUse 객체)에서 조건을 읽어 새 context를 만든다.
export async function createTestContext(browser, testInfoOrUse, options = {}) {
  const projectUse = testInfoOrUse?.project?.use ?? testInfoOrUse ?? {};
  const built = buildContextOptions(projectUse, options);
  const context = await browser.newContext(built.options);
  for (const script of built.initScripts) await context.addInitScript(script);
  return context;
}

export function contextConditions(testInfoOrUse, options = {}) {
  const projectUse = testInfoOrUse?.project?.use ?? testInfoOrUse ?? {};
  return buildContextOptions(projectUse, options).conditions;
}
