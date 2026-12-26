import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  compareFactsToVersion,
  evaluateObservation,
  evaluateVerdict,
  runPolicy,
} from './runner.mjs';
import { verifyEvidence } from './verify.mjs';
import { buildEnvironmentVerdictInputs } from './verdict.mjs';
import { createFixtureGitRepo, createGitPublishedServer } from './fixtures-server.mjs';

// T017: ops-runner 고장 주입 시험.
// 실제 브라우저(Chromium)와 port 4180 로컬 Git 게시 바이트 서버만 사용한다.
// 시험 정책의 일정은 짧게 압축하지만 실제 시계·실제 프로세스 종료·실제 디스크 캐시를 쓴다.
// T019 예행은 같은 runner를 압축하지 않은 0·300·600·660초 정책으로 실행한다.

const TEST_DIR = fileURLToPath(new URL('.', import.meta.url));
const VERIFY_CLI = resolve(TEST_DIR, 'verify.mjs');
const EVIDENCE_ROOT = process.env.OPS_V3_EVIDENCE_DIR ? resolve(process.env.OPS_V3_EVIDENCE_DIR) : null;
const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const normalizePath = (value) => resolve(value).toLowerCase();

// T019 예행/증거 보존: OPS_V3_EVIDENCE_DIR가 있으면 그 아래에 시험별 작업 루트(픽스처 Git 저장소+증거)를
// 직접 만들어 정리하지 않는다. 정책의 gitRepo가 보존 위치를 가리키므로 나중에 verify.mjs로 재검증할 수 있다.
// 기본 실행에서는 OS 임시 폴더만 만들고 정리한다.
async function makeWorkRoot(label) {
  if (EVIDENCE_ROOT) {
    const root = join(EVIDENCE_ROOT, label);
    await mkdir(root, { recursive: true });
    return { root, persistent: true };
  }
  const root = await mkdtemp(join(tmpdir(), `ops-v3-${label}-`));
  return { root, persistent: false };
}

async function cleanupWorkRoot(root, persistent) {
  if (persistent) return;
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

const OLD_HTML = `<!doctype html>
<html lang="ko">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="theme-color" content="#071322">
  <meta name="description" content="테스트용 구판 소개 문구입니다.">
  <title>BlueSEO Test · Old</title>
  <link rel="icon" href="data:,">
  <link rel="stylesheet" href="./site.111111111111.css">
</head>
<body>
  <a class="skip-link" href="#main">본문으로 건너뛰기</a>
  <main id="main" tabindex="-1">
    <h1 id="hero-title" lang="en">BlueSEO</h1>
    <p class="hero-role" lang="en">AI-Native Developer</p>
    <p>구판 소개 문단입니다. 캐시된 기존 방문자를 모사합니다.</p>
    <nav aria-label="공개 링크">
      <ul>
        <li><a class="button button-primary" href="https://example.test/resume"><span lang="en">Resume</span><span class="sr-only"> (외부 사이트)</span><span aria-hidden="true" class="external-mark">↗</span></a></li>
        <li><a class="button button-secondary" href="https://example.test/github"><span lang="en">GitHub</span><span class="sr-only"> (외부 사이트)</span><span aria-hidden="true" class="external-mark">↗</span></a></li>
      </ul>
    </nav>
  </main>
  <footer><p>Old footer</p></footer>
</body>
</html>
`;

const CANDIDATE_HTML = `<!doctype html>
<html lang="ko" data-bg="running">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="theme-color" content="#071322">
  <meta name="description" content="테스트용 후보 소개 문구입니다.">
  <title>BlueSEO Test · Candidate</title>
  <link rel="icon" href="data:,">
  <link rel="stylesheet" href="./site.222222222222.css">
  <script src="./assets/v3/motion.333333333333.js" defer></script>
</head>
<body>
  <a class="skip-link" href="#main">본문으로 건너뛰기</a>
  <main id="main" tabindex="-1">
    <h1 id="hero-title" lang="en">BlueSEO</h1>
    <p class="hero-role" lang="en">AI-Native Developer</p>
    <p>후보 소개 문단입니다. 새 문구와 모션 조작을 포함합니다.</p>
    <button type="button" data-motion-control aria-pressed="false">모션 정지</button>
    <nav aria-label="공개 링크">
      <ul>
        <li><a class="button button-primary" href="https://example.test/resume"><span lang="en">Resume</span><span class="sr-only"> (외부 사이트)</span><span aria-hidden="true" class="external-mark">↗</span></a></li>
        <li><a class="button button-secondary" href="https://example.test/github"><span lang="en">GitHub</span><span class="sr-only"> (외부 사이트)</span><span aria-hidden="true" class="external-mark">↗</span></a></li>
      </ul>
    </nav>
  </main>
  <footer><p>Candidate footer</p></footer>
</body>
</html>
`;

// 문구만 바꾼 후보: body 문단 한 곳만 다르다.
const CANDIDATE_COPY_HTML = CANDIDATE_HTML.replace(
  '후보 소개 문단입니다. 새 문구와 모션 조작을 포함합니다.',
  '후보 소개 문단입니다. 문구만 바꾼 개정 후보입니다.',
);

const OLD_CSS = 'body { color: #111111; }\n';
const CANDIDATE_CSS = 'body { color: #123456; }\n';
const CANDIDATE_JS = 'window.__opsFixtureMotionLoaded = true;\n';

function fixtureVersions() {
  return [
    {
      id: 'old',
      message: 'fixture old version',
      files: {
        'docs/index.html': OLD_HTML,
        'docs/site.111111111111.css': OLD_CSS,
      },
    },
    {
      id: 'candidate',
      message: 'fixture candidate version',
      files: {
        'docs/index.html': CANDIDATE_HTML,
        'docs/site.222222222222.css': CANDIDATE_CSS,
        'docs/assets/v3/motion.333333333333.js': CANDIDATE_JS,
      },
    },
    {
      id: 'candidate-copy',
      message: 'fixture candidate copy change',
      files: {
        'docs/index.html': CANDIDATE_COPY_HTML,
      },
    },
  ];
}

const ENVS = [
  {
    id: 'chromium-1440x900',
    engine: 'chromium',
    viewport: { width: 1440, height: 900 },
    isMobile: false,
    hasTouch: false,
    deviceScaleFactor: 1,
    expectedDataBg: 'running',
    allowedReasons: [],
  },
  {
    id: 'chromium-390x844',
    engine: 'chromium',
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 3,
    expectedDataBg: 'running',
    allowedReasons: [],
  },
];

function makePolicy({
  repo,
  commits,
  environments = ENVS,
  schedule,
  faults = {},
  versions,
  stages,
  requiredStages = ['preExpiry'],
  allowedWarnings = [],
  server = {},
  policyId = 'test-policy',
}) {
  return {
    policyVersion: 1,
    policyId,
    approvalState: 'simulated_unapproved',
    candidate: {
      sha: commits['candidate-copy'] ?? commits.candidate,
      buildTree: 'fixture-tree',
      r3Tree: 'fixture-r3',
      previousRelease: commits.old,
    },
    documentPath: 'docs/index.html',
    gitRepo: repo,
    versions: versions ?? { old: { ref: commits.old }, candidate: { ref: commits.candidate } },
    dataBgVersions: ['candidate'],
    stages: stages ?? {
      preExpiry: { allowedVersions: ['old', 'candidate'] },
      postExpiry: { allowedVersions: ['candidate'] },
    },
    environments,
    cohorts: { startOffsetSeconds: 0.2 },
    schedule,
    timing: { ttlSeconds: 600, delayToleranceSeconds: 30, restartDetectionSeconds: 10, maxRestarts: 3 },
    requiredStages,
    verdictRules: {
      allowedWarnings,
      stopConditions: [
        'dynamic_mismatch',
        'mixed_assets',
        'stale_document_after_expiry',
        'disallowed_data_bg',
        'restart_timeout',
        'console_error',
      ],
    },
    simulation: {
      server: {
        host: '127.0.0.1',
        port: 4180,
        maxAgeSeconds: 600,
        initialVersion: 'old',
        deployVersion: 'candidate',
        deployAtSeconds: 0,
        ...server,
      },
      faults: { crashes: faults.crashes ?? [], cacheLoss: faults.cacheLoss ?? [] },
    },
  };
}

async function readRawEvidence(outDir) {
  const rawDir = join(outDir, 'raw');
  const names = (await readdir(rawDir)).filter((name) => name.endsWith('.json')).sort();
  const files = [];
  for (const name of names) {
    const file = join(rawDir, name);
    const data = JSON.parse(await readFile(file, 'utf8'));
    files.push({ name, path: file, data });
  }
  return files;
}

function byKind(files, kind) {
  return files.filter((file) => file.data.kind === kind).map((file) => file.data);
}

function gitBlobSha(repo, ref, path) {
  const bytes = execFileSync('git', ['-C', repo, 'show', `${ref}:${path}`], { maxBuffer: 16 * 1024 * 1024 });
  return sha256(bytes);
}

function matrixSample(overrides = {}) {
  return {
    cohort: 'primary',
    stage: 'postExpiry',
    scheduledSeconds: 610,
    actualSeconds: 610.05,
    delaySeconds: 0.05,
    delayToleranceSeconds: 30,
    delayed: false,
    valid: true,
    cacheLost: false,
    documentVersion: 'candidate',
    documentSha256: 'a'.repeat(64),
    stageAllowed: true,
    stageReason: null,
    evaluation: { ok: true, domMismatches: [], assetMismatches: [], mismatches: [] },
    dataBg: 'running',
    dataBgReason: null,
    consoleErrors: [],
    ...overrides,
  };
}

function matrixEnv(overrides = {}) {
  return {
    id: 'chromium-1440x900',
    expectedDataBg: 'running',
    allowedReasons: [],
    requiredStages: ['postExpiry'],
    preCache: { primary: true, backup: true },
    cacheLost: { primary: false, backup: false },
    samples: [matrixSample()],
    restarts: [],
    ...overrides,
  };
}

function matrixPolicy(overrides = {}) {
  return {
    policyVersion: 1,
    policyId: 'matrix-policy',
    dataBgVersions: ['candidate'],
    timing: { ttlSeconds: 600, delayToleranceSeconds: 30, restartDetectionSeconds: 10, maxRestarts: 3 },
    verdictRules: {
      allowedWarnings: [
        'browser_restart_recovered',
        'backup_cohort_substitution',
        'cache_loss_recovered',
        'allowed_data_bg_reason',
      ],
      stopConditions: [
        'dynamic_mismatch',
        'mixed_assets',
        'stale_document_after_expiry',
        'disallowed_data_bg',
        'restart_timeout',
        'console_error',
      ],
    },
    environments: [{ id: 'chromium-1440x900', expectedDataBg: 'running', allowedReasons: [] }],
    ...overrides,
  };
}

test('(a) 관찰 연속성: 영속 프로필 코호트·사전 캐시·강제 종료 2회·감독 재시작·체크포인트 기록', async () => {
  const { root, persistent } = await makeWorkRoot('a-observation');
  const repoDir = join(root, 'fixture-repo');
  const outDir = join(root, 'evidence');
  try {
    const { commits } = createFixtureGitRepo({ dir: repoDir, versions: fixtureVersions() });
    const policy = makePolicy({
      repo: repoDir,
      commits,
      schedule: {
        durationSeconds: 4.0,
        checkpointsSeconds: [0, 0.8, 1.5, 2.0],
        samples: [
          { atSeconds: 0.25, stage: 'preExpiry', cohort: 'primary' },
          { atSeconds: 0.75, stage: 'preExpiry', cohort: 'backup' },
        ],
      },
      faults: {
        crashes: [
          { environment: 'chromium-1440x900', cohort: 'primary', atSeconds: 1.1 },
          { environment: 'chromium-390x844', cohort: 'primary', afterCheckpointSeconds: 2.0, offsetSeconds: 0.15 },
        ],
      },
      allowedWarnings: ['browser_restart_recovered'],
    });
    const result = await runPolicy(policy, { outDir });
    assert.equal(result.implemented, true, 'runner must be implemented (미구현 placeholder is Red)');
    assert.equal(result.status, 'completed', 'runner must complete the observation');
    assert.equal(result.verdict, 'warn', '복구된 강제 종료는 정책 허용 경고(warn)로 판정되어야 한다');
    assert.match(result.server.url, /^http:\/\/127\.0\.0\.1:4180$/);

    // 체크포인트: 원 일정·실제 시각·지연·해시 사슬
    assert.equal(result.checkpoints.length, 4, '0·0.8·1.5·2.0초 체크포인트 4개');
    const scheduledCheckpoints = [0, 0.8, 1.5, 2.0];
    result.checkpoints.forEach((checkpoint, index) => {
      assert.equal(checkpoint.index, index);
      assert.equal(checkpoint.scheduledSeconds, scheduledCheckpoints[index]);
      assert.ok(Number.isFinite(checkpoint.actualSeconds), 'actualSeconds 기록');
      assert.ok(Math.abs(checkpoint.actualSeconds - checkpoint.scheduledSeconds) < 30, '일정 대비 실제 시각');
      assert.ok(Number.isFinite(checkpoint.delaySeconds), 'delaySeconds 기록');
      assert.ok(Math.abs(checkpoint.delaySeconds) <= 30, '지연 허용폭 ±30초');
      assert.ok(!Number.isNaN(Date.parse(checkpoint.actualAt)), 'actualAt ISO 시각');
      assert.equal(checkpoint.previousCheckpointHash, index === 0 ? null : result.checkpoints[index - 1].checkpointHash);
      assert.match(checkpoint.checkpointHash, /^[0-9a-f]{64}$/);
    });

    const raw = await readRawEvidence(outDir);
    const precache = byKind(raw, 'precache');
    assert.equal(precache.length, 4, '환경 2개 × 주·예비 코호트 2개 사전 캐시 근거');
    for (const entry of precache) {
      assert.equal(entry.cacheOnly.documentRequestedFromServer, false, '사전 캐시 전용 재방문 HTML 무요청');
      assert.equal(entry.cacheOnly.documentServedFromCache, true);
      assert.equal(entry.cacheOnly.serverDocumentRequests, 0);
    }

    const samples = byKind(raw, 'sample');
    assert.equal(samples.length, 4, '환경 2개 × 주·예비 코호트 2개 표본');
    const oldDocSha = gitBlobSha(repoDir, commits.old, 'docs/index.html');
    for (const env of ENVS) {
      for (const cohort of ['primary', 'backup']) {
        const sample = samples.find((item) => item.environment === env.id && item.cohort === cohort && item.stage === 'preExpiry');
        assert.ok(sample, `${env.id} ${cohort} preExpiry 표본 존재`);
        assert.equal(sample.document.sha256, oldDocSha, '캐시된 구판 HTML 해시');
        assert.equal(sample.documentRequestedFromServer, false, '캐시 전용 방문은 서버 HTML 무요청');
        assert.equal(sample.facts.title, 'BlueSEO Test · Old');
        assert.equal(sample.facts.controls.length, 0);
        assert.equal(sample.facts.dataBg, null);
        assert.ok(Math.abs(sample.delaySeconds) <= 30, '표본 지연 허용폭');
        assert.equal(sample.delayed, false);
      }
    }

    const crashes = byKind(raw, 'crash');
    const restarts = byKind(raw, 'restart');
    assert.equal(crashes.length, 2, '브라우저 강제 종료 2회');
    assert.equal(restarts.length, 2, '감독 재시작 2회');
    for (const restart of restarts) {
      assert.equal(restart.ownership.verified, true, '소유 PID·프로필 경로 검증');
      assert.notEqual(restart.ownership.pid, process.pid);
      assert.equal(normalizePath(restart.ownership.commandLineUserDataDir), normalizePath(restart.profileDir));
      assert.equal(restart.sameProfileDir, true, '같은 프로필로 재시작');
      assert.ok(restart.detectionLatencySeconds <= 10, '10초 안에 종료 감지');
      assert.ok(restart.restartLatencySeconds <= 10, '10초 안에 재시작');
      assert.equal(restart.cachePreserved.documentRequestedFromServer, false, '재시작 직후 캐시 보존');
      assert.equal(restart.cachePreserved.cacheOnlyHtmlRequests, 0);
      assert.ok(Number.isFinite(restart.scheduledSeconds), '강제 종료 예정 시각 기록');
      assert.ok(Number.isFinite(restart.actualSeconds), '강제 종료 실제 시각 기록');
    }
    const lateCrash = crashes.find((entry) => entry.triggeredAfterCheckpoint === 3);
    assert.ok(lateCrash, '마지막(660초 상당) 체크포인트 이후 강제 종료 1회');
    assert.ok(lateCrash.actualSeconds >= result.checkpoints[3].actualSeconds, '체크포인트 기록 뒤 강제 종료');

    const verified = await verifyEvidence(outDir);
    assert.equal(verified.implemented, true, 'verify must be implemented');
    assert.equal(verified.tamper, null);
    assert.equal(verified.checkpointsVerified, true);
    assert.equal(verified.matchesRunner, true, '독립 재계산이 실행기 결과와 일치');
    assert.equal(verified.verdict, result.verdict);
  } finally {
    await cleanupWorkRoot(root, persistent);
  }
});

test('(a2) 캐시 소실 주입: 소실 코호트는 예비로만 대체되고 둘 다 소실된 환경은 unknown', async () => {
  const { root, persistent } = await makeWorkRoot('a2-cache-loss');
  const repoDir = join(root, 'fixture-repo');
  const outDir = join(root, 'evidence');
  try {
    const { commits } = createFixtureGitRepo({ dir: repoDir, versions: fixtureVersions() });
    const policy = makePolicy({
      repo: repoDir,
      commits,
      schedule: {
        durationSeconds: 2.0,
        checkpointsSeconds: [0, 0.8],
        samples: [
          { atSeconds: 0.3, stage: 'preExpiry', cohort: 'primary' },
          { atSeconds: 0.65, stage: 'preExpiry', cohort: 'backup' },
        ],
      },
      faults: {
        cacheLoss: [
          { environment: 'chromium-1440x900', cohort: 'primary' },
          { environment: 'chromium-390x844', cohort: 'primary' },
          { environment: 'chromium-390x844', cohort: 'backup' },
        ],
      },
      allowedWarnings: ['backup_cohort_substitution', 'cache_loss_recovered'],
    });
    const result = await runPolicy(policy, { outDir });
    assert.equal(result.implemented, true, 'runner must be implemented');
    assert.equal(result.status, 'completed');
    assert.equal(result.verdict, 'unknown', '둘 다 소실된 환경이 있어 전체 판정 unknown');

    const env1 = result.environments.find((env) => env.id === 'chromium-1440x900');
    const env2 = result.environments.find((env) => env.id === 'chromium-390x844');
    assert.equal(env1.status, 'warn', '주 코호트 소실 → 예비 코호트로만 대체(warn)');
    assert.equal(env2.status, 'unknown', '주·예비 둘 다 소실 → unknown');
    assert.ok(env1.reasons.includes('cache_loss_recovered') || env1.reasons.includes('backup_cohort_substitution'));
    assert.ok(env2.reasons.includes('missing_required_evidence'));

    const raw = await readRawEvidence(outDir);
    const cacheLoss = byKind(raw, 'cache-loss');
    assert.equal(cacheLoss.length, 3);
    for (const entry of cacheLoss) {
      assert.equal(entry.validatedOwned, true, '임시 소유 프로필 경로 검증');
      assert.equal(normalizePath(entry.emptiedCachePath), normalizePath(join(entry.profileDir, 'Default', 'Cache')));
    }
    const samples = byKind(raw, 'sample');
    const env1Primary = samples.find((s) => s.environment === 'chromium-1440x900' && s.cohort === 'primary');
    const env1Backup = samples.find((s) => s.environment === 'chromium-1440x900' && s.cohort === 'backup');
    const env2Samples = samples.filter((s) => s.environment === 'chromium-390x844');
    assert.equal(env1Primary.cacheLost, true);
    assert.equal(env1Primary.documentRequestedFromServer, true, '캐시 소실 코호트는 서버에서 HTML 요청');
    assert.equal(env1Backup.cacheLost, false);
    assert.equal(env1Backup.documentRequestedFromServer, false, '예비 코호트는 캐시에서 제공');
    assert.equal(env2Samples.length, 2);
    for (const sample of env2Samples) {
      assert.equal(sample.cacheLost, true);
      assert.equal(sample.documentRequestedFromServer, true);
    }

    const verified = await verifyEvidence(outDir);
    assert.equal(verified.implemented, true);
    assert.equal(verified.tamper, null);
    assert.equal(verified.verdict, 'unknown');
    assert.equal(verified.matchesRunner, true);
  } finally {
    await cleanupWorkRoot(root, persistent);
  }
});

test('(a3) 강제 종료 뒤 캐시가 남은 코호트의 이후 표본은 소실로 기록하지 않는다', async () => {
  const { root, persistent } = await makeWorkRoot('a3-restart-keeps-cache');
  const repoDir = join(root, 'fixture-repo');
  const outDir = join(root, 'evidence');
  try {
    const { commits } = createFixtureGitRepo({ dir: repoDir, versions: fixtureVersions() });
    const policy = makePolicy({
      repo: repoDir,
      commits,
      environments: [ENVS[0]],
      schedule: {
        durationSeconds: 2.5,
        checkpointsSeconds: [0],
        samples: [{ atSeconds: 1.5, stage: 'preExpiry', cohort: 'primary' }],
      },
      faults: { crashes: [{ environment: 'chromium-1440x900', cohort: 'primary', atSeconds: 0.3 }] },
      allowedWarnings: ['browser_restart_recovered'],
    });
    const result = await runPolicy(policy, { outDir });
    assert.equal(result.verdict, 'warn', '복구된 강제 종료만 있는 관찰');

    const raw = await readRawEvidence(outDir);
    const [restart] = byKind(raw, 'restart');
    const [sample] = byKind(raw, 'sample');
    assert.equal(restart.cachePreserved.documentRequestedFromServer, false, '재시작 직후 캐시 보존');
    assert.ok(sample.actualSeconds > restart.actualSeconds, '재시작 뒤 표본');
    assert.equal(sample.documentRequestedFromServer, false, '재시작 뒤에도 캐시에서 제공');
    assert.equal(sample.cacheLost, false, '남아 있는 캐시를 소실로 기록하지 않는다');
  } finally {
    await cleanupWorkRoot(root, persistent);
  }
});

test('(a4) 감독은 정책 한도까지만 되살리고, 넘으면 그 코호트를 소실로 남긴 채 관찰을 끝까지 잇는다', async () => {
  const { root, persistent } = await makeWorkRoot('a4-restart-limit');
  const repoDir = join(root, 'fixture-repo');
  const outDir = join(root, 'evidence');
  try {
    const { commits } = createFixtureGitRepo({ dir: repoDir, versions: fixtureVersions() });
    const policy = makePolicy({
      repo: repoDir,
      commits,
      environments: [ENVS[0]],
      schedule: {
        durationSeconds: 4.5,
        checkpointsSeconds: [0],
        samples: [
          { atSeconds: 3.5, stage: 'preExpiry', cohort: 'primary' },
          { atSeconds: 3.8, stage: 'preExpiry', cohort: 'backup' },
        ],
      },
      faults: {
        crashes: [0.3, 2.5].map((atSeconds) => ({ environment: 'chromium-1440x900', cohort: 'primary', atSeconds })),
      },
      allowedWarnings: ['browser_restart_recovered', 'cache_loss_recovered'],
    });
    policy.timing.maxRestarts = 1;
    const result = await runPolicy(policy, { outDir });
    assert.equal(result.status, 'completed', '코호트 하나를 잃어도 관찰은 끝까지 간다');

    const raw = await readRawEvidence(outDir);
    assert.equal(byKind(raw, 'crash').length, 2);
    assert.equal(byKind(raw, 'restart').length, 1, '한도 1회까지만 재시작');
    const [loss] = byKind(raw, 'cache-loss');
    assert.match(loss?.reason ?? '', /restart limit 1 exceeded/, '포기한 이유를 원자료로 남긴다');
    const primary = byKind(raw, 'sample').find((item) => item.cohort === 'primary');
    assert.match(primary.navigationError, /browser unavailable/, '되살리지 못한 코호트의 표본은 관찰하지 못한 것으로 남긴다');
    assert.equal(primary.documentRequestedFromServer, null, '모르는 값을 캐시 제공으로 적지 않는다');
    assert.equal(primary.cacheLost, true);

    assert.equal(result.verdict, 'warn', '예비 코호트로 대체');
    assert.deepEqual([...result.reasons].sort(), ['browser_restart_recovered', 'cache_loss_recovered']);
    const verified = await verifyEvidence(outDir);
    assert.equal(verified.matchesRunner, true, '독립 재계산이 실행기 결과와 일치');
  } finally {
    await cleanupWorkRoot(root, persistent);
  }
});

test('(a5) 재시작 뒤 확인 방문이 실패하면 캐시 보존으로 적지 않는다', async () => {
  const { root, persistent } = await makeWorkRoot('a5-unproven-cache');
  const repoDir = join(root, 'fixture-repo');
  const outDir = join(root, 'evidence');
  const { commits } = createFixtureGitRepo({ dir: repoDir, versions: fixtureVersions() });
  const server = await createGitPublishedServer({ repo: repoDir, ref: commits.old, port: 4180 });
  let watch = null;
  try {
    // 캐시를 비운 코호트가 죽은 뒤 서버까지 끊겨, 재시작 확인 방문이 문서를 받을 곳이 없다.
    const policy = makePolicy({
      repo: repoDir,
      commits,
      environments: [ENVS[0]],
      schedule: { durationSeconds: 3, checkpointsSeconds: [0], samples: [] },
      faults: {
        cacheLoss: [{ environment: 'chromium-1440x900', cohort: 'primary' }],
        crashes: [{ environment: 'chromium-1440x900', cohort: 'primary', atSeconds: 1 }],
      },
      allowedWarnings: ['cache_loss_recovered'],
    });
    const closed = new Promise((done) => {
      watch = setInterval(async () => {
        const names = await readdir(join(outDir, 'raw')).catch(() => []);
        if (!names.some((name) => name.endsWith('-cache-loss.json'))) return;
        clearInterval(watch);
        done(server.close());
      }, 20);
    });
    await runPolicy(policy, { outDir, server });
    await closed;
    const [restart] = byKind(await readRawEvidence(outDir), 'restart');
    assert.equal(restart.cachePreserved.document, null, '확인 방문이 문서를 받지 못했다');
    assert.equal(restart.cachePreserved.documentRequestedFromServer, null, '증명하지 못한 것을 보존으로 적지 않는다');
  } finally {
    clearInterval(watch);
    await server.close().catch(() => {});
    await cleanupWorkRoot(root, persistent);
  }
});

test('(b) 체크포인트 해시 사슬 1바이트 변조 탐지와 verify.mjs 독립 재계산 일치', async () => {
  const { root, persistent } = await makeWorkRoot('b-checkpoint-tamper');
  const repoDir = join(root, 'fixture-repo');
  const outDir = join(root, 'evidence');
  const tamperedDir = join(root, 'evidence-tampered-checkpoint');
  const tamperedRawDir = join(root, 'evidence-tampered-raw');
  const withoutManifestDir = join(root, 'evidence-without-manifest');
  try {
    const { commits } = createFixtureGitRepo({ dir: repoDir, versions: fixtureVersions() });
    const policy = makePolicy({
      repo: repoDir,
      commits,
      environments: [ENVS[0]],
      schedule: {
        durationSeconds: 1.5,
        checkpointsSeconds: [0, 0.5, 1.0],
        samples: [
          { atSeconds: 0.15, stage: 'preExpiry', cohort: 'primary' },
          { atSeconds: 0.4, stage: 'preExpiry', cohort: 'backup' },
        ],
      },
      allowedWarnings: [],
    });
    const result = await runPolicy(policy, { outDir });
    assert.equal(result.implemented, true, 'runner must be implemented');
    assert.equal(result.status, 'completed');
    assert.equal(result.verdict, 'pass', '고장 없는 정상 캐시 관찰은 pass');

    const verified = await verifyEvidence(outDir);
    assert.equal(verified.implemented, true, 'verify must be implemented');
    assert.equal(verified.tamper, null);
    assert.equal(verified.verdict, 'pass');
    assert.equal(verified.matchesRunner, true);
    assert.equal(verified.checkpointsVerified, true);

    const cli = spawnSync(process.execPath, [VERIFY_CLI, outDir], { encoding: 'utf8' });
    assert.equal(cli.status, 0, `verify CLI exit 0 (stderr=${cli.stderr})`);
    const cliOutput = JSON.parse(cli.stdout);
    assert.equal(cliOutput.verdict, 'pass');
    assert.equal(cliOutput.matchesRunner, true);

    // 체크포인트 2번째 줄의 checkpointHash 한 바이트 변조
    await cp(outDir, tamperedDir, { recursive: true });
    const checkpointPath = join(tamperedDir, 'checkpoints.jsonl');
    const lines = (await readFile(checkpointPath, 'utf8')).split('\n').filter(Boolean);
    assert.equal(lines.length, 3);
    const parsed = JSON.parse(lines[1]);
    const originalHash = parsed.checkpointHash;
    const flipped = `${originalHash[0] === '0' ? '1' : '0'}${originalHash.slice(1)}`;
    parsed.checkpointHash = flipped;
    lines[1] = JSON.stringify(parsed);
    await writeFile(checkpointPath, `${lines.join('\n')}\n`, 'utf8');

    const tampered = await verifyEvidence(tamperedDir);
    assert.equal(tampered.tamper?.detected, true, '변조 감지');
    assert.equal(tampered.tamper.line, 2, '변조 위치: checkpoints.jsonl 2번째 줄');
    assert.equal(tampered.tamper.field, 'checkpointHash');
    assert.equal(tampered.verdict, 'unknown', '변조된 증거 판정 unknown');
    assert.equal(tampered.matchesRunner, false);
    const tamperedCli = spawnSync(process.execPath, [VERIFY_CLI, tamperedDir], { encoding: 'utf8' });
    assert.equal(tamperedCli.status, 2, '변조/unknown verify CLI exit 2');
    const tamperedOutput = JSON.parse(tamperedCli.stdout);
    assert.equal(tamperedOutput.verdict, 'unknown');
    assert.equal(tamperedOutput.tamper.detected, true);
    assert.equal(tamperedOutput.tamper.line, 2);

    // 원자료 1바이트 변조도 사슬 검증에서 위치 보고
    await cp(outDir, tamperedRawDir, { recursive: true });
    const rawNames = (await readdir(join(tamperedRawDir, 'raw'))).filter((name) => name.endsWith('.json')).sort();
    const targetRaw = join(tamperedRawDir, 'raw', rawNames[0]);
    const rawText = await readFile(targetRaw, 'utf8');
    await writeFile(targetRaw, `${rawText} `, 'utf8');
    const rawTampered = await verifyEvidence(tamperedRawDir);
    assert.equal(rawTampered.tamper?.detected, true, '원자료 변조 감지');
    assert.ok(rawTampered.tamper.path?.startsWith('raw/'), '변조 원자료 경로 보고');
    assert.equal(rawTampered.verdict, 'unknown');

    // 마지막 체크포인트 뒤의 원자료는 매니페스트만 지킨다. 매니페스트가 없으면 통과로 볼 수 없다.
    await cp(outDir, withoutManifestDir, { recursive: true });
    await rm(join(withoutManifestDir, 'manifest.json'));
    const withoutManifest = await verifyEvidence(withoutManifestDir);
    assert.equal(withoutManifest.verdict, 'unknown', '매니페스트 누락은 증거 누락');
    assert.equal(withoutManifest.ok, false);
    assert.equal(withoutManifest.tamper?.field, 'manifest', '누락 위치 보고');
  } finally {
    await cleanupWorkRoot(root, persistent);
  }
});

test('(c) 동적 대조: 정상 캐시 오탐 0·혼합 자산 검출·만료 후 구판 잔존 검출·문구 변경 커밋 추종', async () => {
  const { root, persistent } = await makeWorkRoot('c-dynamic-comparison');
  const repoDir = join(root, 'fixture-repo');
  const outCandidate = join(root, 'evidence-candidate-copy');
  const outNormal = join(root, 'evidence-old-normal');
  const outMixed = join(root, 'evidence-mixed-assets');
  try {
    const { commits } = createFixtureGitRepo({ dir: repoDir, versions: fixtureVersions() });

    // c1: 문구만 바꾼 후보 커밋을 후보 판본으로 지정 → 기대값이 커밋을 따라가 오탐 0
    const candidatePolicy = makePolicy({
      repo: repoDir,
      commits,
      environments: [ENVS[0]],
      versions: {
        old: { ref: commits.old },
        candidate: { ref: commits['candidate-copy'] },
      },
      server: { initialVersion: 'candidate', deployVersion: 'candidate' },
      schedule: {
        durationSeconds: 1.4,
        checkpointsSeconds: [0, 0.6],
        samples: [
          { atSeconds: 0.2, stage: 'preExpiry', cohort: 'primary' },
          { atSeconds: 0.45, stage: 'preExpiry', cohort: 'backup' },
        ],
      },
      allowedWarnings: [],
    });
    const candidateResult = await runPolicy(candidatePolicy, { outDir: outCandidate });
    assert.equal(candidateResult.implemented, true, 'runner must be implemented');
    assert.equal(candidateResult.status, 'completed');
    assert.equal(candidateResult.verdict, 'pass', '문구만 바꾼 후보도 blob에서 기대값 파생 → 오탐 0');
    const candidateRaw = await readRawEvidence(outCandidate);
    const candidateSample = byKind(candidateRaw, 'sample').find((s) => s.cohort === 'primary');
    assert.equal(candidateSample.document.sha256, gitBlobSha(repoDir, commits['candidate-copy'], 'docs/index.html'));
    assert.equal(candidateSample.facts.title, 'BlueSEO Test · Candidate');
    assert.equal(candidateSample.facts.dataBg, 'running');
    assert.equal(candidateSample.facts.controls.length, 1);
    assert.equal(candidateSample.facts.controls[0].text, '모션 정지');
    const sameEval = evaluateObservation(candidatePolicy, candidateSample);
    assert.equal(sameEval.implemented, true, 'evaluateObservation must be implemented');
    assert.equal(sameEval.ok, true);
    assert.equal(sameEval.observedVersion, 'candidate');
    assert.equal(sameEval.domMismatches.length, 0);
    assert.equal(sameEval.assetMismatches.length, 0);

    const sameCommit = compareFactsToVersion(candidatePolicy, 'candidate', candidateSample.facts);
    assert.equal(sameCommit.implemented, true);
    assert.equal(sameCommit.mismatches.length, 0, '같은 커밋 기대값 → 불일치 0');

    const previousPolicy = {
      ...candidatePolicy,
      versions: { old: { ref: commits.old }, candidate: { ref: commits.candidate } },
    };
    const copyMismatch = compareFactsToVersion(previousPolicy, 'candidate', candidateSample.facts);
    assert.equal(copyMismatch.mismatches.length, 1, '이전 커밋 기대값과 대조 시 실제 문구 불일치 1건');
    assert.equal(copyMismatch.mismatches[0].field, 'bodyText');
    assert.match(copyMismatch.mismatches[0].expected, /새 문구와 모션 조작/);
    assert.match(copyMismatch.mismatches[0].actual, /문구만 바꾼 개정 후보/);

    // c2: 정상 구판 캐시 방문(구판 허용 단계) 오탐 0
    const oldPolicy = makePolicy({
      repo: repoDir,
      commits,
      environments: [ENVS[0]],
      schedule: {
        durationSeconds: 1.4,
        checkpointsSeconds: [0, 0.6],
        samples: [
          { atSeconds: 0.2, stage: 'preExpiry', cohort: 'primary' },
          { atSeconds: 0.45, stage: 'preExpiry', cohort: 'backup' },
        ],
      },
      allowedWarnings: [],
    });
    const normalResult = await runPolicy(oldPolicy, { outDir: outNormal });
    assert.equal(normalResult.status, 'completed');
    assert.equal(normalResult.verdict, 'pass', '구판 허용 단계의 정상 캐시 방문 오탐 0');
    const normalRaw = await readRawEvidence(outNormal);
    const oldSample = byKind(normalRaw, 'sample').find((s) => s.cohort === 'primary');
    assert.equal(oldSample.document.sha256, gitBlobSha(repoDir, commits.old, 'docs/index.html'));
    const oldEval = evaluateObservation(oldPolicy, oldSample);
    assert.equal(oldEval.ok, true);
    assert.equal(oldEval.observedVersion, 'old');
    assert.equal(oldEval.mismatches.length, 0);

    // c3: 혼합 자산(구 HTML + 신 자산 바이트) 검출
    const mixedResult = await runPolicy(oldPolicy, {
      outDir: outMixed,
      serverOptions: {
        overrides: { '/site.111111111111.css': CANDIDATE_CSS },
        cacheControlOverrides: { '/site.111111111111.css': 'no-store' },
      },
    });
    assert.equal(mixedResult.status, 'completed');
    assert.equal(mixedResult.verdict, 'fail', '혼합 자산은 검출되어 fail');
    const mixedEnv = mixedResult.environments[0];
    assert.equal(mixedEnv.status, 'fail');
    assert.ok(mixedEnv.reasons.includes('mixed_assets'), `혼합 자산 사유: ${JSON.stringify(mixedEnv.reasons)}`);
    const mixedRaw = await readRawEvidence(outMixed);
    const mixedSample = byKind(mixedRaw, 'sample').find((s) => s.cohort === 'primary');
    const mixedEval = evaluateObservation(oldPolicy, mixedSample);
    assert.equal(mixedEval.domMismatches.length, 0, 'DOM 사실은 구판 그대로');
    assert.ok(mixedEval.assetMismatches.some((m) => m.field === 'assets.content'), '자산 내용 해시 불일치');
    assert.equal(mixedEval.ok, false);

    // c4: 만료 후 구판 잔존 검출 (postExpiry 단계는 후보만 허용)
    const staleEval = evaluateObservation(oldPolicy, { ...oldSample, stage: 'postExpiry' });
    assert.equal(staleEval.stageAllowed, false);
    assert.equal(staleEval.stageReason, 'stale_document_after_expiry');
    assert.equal(staleEval.observedVersion, 'old');
    const staleVerdict = evaluateVerdict({
      policy: oldPolicy,
      environments: [
        matrixEnv({
          id: 'chromium-1440x900',
          samples: [
            matrixSample({
              stage: 'postExpiry',
              documentVersion: staleEval.observedVersion,
              stageAllowed: staleEval.stageAllowed,
              stageReason: staleEval.stageReason,
              evaluation: staleEval,
            }),
          ],
        }),
      ],
      integrity: { tampered: false },
    });
    assert.equal(staleVerdict.implemented, true, 'evaluateVerdict must be implemented');
    assert.equal(staleVerdict.verdict, 'fail');
    assert.ok(staleVerdict.reasons.includes('stale_document_after_expiry'));
  } finally {
    await cleanupWorkRoot(root, persistent);
  }
});

test('(d) 판정기: 원자료 조합별 pass/warn/unknown/fail 표와 data-bg 기대 상태·허용 사유', () => {
  const P = matrixPolicy();
  const evalOne = (env, policy = P, integrity = { tampered: false }) =>
    evaluateVerdict({ policy, environments: [env], integrity });

  const pass = evalOne(matrixEnv());
  assert.equal(pass.implemented, true, 'evaluateVerdict must be implemented');
  assert.equal(pass.verdict, 'pass');
  assert.equal(pass.environments[0].status, 'pass');

  const allowedReason = evalOne(matrixEnv({
    allowedReasons: ['low-end'],
    samples: [matrixSample({ dataBg: 'fallback', dataBgReason: 'low-end' })],
  }));
  assert.equal(allowedReason.verdict, 'warn');
  assert.ok(allowedReason.reasons.includes('allowed_data_bg_reason'));

  const disallowedReason = evalOne(matrixEnv({
    allowedReasons: ['low-end'],
    samples: [matrixSample({ dataBg: 'fallback', dataBgReason: 'gpu-unavailable' })],
  }));
  assert.equal(disallowedReason.verdict, 'fail');
  assert.ok(disallowedReason.reasons.includes('disallowed_data_bg'));

  const expectedFromPolicy = evalOne(matrixEnv({
    expectedDataBg: 'fallback',
    allowedReasons: [],
    samples: [matrixSample({ dataBg: 'fallback', dataBgReason: null })],
  }), matrixPolicy({
    environments: [{ id: 'chromium-1440x900', expectedDataBg: 'fallback', allowedReasons: [] }],
  }));
  assert.equal(expectedFromPolicy.verdict, 'pass', '환경별 기대 data-bg가 정책 입력이면 fallback도 pass');

  const expectedMismatch = evalOne(matrixEnv({
    expectedDataBg: 'fallback',
    samples: [matrixSample({ dataBg: 'running', dataBgReason: null })],
  }));
  assert.equal(expectedMismatch.verdict, 'fail');

  const delayedPrimary = evalOne(matrixEnv({
    samples: [
      matrixSample({ cohort: 'primary', delayed: true, delaySeconds: 45 }),
      matrixSample({ cohort: 'backup', scheduledSeconds: 640, actualSeconds: 640.1, delaySeconds: 0.1 }),
    ],
  }));
  assert.equal(delayedPrimary.verdict, 'warn');
  assert.ok(delayedPrimary.reasons.includes('backup_cohort_substitution'));

  const lostPrimary = evalOne(matrixEnv({
    cacheLost: { primary: true, backup: false },
    samples: [
      matrixSample({ cohort: 'primary', cacheLost: true, valid: false }),
      matrixSample({ cohort: 'backup', scheduledSeconds: 640, actualSeconds: 640.1, delaySeconds: 0.1 }),
    ],
  }));
  assert.equal(lostPrimary.verdict, 'warn');
  assert.ok(lostPrimary.reasons.includes('cache_loss_recovered'));

  const bothMissing = evalOne(matrixEnv({
    samples: [
      matrixSample({ cohort: 'primary', cacheLost: true, valid: false }),
      matrixSample({ cohort: 'backup', cacheLost: true, valid: false }),
    ],
  }));
  assert.equal(bothMissing.verdict, 'unknown');
  assert.ok(bothMissing.reasons.includes('missing_required_evidence'));

  const noSamples = evalOne(matrixEnv({ samples: [] }));
  assert.equal(noSamples.verdict, 'unknown');

  // 정책에 필수 단계가 없으면 무엇이 빠졌는지 알 수 없으므로 표본이 멀쩡해도 통과로 보지 않는다.
  const noRequiredStages = evaluateVerdict({
    policy: P,
    environments: buildEnvironmentVerdictInputs({ policy: P, environmentsSpec: P.environments }),
  });
  assert.equal(noRequiredStages.verdict, 'unknown', '필수 단계도 표본도 없는 관찰');
  assert.deepEqual(noRequiredStages.reasons, ['missing_required_stages']);
  assert.equal(evalOne(matrixEnv({ requiredStages: [] })).verdict, 'unknown', '필수 단계 없이 정상 표본만 있는 관찰');

  const dynamicMismatch = evalOne(matrixEnv({
    samples: [matrixSample({
      evaluation: {
        ok: false,
        domMismatches: [{ field: 'bodyText', expected: 'a', actual: 'b' }],
        assetMismatches: [],
        mismatches: [{ field: 'bodyText', expected: 'a', actual: 'b' }],
      },
    })],
  }));
  assert.equal(dynamicMismatch.verdict, 'fail');
  assert.ok(dynamicMismatch.reasons.includes('dynamic_mismatch'));

  const mixedAssets = evalOne(matrixEnv({
    samples: [matrixSample({
      evaluation: {
        ok: false,
        domMismatches: [],
        assetMismatches: [{ field: 'assets.content', href: './site.x.css' }],
        mismatches: [{ field: 'assets.content', href: './site.x.css' }],
      },
    })],
  }));
  assert.equal(mixedAssets.verdict, 'fail');
  assert.ok(mixedAssets.reasons.includes('mixed_assets'));

  const stale = evalOne(matrixEnv({
    samples: [matrixSample({
      stage: 'postExpiry',
      documentVersion: 'old',
      stageAllowed: false,
      stageReason: 'stale_document_after_expiry',
      evaluation: { ok: false, domMismatches: [], assetMismatches: [], mismatches: [] },
    })],
  }));
  assert.equal(stale.verdict, 'fail');
  assert.ok(stale.reasons.includes('stale_document_after_expiry'));

  const tampered = evaluateVerdict({
    policy: P,
    environments: [matrixEnv()],
    integrity: { tampered: true, location: { line: 2, field: 'checkpointHash' } },
  });
  assert.equal(tampered.verdict, 'unknown');
  assert.ok(tampered.reasons.includes('checkpoint_tamper'));
  assert.equal(tampered.tamper?.line, 2);

  const restartRecovered = evalOne(matrixEnv({
    restarts: [{
      cohort: 'primary',
      scheduledSeconds: 120,
      actualSeconds: 120.2,
      detectionLatencySeconds: 0.05,
      restartLatencySeconds: 0.9,
      withinLimit: true,
      cachePreserved: true,
      cacheOnlyHtmlRequests: 0,
    }],
  }));
  assert.equal(restartRecovered.verdict, 'warn');
  assert.ok(restartRecovered.reasons.includes('browser_restart_recovered'));

  const restartTimeout = evalOne(matrixEnv({
    restarts: [{
      cohort: 'primary',
      scheduledSeconds: 120,
      actualSeconds: 120.2,
      detectionLatencySeconds: 11,
      restartLatencySeconds: 12,
      withinLimit: false,
      cachePreserved: true,
      cacheOnlyHtmlRequests: 0,
    }],
  }));
  assert.equal(restartTimeout.verdict, 'fail');
  assert.ok(restartTimeout.reasons.includes('restart_timeout'));

  const restartCacheLostBackupValid = evalOne(matrixEnv({
    restarts: [{
      cohort: 'primary',
      scheduledSeconds: 120,
      actualSeconds: 120.2,
      detectionLatencySeconds: 0.05,
      restartLatencySeconds: 0.9,
      withinLimit: true,
      cachePreserved: false,
      cacheOnlyHtmlRequests: 1,
    }],
    cacheLost: { primary: true, backup: false },
    samples: [
      matrixSample({ cohort: 'primary', cacheLost: true, valid: false }),
      matrixSample({ cohort: 'backup', scheduledSeconds: 640, actualSeconds: 640.1, delaySeconds: 0.1 }),
    ],
  }));
  assert.equal(restartCacheLostBackupValid.verdict, 'warn');

  const aggregateFail = evaluateVerdict({
    policy: matrixPolicy({
      environments: [
        { id: 'chromium-1440x900', expectedDataBg: 'running', allowedReasons: [] },
        { id: 'chromium-390x844', expectedDataBg: 'running', allowedReasons: [] },
      ],
    }),
    environments: [
      matrixEnv({ samples: [matrixSample({ stageAllowed: false, stageReason: 'stale_document_after_expiry' })] }),
      matrixEnv({ id: 'chromium-390x844' }),
    ],
    integrity: { tampered: false },
  });
  assert.equal(aggregateFail.verdict, 'fail');

  const aggregateUnknown = evaluateVerdict({
    policy: matrixPolicy({
      environments: [
        { id: 'chromium-1440x900', expectedDataBg: 'running', allowedReasons: [] },
        { id: 'chromium-390x844', expectedDataBg: 'running', allowedReasons: [] },
      ],
    }),
    environments: [
      matrixEnv({ samples: [] }),
      matrixEnv({ id: 'chromium-390x844' }),
    ],
    integrity: { tampered: false },
  });
  assert.equal(aggregateUnknown.verdict, 'unknown');

  const aggregateWarn = evaluateVerdict({
    policy: matrixPolicy({
      environments: [
        { id: 'chromium-1440x900', expectedDataBg: 'running', allowedReasons: [] },
        { id: 'chromium-390x844', expectedDataBg: 'running', allowedReasons: [] },
      ],
    }),
    environments: [
      matrixEnv({ allowedReasons: ['low-end'], samples: [matrixSample({ dataBg: 'fallback', dataBgReason: 'low-end' })] }),
      matrixEnv({ id: 'chromium-390x844' }),
    ],
    integrity: { tampered: false },
  });
  assert.equal(aggregateWarn.verdict, 'warn');
});

test('(d2) 문서를 받지 못한 표본은 위반이 아니라 증거 누락이다: 예비로 대체되거나 unknown', () => {
  const policy = matrixPolicy();
  const fromRaw = (raw) => buildEnvironmentVerdictInputs({
    policy: { ...policy, versions: {}, stages: { postExpiry: { allowedVersions: ['candidate'] } } },
    environmentsSpec: policy.environments,
    rawSamples: [{ environment: 'chromium-1440x900', cohort: 'primary', stage: 'postExpiry', delaySeconds: 0, facts: null, ...raw }],
  })[0].samples[0];
  const judge = (...samples) => evaluateVerdict({ policy, environments: [matrixEnv({ samples })] });

  const unreachable = fromRaw({
    navigationError: 'net::ERR_INTERNET_DISCONNECTED',
    document: null,
    consoleErrors: [{ type: 'console', text: 'net::ERR_INTERNET_DISCONNECTED' }],
  });
  const alone = judge(unreachable);
  assert.equal(alone.verdict, 'unknown', '관찰 쪽 네트워크 단절만으로 사이트 실패를 선언하지 않는다');
  assert.deepEqual(alone.reasons, ['missing_required_evidence']);

  const substituted = judge(unreachable, matrixSample({ cohort: 'backup', scheduledSeconds: 640, actualSeconds: 640.1 }));
  assert.equal(substituted.verdict, 'warn', '허용폭 안의 예비 표본으로 대체');
  assert.deepEqual(substituted.reasons, ['backup_cohort_substitution']);

  const wrongDocument = judge(fromRaw({ navigationError: null, document: { sha256: 'b'.repeat(64) } }));
  assert.equal(wrongDocument.verdict, 'fail', '받은 문서가 승인 판본이 아니면 그대로 실패');
  assert.ok(wrongDocument.reasons.includes('unknown_document_version'));
});

test('(d3) 문서는 받았지만 본문·상태를 읽지 못한 표본은 문서 판본만 대조하고 나머지는 증거 누락으로 둔다', async () => {
  const { root, persistent } = await makeWorkRoot('d3-unread-document');
  const repoDir = join(root, 'fixture-repo');
  try {
    const { commits } = createFixtureGitRepo({ dir: repoDir, versions: fixtureVersions() });
    const policy = matrixPolicy({
      gitRepo: repoDir,
      documentPath: 'docs/index.html',
      versions: { old: { ref: commits.old }, candidate: { ref: commits.candidate } },
      stages: { postExpiry: { allowedVersions: ['candidate'] } },
    });
    const unread = (version, raw) => buildEnvironmentVerdictInputs({
      policy,
      environmentsSpec: policy.environments,
      rawSamples: [{
        environment: 'chromium-1440x900',
        cohort: 'primary',
        stage: 'postExpiry',
        delaySeconds: 0,
        document: { sha256: gitBlobSha(repoDir, commits[version], 'docs/index.html') },
        facts: null,
        ...raw,
      }],
    })[0].samples[0];
    const judge = (...samples) => evaluateVerdict({ policy, environments: [matrixEnv({ samples })] });
    const backup = matrixSample({ cohort: 'backup', scheduledSeconds: 640, actualSeconds: 640.1 });

    const interruptions = {
      '이동 중 브라우저 종료': { navigationError: 'page.goto: Target page, context or browser has been closed' },
      '읽는 중 브라우저 종료': { navigationError: null, consoleErrors: [{ type: 'evaluate', text: 'Target crashed' }] },
    };
    for (const [name, raw] of Object.entries(interruptions)) {
      const sample = unread('candidate', raw);
      assert.equal(sample.documentVersion, 'candidate', `${name}: 받은 문서는 승인 판본`);
      const alone = judge(sample);
      assert.equal(alone.verdict, 'unknown', `${name}: 관찰 쪽 고장을 사이트 위반으로 적지 않는다`);
      assert.deepEqual(alone.reasons, ['missing_required_evidence'], name);
      const substituted = judge(sample, backup);
      assert.equal(substituted.verdict, 'warn', `${name}: 예비 표본으로 대체`);
      assert.deepEqual(substituted.reasons, ['backup_cohort_substitution'], name);
    }

    const stale = judge(unread('old', { navigationError: null }), backup);
    assert.equal(stale.verdict, 'fail', '본문을 못 읽어도 받은 문서가 만료된 구판이면 그대로 실패');
    assert.deepEqual(stale.environments[0].reasons.filter((reason) => reason !== 'backup_cohort_substitution'), ['stale_document_after_expiry']);
  } finally {
    await cleanupWorkRoot(root, persistent);
  }
});

test('(e) load 뒤에 아직 시작 중인 후보는 정착한 상태를 읽는다', async () => {
  const { root, persistent } = await makeWorkRoot('e-settled-state');
  const repoDir = join(root, 'fixture-repo');
  const outDir = join(root, 'evidence');
  try {
    // 시작 시한 4초 안의 정상 시작이지만 load 직후에는 아직 loading이다.
    const { commits } = createFixtureGitRepo({
      dir: repoDir,
      versions: [{
        id: 'candidate',
        message: 'fixture slow start',
        files: {
          'docs/index.html': CANDIDATE_HTML.replace('data-bg="running"', 'data-bg="loading"'),
          'docs/site.222222222222.css': CANDIDATE_CSS,
          'docs/assets/v3/motion.333333333333.js': "setTimeout(() => { document.documentElement.dataset.bg = 'running'; }, 700);\n",
        },
      }],
    });
    const policy = makePolicy({
      repo: repoDir,
      commits,
      environments: [ENVS[0]],
      versions: { candidate: { ref: commits.candidate } },
      server: { initialVersion: 'candidate', deployVersion: 'candidate' },
      schedule: {
        durationSeconds: 2,
        checkpointsSeconds: [0],
        samples: [{ atSeconds: 0.2, stage: 'preExpiry', cohort: 'primary' }],
      },
    });
    const result = await runPolicy(policy, { outDir });
    const [sample] = byKind(await readRawEvidence(outDir), 'sample');
    assert.equal(sample.facts.dataBg, 'running', '정착한 상태를 기록');
    assert.equal(result.verdict, 'pass', '정상 시작을 정지 기준으로 적지 않는다');
  } finally {
    await cleanupWorkRoot(root, persistent);
  }
});

test('(f) 출력 폴더가 없으면 아무것도 쓰지 않고 거부한다', async () => {
  await assert.rejects(runPolicy({}), /outDir is required/);
});
