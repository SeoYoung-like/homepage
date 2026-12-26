#!/usr/bin/env node
// T018: ops-runner 증거 독립 검증 진입점.
// 원자료(raw/*.json)·체크포인트 사슬·정책 원바이트만 읽어 사슬과 판정을 다시 계산하고
// 실행기 결과(runner-result.json)와 대조한다. 실행기 프로세스 상태에 의존하지 않는다.
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  listRawFiles,
  sha256Hex,
  verifyCheckpointChain,
  verifyManifest,
} from './checkpoint.mjs';
import { buildEnvironmentVerdictInputs, computeVerdict } from './verdict.mjs';

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

export async function verifyEvidence(evidenceDir) {
  const dir = resolve(evidenceDir);
  const policyPath = join(dir, 'policy.json');
  const checkpointsPath = join(dir, 'checkpoints.jsonl');
  const runnerResultPath = join(dir, 'runner-result.json');
  const manifestPath = join(dir, 'manifest.json');
  if (!existsSync(policyPath)) throw new Error(`missing policy.json in ${dir}`);
  if (!existsSync(runnerResultPath)) throw new Error(`missing runner-result.json in ${dir}`);

  const policyBytes = readFileSync(policyPath);
  const policySha256 = sha256Hex(policyBytes);
  const policy = JSON.parse(policyBytes.toString('utf8'));
  const runnerResult = readJson(runnerResultPath);

  const chain = verifyCheckpointChain({ evidenceDir: dir, checkpointsPath });
  let tamper = chain.tamper;
  if (!tamper) {
    // 마지막 체크포인트 뒤의 원자료와 결과 파일은 매니페스트만 지킨다. 없으면 통과로 볼 수 없다.
    const manifest = existsSync(manifestPath) ? readJson(manifestPath) : null;
    const manifestCheck = verifyManifest({ evidenceDir: dir, manifest });
    if (!manifestCheck.ok) tamper = manifestCheck.tamper;
  }

  const rawDir = join(dir, 'raw');
  const rawFiles = existsSync(rawDir)
    ? readdirSync(rawDir).filter((name) => name.endsWith('.json')).sort()
    : [];
  const raw = { sample: [], restart: [], 'cache-loss': [], precache: [], warm: [], crash: [] };
  const rawErrors = [];
  for (const name of rawFiles) {
    try {
      const data = readJson(join(rawDir, name));
      if (raw[data.kind]) raw[data.kind].push(data);
    } catch (error) {
      rawErrors.push({ file: `raw/${name}`, error: String(error.message ?? error) });
    }
  }
  if (!tamper && rawErrors.length > 0) {
    tamper = { detected: true, line: null, field: 'raw-json', path: rawErrors[0].file, detail: rawErrors[0].error };
  }

  const envInputs = buildEnvironmentVerdictInputs({
    policy,
    environmentsSpec: Array.isArray(policy.environments) ? policy.environments : [],
    rawSamples: raw.sample,
    rawRestarts: raw.restart,
    rawCacheLoss: raw['cache-loss'],
    rawPrecache: raw.precache,
  });
  const recomputed = computeVerdict({
    policy,
    environments: envInputs,
    integrity: { tampered: Boolean(tamper), location: tamper },
  });

  const runnerVerdict = runnerResult.verdict ?? null;
  const verdictMatchesRunner = recomputed.verdict === runnerVerdict;
  const runnerEnvStatuses = Array.isArray(runnerResult.environments)
    ? runnerResult.environments.map((env) => ({ id: env.id, status: env.status, reasons: [...(env.reasons ?? [])].sort() }))
    : [];
  const recomputedEnvStatuses = recomputed.environments.map((env) => ({
    id: env.id,
    status: env.status,
    reasons: [...(env.reasons ?? [])].sort(),
  }));
  const environmentsMatch = JSON.stringify(runnerEnvStatuses) === JSON.stringify(recomputedEnvStatuses);
  const reasonsMatch = JSON.stringify([...(runnerResult.reasons ?? [])].sort())
    === JSON.stringify([...recomputed.reasons].sort());
  const chainHashes = chain.records.map((record) => record.checkpointHash);
  const runnerHashes = Array.isArray(runnerResult.checkpointHashes) ? runnerResult.checkpointHashes : [];
  const checkpointsMatch = JSON.stringify(chainHashes) === JSON.stringify(runnerHashes);
  const policyMatches = runnerResult.policySha256 === policySha256;
  const matchesRunner = verdictMatchesRunner && environmentsMatch && reasonsMatch && checkpointsMatch && policyMatches;
  const ok = !tamper && chain.ok && matchesRunner;

  return {
    implemented: true,
    ok,
    verdict: recomputed.verdict,
    runnerVerdict,
    verdictMatchesRunner,
    matchesRunner,
    tamper: tamper ?? null,
    checkpointsVerified: chain.ok,
    checkpointCount: chain.checkpointCount,
    environments: recomputed.environments,
    reasons: recomputed.reasons,
    policySha256,
    runnerResultSha256: sha256Hex(readFileSync(runnerResultPath)),
    rawFileCount: listRawFiles(dir).length,
    checks: {
      policyMatches,
      environmentsMatch,
      reasonsMatch,
      checkpointsMatch,
      rawErrors,
    },
  };
}

function parseCliArgs(argv) {
  const args = { dir: null, out: null };
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (key === '--out') args.out = resolve(argv[++i]);
    else if (!args.dir && !key.startsWith('--')) args.dir = resolve(key);
    else throw new Error(`unknown argument: ${key}`);
  }
  if (!args.dir) throw new Error('evidence directory is required');
  return args;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const args = parseCliArgs(process.argv.slice(2));
    const result = await verifyEvidence(args.dir);
    const text = `${JSON.stringify(result, null, 2)}\n`;
    if (args.out) writeFileSync(args.out, text, 'utf8');
    process.stdout.write(text);
    if (result.tamper || result.verdict === 'unknown') process.exitCode = 2;
    else if (!result.ok) process.exitCode = 1;
    else process.exitCode = 0;
  } catch (error) {
    console.error(`verify failed: ${error.stack ?? error.message}`);
    process.exitCode = 1;
  }
}
