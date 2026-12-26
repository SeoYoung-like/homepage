// T014 모션 수명·자원 검사 도우미(제품 코드 아님).
// 실제 브라우저 이벤트·문서 동일성·CDP GC/힙·제품 소유 리스너/관찰자를 계측한다.
import { chromium } from 'playwright';

// 제품 모듈이 등록한 리스너만 스택의 모듈 URL로 구분하고, 관찰자·애니메이션·실제 이벤트를 기록한다.
// 위치 표본을 쌓지 않아 10분 힙 측정에서 검사 자체 부기가 제품 증가로 섞이지 않게 한다.
export function installLifecycleProbe() {
  if (window.__v3Lifecycle) return;
  const nativeAdd = EventTarget.prototype.addEventListener;
  const nativeRemove = EventTarget.prototype.removeEventListener;
  const activeListeners = [];
  const captureOf = (options) => (typeof options === 'boolean' ? options : Boolean(options && options.capture));
  const fromProduct = () => {
    try {
      return /\/assets\/v3\/motion\.[0-9a-f]{12}\.js/.test(String(new Error().stack ?? ''));
    } catch {
      return false;
    }
  };

  EventTarget.prototype.addEventListener = function lifecycleAdd(type, listener, options) {
    try {
      if (listener && fromProduct()) {
        activeListeners.push({ target: this, type: String(type), listener, capture: captureOf(options) });
      }
    } catch {
      // 계측 실패는 제품 동작을 바꾸지 않는다.
    }
    return nativeAdd.call(this, type, listener, options);
  };

  EventTarget.prototype.removeEventListener = function lifecycleRemove(type, listener, options) {
    try {
      if (listener) {
        const capture = captureOf(options);
        const index = activeListeners.findIndex(
          (item) => item.target === this && item.type === String(type) && item.listener === listener && item.capture === capture,
        );
        if (index >= 0) activeListeners.splice(index, 1);
      }
    } catch {
      // 계측 실패는 제품 동작을 바꾸지 않는다.
    }
    return nativeRemove.call(this, type, listener, options);
  };

  let activeObservers = new Set();
  if (typeof IntersectionObserver === 'function') {
    const nativeObserve = IntersectionObserver.prototype.observe;
    const nativeDisconnect = IntersectionObserver.prototype.disconnect;
    IntersectionObserver.prototype.observe = function lifecycleObserve(target) {
      activeObservers.add(this);
      return nativeObserve.call(this, target);
    };
    IntersectionObserver.prototype.disconnect = function lifecycleDisconnect() {
      activeObservers.delete(this);
      return nativeDisconnect.call(this);
    };
  }

  const events = [];
  const record = (type, extra = {}) => {
    if (events.length < 500) {
      events.push({
        type,
        t: performance.now(),
        visibility: document.visibilityState,
        docId: window.__v3DocId ?? null,
        ...extra,
      });
    }
  };
  nativeAdd.call(window, 'visibilitychange', () => record('visibilitychange'));
  nativeAdd.call(window, 'pagehide', (event) => record('pagehide', { persisted: event.persisted }));
  nativeAdd.call(window, 'pageshow', (event) => record('pageshow', { persisted: event.persisted }));

  const describeTarget = (target) => {
    try {
      if (target === window) return 'window';
      if (target === document) return 'document';
      if (target && target.nodeType === 1) {
        const id = target.id ? `#${target.id}` : '';
        const cls = typeof target.className === 'string' && target.className.trim()
          ? `.${target.className.trim().split(/\s+/).join('.')}`
          : '';
        return `${target.tagName.toLowerCase()}${id}${cls}`;
      }
      if (typeof MediaQueryList !== 'undefined' && target instanceof MediaQueryList) return `MediaQueryList(${target.media})`;
      return target && target.constructor ? target.constructor.name : typeof target;
    } catch {
      return 'unknown';
    }
  };

  const snapshot = () => {
    const animations = typeof document.getAnimations === 'function' ? document.getAnimations() : [];
    return {
      events: events.map((event) => ({ ...event })),
      productListeners: activeListeners.map((item) => `${describeTarget(item.target)}:${item.type}`).sort(),
      observerCount: activeObservers.size,
      animations: animations.map((animation) => ({
        target: animation.effect?.target?.getAttribute?.('data-a') ?? null,
        playState: animation.playState,
        currentTime: animation.currentTime,
        keyframes: animation.effect?.getKeyframes?.().length ?? null,
      })),
      visibility: document.visibilityState,
      docId: window.__v3DocId ?? null,
      bg: document.documentElement.getAttribute('data-bg'),
      reason: document.documentElement.getAttribute('data-bg-reason'),
    };
  };

  window.__v3Lifecycle = { snapshot };
}

export function installStorageProbe() {
  window.__v3Storage = { writes: 0, idbOpens: 0, cookieSets: 0 };
  const wrapStorage = (name) => {
    const original = Storage.prototype[name];
    if (typeof original !== 'function') return;
    Storage.prototype[name] = function wrappedStorage(...args) {
      window.__v3Storage.writes += 1;
      return original.apply(this, args);
    };
  };
  for (const name of ['setItem', 'removeItem', 'clear']) wrapStorage(name);
  if (window.indexedDB) {
    const originalOpen = indexedDB.open.bind(indexedDB);
    indexedDB.open = (...args) => {
      window.__v3Storage.idbOpens += 1;
      return originalOpen(...args);
    };
  }
  const cookieDescriptor = Object.getOwnPropertyDescriptor(Document.prototype, 'cookie');
  if (cookieDescriptor?.set) {
    Object.defineProperty(Document.prototype, 'cookie', {
      configurable: true,
      get: cookieDescriptor.get,
      set(value) {
        window.__v3Storage.cookieSets += 1;
        return cookieDescriptor.set.call(this, value);
      },
    });
  }
}

export async function addLifecycleProbe(target) {
  await target.addInitScript(installLifecycleProbe);
}

export async function readLifecycleProbe(page) {
  return page.evaluate(() => window.__v3Lifecycle?.snapshot() ?? null);
}

// 실제 CDP HeapProfiler.collectGarbage 뒤 Runtime.getHeapUsage usedSize를 읽는다.
export async function createHeapProbe(page) {
  const session = await page.context().newCDPSession(page);
  const collect = async () => {
    await session.send('HeapProfiler.collectGarbage');
    const usage = await session.send('Runtime.getHeapUsage');
    return { usedSize: usage.usedSize, totalSize: usage.totalSize };
  };
  const detach = async () => {
    await session.detach().catch(() => {});
  };
  return { collect, detach };
}

// Playwright 기본 인자는 bfcache를 끄므로, 실제 pagehide/pageshow.persisted를 검증할 때만
// 그 인자 하나를 제외하고 프로젝트의 엔진·화면 context 조건을 그대로 재현한다.
// chromium 프로젝트는 기본 headless shell 대신 같은 Chromium 엔진의 전체 headless 바이너리를 쓴다.
export async function launchBfcacheBrowser(testInfo) {
  const projectUse = testInfo.project.use ?? {};
  const channel = projectUse.channel === 'chrome' ? 'chrome' : 'chromium';
  const args = [...(projectUse.launchOptions?.args ?? [])];
  const browser = await chromium.launch({
    headless: true,
    channel,
    args,
    ignoreDefaultArgs: ['--disable-back-forward-cache'],
  });
  return { browser, channel, args, version: browser.version() };
}

// 단언이 끝난 뒤의 정리다. 바쁜 PC에서 Chrome 종료가 검사 제한 시간(60초)을 넘겨 통과한 검사가 실패로 끝난 적이 있어 한도를 둔다.
// 남은 프로세스는 Playwright가 작업자를 끝낼 때 정리한다.
export async function closeBrowser(browser, limitMs = 15000) {
  let timer = null;
  const late = new Promise((resolve) => {
    timer = setTimeout(() => resolve(true), limitMs);
  });
  if (await Promise.race([browser.close().then(() => false), late])) {
    console.log(`browser.close()가 ${limitMs}ms 안에 끝나지 않아 더 기다리지 않는다`);
  }
  clearTimeout(timer);
}

// 실제 탭 전환(F12): Playwright 페이지는 포커스 에뮬레이션 때문에 뒤에 있는 탭도 항상 visible이다.
// 에뮬레이션이 붙지 않는 기본 브라우저 컨텍스트에 CDP로 탭을 만들고, 탭을 바꿔 브라우저가 내는 visibilitychange를 그대로 쓴다.
// 헤드리스 셸에는 탭 개념이 없으므로 launchBfcacheBrowser처럼 전체 브라우저 실행 파일이 필요하다.
export async function openRealTab(browser, testInfo, { initScripts = [] } = {}) {
  const browserSession = await browser.newBrowserCDPSession();
  const { targetId } = await browserSession.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await browserSession.send('Target.attachToTarget', { targetId, flatten: false });
  const pending = new Map();
  let messageId = 0;
  browserSession.on('Target.receivedMessageFromTarget', (event) => {
    if (event.sessionId !== sessionId) return;
    const message = JSON.parse(event.message);
    const waiter = pending.get(message.id);
    if (!waiter) return;
    pending.delete(message.id);
    if (message.error) waiter.reject(new Error(message.error.message));
    else waiter.resolve(message.result);
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    messageId += 1;
    pending.set(messageId, { resolve, reject });
    browserSession.send('Target.sendMessageToTarget', { sessionId, message: JSON.stringify({ id: messageId, method, params }) }).catch(reject);
  });
  const evaluate = async (fn, arg) => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', {
      expression: `(${fn})(${JSON.stringify(arg) ?? ''})`,
      awaitPromise: true,
      returnByValue: true,
    });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  };

  // 프로젝트의 화면·터치 조건을 같은 값으로 재현한다.
  const { viewport, isMobile = false, hasTouch = false, deviceScaleFactor = 1 } = testInfo.project.use;
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: viewport.width, height: viewport.height, deviceScaleFactor, mobile: isMobile });
  if (hasTouch) await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
  for (const script of initScripts) await send('Page.addScriptToEvaluateOnNewDocument', { source: `(${script})()` });

  const front = [];
  return {
    evaluate,
    goto: (path) => send('Page.navigate', { url: new URL(path, testInfo.project.use.baseURL).href }),
    // 새 탭을 앞에 열어 이 탭을 실제로 숨긴다.
    async hide() {
      const other = await browserSession.send('Target.createTarget', { url: 'about:blank' });
      front.push(other.targetId);
    },
    async show() {
      await browserSession.send('Target.activateTarget', { targetId });
      while (front.length > 0) await browserSession.send('Target.closeTarget', { targetId: front.pop() });
    },
    async close() {
      for (const id of [...front, targetId]) await browserSession.send('Target.closeTarget', { targetId: id }).catch(() => {});
      await browserSession.detach().catch(() => {});
    },
  };
}

// motion-probe의 instrumentation에서 제품이 등록한 리스너만 추린다(검사·Playwright 리스너 제외).
export function productListeners(instrumentation) {
  return (instrumentation?.listeners?.active ?? [])
    .filter((item) => !item.type.startsWith('__playwright'))
    .filter((item) => {
      if (['resize', 'error', 'unhandledrejection'].includes(item.type)) return false;
      return (item.target === 'window' && ['pageshow', 'pagehide', 'load'].includes(item.type))
        || (item.target === 'document' && item.type === 'visibilitychange')
        || (item.target.startsWith('MediaQueryList') && item.type === 'change')
        || (item.target.startsWith('button') && item.type === 'click')
        || (item.target === 'Animation' && item.type === 'cancel');
    })
    .map((item) => `${item.target}:${item.type}`)
    .sort();
}

export function productObservers(instrumentation) {
  return instrumentation?.observers?.active ?? 0;
}

export function diffCounts(before, after) {
  return {
    animations: after.animations - before.animations,
    listeners: after.productListeners.length - before.productListeners.length,
    observers: after.observerCount - before.observerCount,
  };
}
