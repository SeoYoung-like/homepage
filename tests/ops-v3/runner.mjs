#!/usr/bin/env node
// T018: ops-runner — 로컬 모사 운영 관찰 실행기.
// - port 4180 로컬 Git 게시 바이트 서버(max-age=600, 강한 ETag, Pages MIME)
// - 환경별 주·예비 디스크 영속 프로필 코호트, 사전 캐시 근거, 표본 수집
// - 소유 검증된 브라우저 프로세스 강제 종료와 감독 재시작(10초 안), 재시작 직후 캐시 보존 확인
// - 프로필 캐시 소실 주입(소유 임시 프로필만), 0·300·600·660초 체크포인트 해시 사슬
// - 승인 판본 Git blob 기반 동적 대조와 pass/warn/unknown/fail 판정
// 실제 배포·공개 URL 접근은 하지 않는다. 모든 대상은 시험용 로컬 서버와 임시 프로필이다.
import { chromium } from '@playwright/test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  appendCheckpoint,
  buildManifest,
  listRawFiles,
  sha256File,
  sha256Hex,
} from './checkpoint.mjs';
import { extractObservedFactsInPage } from './expect-from-blob.mjs';
import { buildEnvironmentVerdictInputs, computeVerdict } from './verdict.mjs';
import { createGitPublishedServer } from './fixtures-server.mjs';

export { compareFactsToVersion, evaluateObservation } from './expect-from-blob.mjs';
export { computeVerdict as evaluateVerdict } from './verdict.mjs';

const PROFILES_PREFIX = 'ops-v3-profiles-';
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function waitUntil(targetMs) {
  const remaining = targetMs - Date.now();
  if (remaining > 0) await sleep(remaining);
}

function assertInside(parent, child) {
  const parentResolved = resolve(parent);
  const childResolved = resolve(child);
  const rel = relative(parentResolved, childResolved);
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error(`refusing path outside owned root: ${childResolved}`);
  }
  return childResolved;
}

function normalizePath(value) {
  return resolve(String(value)).toLowerCase();
}

function launchOptionsFor(env) {
  const options = {
    headless: true,
    viewport: env.viewport ?? { width: 1440, height: 900 },
    isMobile: Boolean(env.isMobile),
    hasTouch: Boolean(env.hasTouch),
    deviceScaleFactor: Number(env.deviceScaleFactor ?? 1),
    args: ['--enable-automation'],
  };
  if ((env.engine ?? 'chromium') === 'chrome') options.channel = 'chrome';
  return options;
}

async function launchPersistent(profileDir, env) {
  const context = await chromium.launchPersistentContext(profileDir, launchOptionsFor(env));
  const browser = context.browser();
  return { context, browser, profileDir, environment: env.id };
}

async function closePersistent(handle) {
  handle.closing = true; // 의도한 종료는 감독이 고장으로 보지 않는다.
  try {
    await handle.context.close();
  } catch {
    // 강제 종료된 브라우저의 정리는 실패해도 무시한다.
  }
}

// 브라우저를 쓸 수 없어 관찰하지 못한 표본. 요청 여부도 모르므로 null로 남긴다.
function unobservedVisit(url, reason) {
  return {
    url,
    navigationStatus: null,
    navigationError: reason,
    responses: [],
    document: null,
    facts: null,
    consoleErrors: [],
    serverRequests: [],
    documentRequestedFromServer: null,
  };
}

async function visitPage(context, { baseURL, server, timeout = 45000 }) {
  let page;
  try {
    page = await context.newPage();
  } catch (error) {
    return unobservedVisit(baseURL, String(error));
  }
  const responses = [];
  const pending = [];
  const consoleErrors = [];
  page.on('console', (message) => {
    if (message.type() === 'error') {
      consoleErrors.push({ type: 'console', text: message.text(), location: message.location?.() ?? null });
    }
  });
  page.on('pageerror', (error) => consoleErrors.push({ type: 'pageerror', text: String(error) }));
  page.on('response', (response) => {
    const promise = (async () => {
      let body = null;
      let bodyError = null;
      try {
        body = await response.body();
      } catch (error) {
        bodyError = String(error);
      }
      const headers = response.headers();
      let pathname = null;
      try {
        pathname = new URL(response.url()).pathname;
      } catch {
        pathname = null;
      }
      return {
        url: response.url(),
        pathname,
        resourceType: response.request().resourceType(),
        status: response.status(),
        headers,
        contentType: headers['content-type'] ?? null,
        cacheControl: headers['cache-control'] ?? null,
        etag: headers['etag'] ?? null,
        bodySha256: body ? sha256Hex(body) : null,
        bodyLength: body ? body.length : null,
        bodyError,
      };
    })();
    pending.push(promise);
  });
  const requestOffset = server.requests.length;
  let navigationStatus = null;
  let navigationError = null;
  try {
    const response = await page.goto(baseURL, { waitUntil: 'load', timeout });
    navigationStatus = response ? response.status() : null;
  } catch (error) {
    navigationError = String(error);
  }
  await Promise.allSettled(pending);
  await sleep(120);
  await Promise.allSettled(pending);
  let facts = null;
  if (!navigationError) {
    // 아직 시작 중(loading)이면 정착할 때까지 기다린다. 제품의 시작 시한은 탐색 시작부터 4초다.
    await page.waitForFunction(() => document.documentElement.dataset.bg !== 'loading', null, { timeout: 5000 })
      .catch(() => {});
    try {
      facts = await page.evaluate(extractObservedFactsInPage);
    } catch (error) {
      consoleErrors.push({ type: 'evaluate', text: String(error) });
    }
  }
  const serverRequests = server.requests.slice(requestOffset).map((entry) => ({
    at: entry.at,
    method: entry.method,
    path: entry.path,
    status: entry.status,
    ref: entry.ref,
  }));
  await page.close().catch(() => {});
  const resolvedResponses = await Promise.all(pending);
  const documentResponse = resolvedResponses.find(
    (item) => item.resourceType === 'document' || item.pathname === '/',
  ) ?? null;
  // 서버 요청이 없었다는 것만으로는 캐시에서 왔다고 할 수 없다. 문서를 받지 못했으면 모름(null)으로 남긴다.
  const serverSawDocument = serverRequests.some((entry) => entry.path === '/' || entry.path === '/index.html');
  const documentRequestedFromServer = serverSawDocument ? true : documentResponse ? false : null;
  return {
    url: baseURL,
    navigationStatus,
    navigationError,
    responses: resolvedResponses,
    document: documentResponse
      ? {
        url: documentResponse.url,
        status: documentResponse.status,
        headers: documentResponse.headers,
        sha256: documentResponse.bodySha256,
        contentType: documentResponse.contentType,
        cacheControl: documentResponse.cacheControl,
        etag: documentResponse.etag,
      }
      : null,
    facts,
    consoleErrors,
    serverRequests,
    documentRequestedFromServer,
  };
}

function commandLineUserDataDir(args) {
  const prefix = '--user-data-dir=';
  const found = (args ?? []).find((arg) => arg.startsWith(prefix));
  return found ? found.slice(prefix.length) : null;
}

async function verifyOwnedBrowser(handle, profilesRoot) {
  assertInside(profilesRoot, handle.profileDir);
  const browser = handle.browser;
  if (!browser || !browser.isConnected()) throw new Error('browser is not connected');
  const cdp = await browser.newBrowserCDPSession();
  let processInfo;
  let commandLine;
  try {
    processInfo = await cdp.send('SystemInfo.getProcessInfo');
    commandLine = await cdp.send('Browser.getBrowserCommandLine');
  } finally {
    await cdp.detach().catch(() => {});
  }
  const browserProcess = (processInfo?.processInfo ?? []).find((item) => item.type === 'browser');
  const pid = browserProcess?.id;
  const userDataDir = commandLineUserDataDir(commandLine?.arguments);
  const verified = Number.isInteger(pid)
    && pid > 0
    && pid !== process.pid
    && typeof userDataDir === 'string'
    && normalizePath(userDataDir) === normalizePath(handle.profileDir);
  if (!verified) {
    throw new Error(`browser ownership validation failed for ${handle.profileDir} (pid=${pid}, cmd=${userDataDir})`);
  }
  return {
    pid,
    profileDir: handle.profileDir,
    commandLineUserDataDir: userDataDir,
    verified: true,
    validation: 'SystemInfo.getProcessInfo browser PID + Browser.getBrowserCommandLine --user-data-dir match',
  };
}

function emptyOwnedProfileCache(profileDir, profilesRoot) {
  assertInside(profilesRoot, profileDir);
  const cacheDir = assertInside(profileDir, join(profileDir, 'Default', 'Cache'));
  let removedEntries = [];
  if (existsSync(cacheDir)) {
    removedEntries = readdirSync(cacheDir).slice(0, 100);
    rmSync(cacheDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
  return { cacheDir, removedEntries };
}

export async function runPolicy(policy, options = {}) {
  if (!policy || typeof policy !== 'object') throw new Error('policy object is required');
  const requestedOutDir = options.outDir ?? policy.outDir;
  if (!requestedOutDir) throw new Error('outDir is required');
  const outDir = resolve(requestedOutDir);
  mkdirSync(join(outDir, 'raw'), { recursive: true });

  const policyBytes = options.policyBytes
    ? Buffer.from(options.policyBytes)
    : options.policyPath
      ? readFileSync(options.policyPath)
      : Buffer.from(`${JSON.stringify(policy, null, 2)}\n`, 'utf8');
  writeFileSync(join(outDir, 'policy.json'), policyBytes);
  const policySha256 = sha256Hex(policyBytes);
  const checkpointsPath = join(outDir, 'checkpoints.jsonl');

  const envs = Array.isArray(policy.environments) ? policy.environments : [];
  if (envs.length === 0) throw new Error('policy.environments is required');
  const versions = policy.versions ?? {};
  const serverConfig = policy.simulation?.server ?? {};
  const initialVersion = serverConfig.initialVersion ?? Object.keys(versions)[0];
  const deployVersion = serverConfig.deployVersion ?? initialVersion;
  if (!versions[initialVersion]?.ref) throw new Error(`missing version ref: ${initialVersion}`);
  if (!versions[deployVersion]?.ref) throw new Error(`missing version ref: ${deployVersion}`);
  const port = Number(serverConfig.port ?? 4180);
  const host = serverConfig.host ?? '127.0.0.1';
  const baseURL = `http://${host}:${port}/`;
  const tolerance = Number(policy.timing?.delayToleranceSeconds ?? 30);
  const restartLimit = Number(policy.timing?.restartDetectionSeconds ?? 10);
  const maxRestarts = Number(policy.timing?.maxRestarts ?? 3);

  const profilesRoot = mkdtempSync(join(tmpdir(), PROFILES_PREFIX));
  const profileDirs = new Map();
  for (const env of envs) {
    for (const cohort of ['primary', 'backup']) {
      const profileDir = join(profilesRoot, `${env.id}-${cohort}`);
      mkdirSync(profileDir, { recursive: true });
      profileDirs.set(`${env.id}|${cohort}`, profileDir);
    }
  }

  let rawSeq = 0;
  const writeRaw = (kind, payload) => {
    rawSeq += 1;
    const name = `${String(rawSeq).padStart(4, '0')}-${kind}.json`;
    const fullPath = join(outDir, 'raw', name);
    const data = { kind, at: new Date().toISOString(), ...payload };
    writeFileSync(fullPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
    return { path: `raw/${name}`, sha256: sha256File(fullPath), data };
  };

  const collectedPrecache = [];
  const collectedSamples = [];
  const collectedRestarts = [];
  const collectedCacheLoss = [];
  const collectedCheckpoints = [];
  const cohortLost = new Map(envs.map((env) => [env.id, { primary: false, backup: false }]));

  let serverHandle = options.server ?? null;
  const ownsServer = !serverHandle;
  const handles = new Map(); // 관찰 중 살아 있는 브라우저(환경|코호트)
  try {
    if (!serverHandle) {
      serverHandle = await createGitPublishedServer({
        repo: policy.gitRepo,
        ref: versions[initialVersion].ref,
        port,
        host,
        maxAgeSeconds: Number(serverConfig.maxAgeSeconds ?? policy.timing?.ttlSeconds ?? 600),
        overrides: options.serverOptions?.overrides ?? {},
        cacheControlOverrides: options.serverOptions?.cacheControlOverrides ?? {},
      });
    } else if (typeof serverHandle.setRef === 'function') {
      serverHandle.setRef(versions[initialVersion].ref);
    }

    // 사전 단계: 환경별 주·예비 영속 프로필 워밍 + 캐시 전용 재방문(HTML 무요청) 근거.
    const warmCohort = async (env, cohort) => {
      const profileDir = profileDirs.get(`${env.id}|${cohort}`);
      const warmHandle = await launchPersistent(profileDir, env);
      let warmVisit;
      try {
        warmVisit = await visitPage(warmHandle.context, { baseURL, server: serverHandle });
      } finally {
        await closePersistent(warmHandle);
      }
      writeRaw('warm', {
        environment: env.id,
        cohort,
        profileDir,
        engine: env.engine ?? 'chromium',
        viewport: env.viewport,
        document: warmVisit.document,
        documentRequestedFromServer: warmVisit.documentRequestedFromServer,
        responses: warmVisit.responses,
        facts: warmVisit.facts,
        consoleErrors: warmVisit.consoleErrors,
        serverRequests: warmVisit.serverRequests,
      });

      const checkHandle = await launchPersistent(profileDir, env);
      let checkVisit;
      try {
        checkVisit = await visitPage(checkHandle.context, { baseURL, server: serverHandle });
      } finally {
        await closePersistent(checkHandle);
      }
      const serverDocumentRequests = checkVisit.serverRequests
        .filter((entry) => entry.path === '/' || entry.path === '/index.html').length;
      const cacheOnly = {
        documentRequestedFromServer: checkVisit.documentRequestedFromServer,
        documentServedFromCache: checkVisit.documentRequestedFromServer === false,
        serverDocumentRequests,
        serverRequests: checkVisit.serverRequests,
      };
      const { data } = writeRaw('precache', {
        environment: env.id,
        cohort,
        profileDir,
        cacheOnly,
        document: checkVisit.document,
        facts: checkVisit.facts,
        consoleErrors: checkVisit.consoleErrors,
      });
      collectedPrecache.push(data);
      return { profileDir, cacheOnlyOk: cacheOnly.documentServedFromCache };
    };

    const warmStartMs = Date.now();
    for (const env of envs) await warmCohort(env, 'primary');
    const staggerMs = Math.max(0, Number(policy.cohorts?.startOffsetSeconds ?? 0) * 1000);
    const staggerRemaining = staggerMs - (Date.now() - warmStartMs);
    if (staggerRemaining > 0) await sleep(staggerRemaining);
    for (const env of envs) await warmCohort(env, 'backup');

    // 사전 캐시 근거가 실패한 코호트는 소실로 표시한다.
    for (const entry of collectedPrecache) {
      if (!entry.cacheOnly?.documentServedFromCache) {
        const lost = cohortLost.get(entry.environment);
        if (lost && (entry.cohort === 'primary' || entry.cohort === 'backup')) lost[entry.cohort] = true;
      }
    }

    const deployAtSeconds = Number(serverConfig.deployAtSeconds ?? 0);
    const publishAtMs = Date.now();
    const publishAt = new Date(publishAtMs).toISOString();
    const elapsedSeconds = () => (Date.now() - publishAtMs) / 1000;
    if (deployAtSeconds <= 0 && typeof serverHandle.setRef === 'function') {
      serverHandle.setRef(versions[deployVersion].ref);
    }

    const faults = policy.simulation?.faults ?? {};
    const cacheLossFaults = Array.isArray(faults.cacheLoss) ? faults.cacheLoss : [];
    const crashFaults = Array.isArray(faults.crashes) ? faults.crashes : [];

    // 관찰 시작 전 캐시 소실 주입(소유 임시 프로필만 비운다).
    for (const fault of cacheLossFaults) {
      if (fault.atSeconds !== undefined && Number(fault.atSeconds) > 0) continue;
      const key = `${fault.environment}|${fault.cohort}`;
      const profileDir = profileDirs.get(key);
      if (!profileDir) throw new Error(`cacheLoss target not found: ${key}`);
      const { cacheDir, removedEntries } = emptyOwnedProfileCache(profileDir, profilesRoot);
      const { data } = writeRaw('cache-loss', {
        environment: fault.environment,
        cohort: fault.cohort,
        profileDir,
        emptiedCachePath: cacheDir,
        removedEntries,
        validatedOwned: true,
        injectedAtSeconds: 0,
      });
      collectedCacheLoss.push(data);
      const lost = cohortLost.get(fault.environment);
      if (lost) lost[fault.cohort] = true;
    }

    const restarting = new Map(); // 진행 중인 감독 재시작
    const restartCounts = new Map();
    const abandoned = new Set(); // 재시작 한도를 넘겼거나 되살리지 못한 코호트

    // 서버 요청 기록을 방문별로 나누므로 방문은 한 번에 하나만 한다(감독과 일정이 겹칠 수 있다).
    let visitQueue = Promise.resolve();
    const visitWith = (handle) => {
      const visit = visitQueue.then(() => (handle
        ? visitPage(handle.context, { baseURL, server: serverHandle })
        : unobservedVisit(baseURL, 'browser unavailable: restart limit exceeded or relaunch failed')));
      visitQueue = visit.catch(() => {});
      return visit;
    };

    const openCohort = async (env, cohort) => {
      const key = `${env.id}|${cohort}`;
      const handle = await launchPersistent(profileDirs.get(key), env);
      handles.set(key, handle);
      handle.disconnected = new Promise((done) => {
        handle.browser.once('disconnected', () => done(Date.now()));
        if (!handle.browser.isConnected()) done(Date.now());
      });
      handle.disconnected.then((disconnectedAtMs) => {
        if (handle.closing) return;
        handles.delete(key);
        const run = superviseRestart(env, cohort, handle, disconnectedAtMs)
          .catch((error) => abandonCohort(env, cohort, `restart failed: ${error.message}`))
          .finally(() => {
            // 되살린 브라우저가 확인 도중 또 죽었으면 그 재시작이 이 자리를 이어받았다.
            if (restarting.get(key) === run) restarting.delete(key);
          });
        restarting.set(key, run);
      });
      return handle;
    };

    const ensureHandle = async (env, cohort) => {
      const key = `${env.id}|${cohort}`;
      while (restarting.has(key)) await restarting.get(key);
      if (abandoned.has(key)) return null;
      return handles.get(key) ?? openCohort(env, cohort);
    };

    const abandonCohort = (env, cohort, reason) => {
      const key = `${env.id}|${cohort}`;
      abandoned.add(key);
      cohortLost.get(env.id)[cohort] = true;
      const { data } = writeRaw('cache-loss', {
        environment: env.id,
        cohort,
        profileDir: profileDirs.get(key),
        reason,
        actualSeconds: elapsedSeconds(),
      });
      collectedCacheLoss.push(data);
    };

    // 감독: 브라우저가 어떤 이유로 죽었든 같은 프로필로 다시 띄우고 캐시가 남았는지 원자료로 남긴다(plan 운영 검증 2).
    const superviseRestart = async (env, cohort, dead, disconnectedAtMs) => {
      const key = `${env.id}|${cohort}`;
      const { event = null, ownership = null, killAtMs = null } = dead.injected ?? {};
      await closePersistent(dead);
      const attempt = (restartCounts.get(key) ?? 0) + 1;
      restartCounts.set(key, attempt);
      if (attempt > maxRestarts) {
        abandonCohort(env, cohort, `restart limit ${maxRestarts} exceeded`);
        return;
      }
      const handle = await openCohort(env, cohort);
      const restartedMs = Date.now();
      const detectionLatencySeconds = killAtMs === null ? null : (disconnectedAtMs - killAtMs) / 1000;
      const restartLatencySeconds = (restartedMs - (killAtMs ?? disconnectedAtMs)) / 1000;

      // 재시작 직후 캐시 보존 확인: 캐시 전용 재방문에서 HTML 서버 요청 0이어야 한다.
      const checkVisit = await visitWith(handle);
      const cacheOnlyHtmlRequests = checkVisit.serverRequests
        .filter((entry) => entry.path === '/' || entry.path === '/index.html').length;
      const actualSeconds = (restartedMs - publishAtMs) / 1000;
      const { data } = writeRaw('restart', {
        environment: env.id,
        cohort,
        profileDir: dead.profileDir,
        sameProfileDir: handle.profileDir === dead.profileDir,
        attempt,
        maxRestarts,
        injected: event !== null,
        scheduledSeconds: event?.atSeconds ?? null,
        scheduledAt: event ? new Date(publishAtMs + event.atSeconds * 1000).toISOString() : null,
        actualAt: new Date(restartedMs).toISOString(),
        actualSeconds,
        delaySeconds: event ? actualSeconds - event.atSeconds : null,
        delayToleranceSeconds: tolerance,
        triggeredAfterCheckpoint: event?.triggeredAfterCheckpoint ?? null,
        ownership,
        killAt: killAtMs === null ? null : new Date(killAtMs).toISOString(),
        disconnectedAt: new Date(disconnectedAtMs).toISOString(),
        detectionLatencySeconds,
        restartLatencySeconds,
        withinLimit: (detectionLatencySeconds ?? 0) <= restartLimit && restartLatencySeconds <= restartLimit,
        cachePreserved: {
          documentRequestedFromServer: checkVisit.documentRequestedFromServer,
          cacheOnlyHtmlRequests,
          serverRequests: checkVisit.serverRequests,
          document: checkVisit.document,
          facts: checkVisit.facts,
          consoleErrors: checkVisit.consoleErrors,
        },
      });
      collectedRestarts.push(data);
      // 보존을 증명하지 못하면 소실로 본다.
      if (checkVisit.documentRequestedFromServer !== false) cohortLost.get(env.id)[cohort] = true;
    };

    // 관찰 시작: 주 코호트 브라우저를 먼저 띄운다. 예비 코호트는 시작 30초 차이 이벤트로 띄운다.
    for (const env of envs) await ensureHandle(env, 'primary');

    const checkpointsSeconds = Array.isArray(policy.schedule?.checkpointsSeconds)
      ? [...policy.schedule.checkpointsSeconds].map(Number).sort((a, b) => a - b)
      : [0, 300, 600, 660];
    const samplePlan = Array.isArray(policy.schedule?.samples) ? policy.schedule.samples : [];
    const events = [];
    let order = 0;
    const addEvent = (event) => events.push({ ...event, order: order++ });

    if (deployAtSeconds > 0) {
      addEvent({ type: 'switch-version', atSeconds: deployAtSeconds, priority: -2 });
    }
    for (const env of envs) {
      const offset = Number(policy.cohorts?.startOffsetSeconds ?? 0);
      if (offset > 0) {
        addEvent({ type: 'launch', atSeconds: offset, priority: -1, environment: env, cohort: 'backup' });
      } else {
        addEvent({ type: 'launch', atSeconds: 0, priority: -1, environment: env, cohort: 'backup' });
      }
    }
    checkpointsSeconds.forEach((seconds, index) => {
      addEvent({ type: 'checkpoint', atSeconds: seconds, priority: 0, index });
    });
    for (const fault of crashFaults) {
      let atSeconds;
      let triggeredAfterCheckpoint = null;
      if (fault.afterCheckpointSeconds !== undefined) {
        const base = Number(fault.afterCheckpointSeconds);
        atSeconds = base + Number(fault.offsetSeconds ?? 0);
        triggeredAfterCheckpoint = checkpointsSeconds.indexOf(base);
        if (triggeredAfterCheckpoint < 0) {
          triggeredAfterCheckpoint = checkpointsSeconds.filter((value) => value <= base).length - 1;
        }
      } else {
        atSeconds = Number(fault.atSeconds ?? 0);
      }
      addEvent({
        type: 'crash',
        atSeconds,
        priority: 1,
        environmentId: fault.environment,
        cohort: fault.cohort,
        fault,
        triggeredAfterCheckpoint,
      });
    }
    for (const fault of cacheLossFaults) {
      if (fault.atSeconds === undefined || Number(fault.atSeconds) <= 0) continue;
      addEvent({
        type: 'cache-loss',
        atSeconds: Number(fault.atSeconds),
        priority: 1,
        environmentId: fault.environment,
        cohort: fault.cohort,
      });
    }
    for (const entry of samplePlan) {
      for (const env of envs) {
        addEvent({
          type: 'sample',
          atSeconds: Number(entry.atSeconds),
          priority: 2,
          environment: env,
          cohort: entry.cohort ?? 'primary',
          stage: entry.stage ?? 'preExpiry',
        });
      }
    }
    events.sort((a, b) => a.atSeconds - b.atSeconds || a.priority - b.priority || a.order - b.order);

    let previousCheckpointHash = null;

    // 고장 주입은 프로세스만 죽인다. 감지·재시작·캐시 확인은 예고 없는 종료와 똑같이 감독이 맡는다.
    const performCrash = async (event) => {
      const env = envs.find((item) => item.id === event.environmentId);
      if (!env) throw new Error(`crash target environment not found: ${event.environmentId}`);
      const key = `${env.id}|${event.cohort}`;
      const handle = await ensureHandle(env, event.cohort);
      if (!handle) return; // 이미 한도를 넘겨 포기한 코호트다.
      const ownership = await verifyOwnedBrowser(handle, profilesRoot);
      const killAtMs = Date.now();
      handle.injected = { event, ownership, killAtMs };
      process.kill(ownership.pid, 'SIGKILL');
      const disconnectedAtMs = await Promise.race([handle.disconnected, sleep(5000).then(() => null)]);
      const actualSeconds = (killAtMs - publishAtMs) / 1000;
      const delaySeconds = actualSeconds - event.atSeconds;
      writeRaw('crash', {
        environment: env.id,
        cohort: event.cohort,
        profileDir: handle.profileDir,
        scheduledSeconds: event.atSeconds,
        scheduledAt: new Date(publishAtMs + event.atSeconds * 1000).toISOString(),
        actualAt: new Date(killAtMs).toISOString(),
        actualSeconds,
        delaySeconds,
        delayToleranceSeconds: tolerance,
        delayed: Math.abs(delaySeconds) > tolerance,
        triggeredAfterCheckpoint: event.triggeredAfterCheckpoint,
        afterCheckpointSeconds: event.fault.afterCheckpointSeconds ?? null,
        ownership,
        killAt: new Date(killAtMs).toISOString(),
        disconnectedAt: disconnectedAtMs === null ? null : new Date(disconnectedAtMs).toISOString(),
        detectionLatencySeconds: disconnectedAtMs === null ? null : (disconnectedAtMs - killAtMs) / 1000,
      });
      await restarting.get(key);
    };

    const performMidRunCacheLoss = async (event) => {
      const env = envs.find((item) => item.id === event.environmentId);
      if (!env) throw new Error(`cache-loss target environment not found: ${event.environmentId}`);
      const key = `${env.id}|${event.cohort}`;
      const handle = handles.get(key);
      if (handle) {
        await closePersistent(handle);
        handles.delete(key);
      }
      const profileDir = profileDirs.get(key);
      const { cacheDir, removedEntries } = emptyOwnedProfileCache(profileDir, profilesRoot);
      const { data } = writeRaw('cache-loss', {
        environment: env.id,
        cohort: event.cohort,
        profileDir,
        emptiedCachePath: cacheDir,
        removedEntries,
        validatedOwned: true,
        injectedAtSeconds: event.atSeconds,
      });
      collectedCacheLoss.push(data);
      const lost = cohortLost.get(env.id);
      if (lost) lost[event.cohort] = true;
      await ensureHandle(env, event.cohort);
    };

    for (const event of events) {
      await waitUntil(publishAtMs + event.atSeconds * 1000);
      if (event.type === 'switch-version') {
        if (typeof serverHandle.setRef === 'function') serverHandle.setRef(versions[deployVersion].ref);
      } else if (event.type === 'launch') {
        await ensureHandle(event.environment, event.cohort);
      } else if (event.type === 'checkpoint') {
        const actualMs = Date.now();
        const actualSeconds = elapsedSeconds();
        const record = appendCheckpoint({
          evidenceDir: outDir,
          checkpointsPath,
          index: event.index,
          scheduledSeconds: event.atSeconds,
          scheduledAt: new Date(publishAtMs + event.atSeconds * 1000).toISOString(),
          actualAt: new Date(actualMs).toISOString(),
          actualSeconds,
          delaySeconds: actualSeconds - event.atSeconds,
          previousCheckpointHash,
        });
        previousCheckpointHash = record.checkpointHash;
        collectedCheckpoints.push(record);
      } else if (event.type === 'sample') {
        const env = event.environment;
        const handle = await ensureHandle(env, event.cohort);
        const scheduledAtMs = publishAtMs + event.atSeconds * 1000;
        const visit = await visitWith(handle);
        const actualMs = Date.now();
        const actualSeconds = elapsedSeconds();
        const delaySeconds = actualSeconds - event.atSeconds;
        const lostFlags = cohortLost.get(env.id) ?? { primary: false, backup: false };
        const preExpiryMiss = event.stage === 'preExpiry' && visit.documentRequestedFromServer === true;
        const cacheLost = Boolean(lostFlags[event.cohort]) || preExpiryMiss;
        const { data } = writeRaw('sample', {
          environment: env.id,
          cohort: event.cohort,
          stage: event.stage,
          profileDir: profileDirs.get(`${env.id}|${event.cohort}`),
          scheduledSeconds: event.atSeconds,
          scheduledAt: new Date(scheduledAtMs).toISOString(),
          actualAt: new Date(actualMs).toISOString(),
          actualSeconds,
          delaySeconds,
          delayToleranceSeconds: tolerance,
          delayed: Math.abs(delaySeconds) > tolerance,
          navigationError: visit.navigationError,
          navigationStatus: visit.navigationStatus,
          document: visit.document,
          documentRequestedFromServer: visit.documentRequestedFromServer,
          serverRequests: visit.serverRequests,
          responses: visit.responses,
          facts: visit.facts,
          consoleErrors: visit.consoleErrors,
          cacheLost,
        });
        collectedSamples.push(data);
      } else if (event.type === 'crash') {
        await performCrash(event);
      } else if (event.type === 'cache-loss') {
        await performMidRunCacheLoss(event);
      }
    }

    const durationSeconds = Number(policy.schedule?.durationSeconds ?? 720);
    await waitUntil(publishAtMs + durationSeconds * 1000);
    const endActualSeconds = elapsedSeconds();
    while (restarting.size > 0) await Promise.all(restarting.values());
    for (const handle of handles.values()) await closePersistent(handle);
    handles.clear();

    const envInputs = buildEnvironmentVerdictInputs({
      policy,
      environmentsSpec: envs,
      rawSamples: collectedSamples,
      rawRestarts: collectedRestarts,
      rawCacheLoss: collectedCacheLoss,
      rawPrecache: collectedPrecache,
    });
    const verdictResult = computeVerdict({
      policy,
      environments: envInputs,
      integrity: { tampered: false },
    });

    writeFileSync(
      join(outDir, 'server-requests.json'),
      `${JSON.stringify({ requests: serverHandle.requests }, null, 2)}\n`,
      'utf8',
    );
    const rawFiles = listRawFiles(outDir);
    const result = {
      implemented: true,
      status: 'completed',
      policyId: policy.policyId ?? null,
      policySha256,
      verdict: verdictResult.verdict,
      reasons: verdictResult.reasons,
      environments: verdictResult.environments,
      checkpoints: collectedCheckpoints,
      checkpointHashes: collectedCheckpoints.map((checkpoint) => checkpoint.checkpointHash),
      rawFiles,
      server: {
        url: serverHandle.url,
        host: serverHandle.host,
        port: serverHandle.port,
        initialVersion,
        deployVersion,
        deployAtSeconds,
      },
      publishAt,
      finishedAt: new Date().toISOString(),
      durationSeconds: endActualSeconds,
      profilesRoot,
      outDir,
    };
    writeFileSync(join(outDir, 'runner-result.json'), `${JSON.stringify(result, null, 2)}\n`, 'utf8');
    const manifestFiles = buildManifest({
      evidenceDir: outDir,
      extraPaths: ['server-requests.json', 'runner-result.json'],
    });
    writeFileSync(
      join(outDir, 'manifest.json'),
      `${JSON.stringify({ generatedAt: new Date().toISOString(), policySha256, files: manifestFiles }, null, 2)}\n`,
      'utf8',
    );
    return result;
  } finally {
    for (const handle of handles.values()) await closePersistent(handle);
    if (ownsServer && serverHandle) {
      try {
        await serverHandle.close();
      } catch {
        // 정리 실패는 원래 오류를 덮지 않는다.
      }
    }
    const resolvedProfilesRoot = resolve(profilesRoot);
    const resolvedTmp = resolve(tmpdir());
    const relToTmp = relative(resolvedTmp, resolvedProfilesRoot);
    if (!relToTmp.startsWith('..') && !isAbsolute(relToTmp) && resolvedProfilesRoot.includes(PROFILES_PREFIX)) {
      try {
        rmSync(resolvedProfilesRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      } catch {
        // 임시 프로필 정리 실패는 치명적이지 않다.
      }
    }
  }
}

function parseCliArgs(argv) {
  const args = { policy: null, out: null };
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (key === '--policy') args.policy = resolve(argv[++i]);
    else if (key === '--out') args.out = resolve(argv[++i]);
    else throw new Error(`unknown argument: ${key}`);
  }
  if (!args.policy || !args.out) throw new Error('--policy and --out are required');
  return args;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const args = parseCliArgs(process.argv.slice(2));
    const policy = JSON.parse(readFileSync(args.policy, 'utf8'));
    const result = await runPolicy(policy, { outDir: args.out, policyPath: args.policy });
    console.log(JSON.stringify({
      status: result.status,
      verdict: result.verdict,
      reasons: result.reasons,
      checkpoints: result.checkpoints.length,
      outDir: result.outDir,
    }, null, 2));
  } catch (error) {
    console.error(`ops-runner failed: ${error.stack ?? error.message}`);
    process.exitCode = 1;
  }
}
