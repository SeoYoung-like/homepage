// T018: pass/warn/unknown/fail 판정기와 원자료 → 판정 입력 구성.
import { evaluateObservation } from './expect-from-blob.mjs';

export function buildEnvironmentVerdictInputs({
  policy,
  environmentsSpec,
  rawSamples = [],
  rawRestarts = [],
  rawCacheLoss = [],
  rawPrecache = [],
}) {
  return environmentsSpec.map((envSpec) => {
    const id = envSpec.id;
    const preCache = { primary: true, backup: true };
    for (const entry of rawPrecache.filter((item) => item.environment === id)) {
      if (entry.cohort !== 'primary' && entry.cohort !== 'backup') continue;
      preCache[entry.cohort] = entry.cacheOnly?.documentRequestedFromServer === false
        && entry.cacheOnly?.documentServedFromCache === true;
    }
    const cacheLost = { primary: false, backup: false };
    for (const loss of rawCacheLoss.filter((item) => item.environment === id)) {
      if (loss.cohort === 'primary' || loss.cohort === 'backup') cacheLost[loss.cohort] = true;
    }
    const samples = rawSamples
      .filter((sample) => sample.environment === id)
      .map((sample) => {
        const evaluation = evaluateObservation(policy, sample);
        const injectedLost = cacheLost[sample.cohort] === true;
        const preCacheLost = preCache[sample.cohort] === false;
        const preExpiryMiss = sample.stage === 'preExpiry' && sample.documentRequestedFromServer === true;
        const sampleCacheLost = injectedLost || preCacheLost || preExpiryMiss;
        const valid = !sample.navigationError && Boolean(sample.document?.sha256) && Boolean(sample.facts);
        const tolerance = Number(sample.delayToleranceSeconds ?? policy.timing?.delayToleranceSeconds ?? 30);
        const delaySeconds = Number(sample.delaySeconds ?? 0);
        return {
          cohort: sample.cohort,
          stage: sample.stage,
          scheduledSeconds: sample.scheduledSeconds,
          actualSeconds: sample.actualSeconds,
          delaySeconds,
          delayToleranceSeconds: tolerance,
          delayed: Boolean(sample.delayed) || Math.abs(delaySeconds) > tolerance,
          valid,
          cacheLost: sampleCacheLost,
          documentVersion: evaluation.observedVersion,
          documentSha256: sample.document?.sha256 ?? null,
          stageAllowed: evaluation.stageAllowed,
          stageReason: evaluation.stageReason,
          evaluation: {
            ok: evaluation.ok,
            domMismatches: evaluation.domMismatches,
            assetMismatches: evaluation.assetMismatches,
            mismatches: evaluation.mismatches,
          },
          dataBg: sample.facts?.dataBg ?? null,
          dataBgReason: sample.facts?.dataBgReason ?? null,
          consoleErrors: Array.isArray(sample.consoleErrors) ? sample.consoleErrors : [],
        };
      });
    const restarts = rawRestarts
      .filter((restart) => restart.environment === id)
      .map((restart) => ({
        cohort: restart.cohort,
        scheduledSeconds: restart.scheduledSeconds,
        actualSeconds: restart.actualSeconds,
        detectionLatencySeconds: restart.detectionLatencySeconds,
        restartLatencySeconds: restart.restartLatencySeconds,
        withinLimit: restart.withinLimit === true,
        cachePreserved: restart.cachePreserved?.documentRequestedFromServer === false,
        cacheOnlyHtmlRequests: restart.cachePreserved?.cacheOnlyHtmlRequests ?? null,
      }));
    return {
      id,
      expectedDataBg: envSpec.expectedDataBg,
      allowedReasons: Array.isArray(envSpec.allowedReasons) ? envSpec.allowedReasons : [],
      requiredStages: envSpec.requiredStages ?? policy.requiredStages ?? [],
      preCache,
      cacheLost,
      samples,
      restarts,
    };
  });
}

export function computeVerdict({ policy = {}, environments = [], integrity = {} } = {}) {
  const timing = policy.timing ?? {};
  const rules = policy.verdictRules ?? {};
  const allowedWarnings = new Set(rules.allowedWarnings ?? []);
  const stopConditions = new Set(rules.stopConditions ?? []);
  const restartLimit = Number(timing.restartDetectionSeconds ?? 10);
  const defaultTolerance = Number(timing.delayToleranceSeconds ?? 30);
  const policyEnvIds = (policy.environments ?? []).map((env) => env.id);

  const envResults = environments.map((env) => {
    const failReasons = new Set();
    const unknownReasons = new Set();
    const warnings = new Set();
    const requiredStages = env.requiredStages ?? policy.requiredStages ?? [];
    // 필수 단계를 정하지 않은 정책으로는 무엇이 빠졌는지 알 수 없다.
    if (requiredStages.length === 0) unknownReasons.add('missing_required_stages');
    const samples = Array.isArray(env.samples) ? env.samples : [];
    const cacheLost = { ...(env.cacheLost ?? {}) };
    const preCache = env.preCache ?? {};
    for (const cohort of ['primary', 'backup']) {
      if (preCache[cohort] === false) cacheLost[cohort] = true;
    }
    for (const sample of samples) {
      if (sample.cacheLost) cacheLost[sample.cohort] = true;
    }

    for (const sample of samples) {
      // 문서를 받지 못한 표본은 위반의 증거가 아니라 증거 누락이다(plan 운영 검증 2·5).
      // 아래 필수 단계 확인에서 예비 표본으로 대체되거나 unknown으로 남는다.
      if (sample.valid === false && !sample.documentSha256) continue;
      if (sample.stageAllowed === false) {
        failReasons.add(sample.stageReason || 'document_version_not_allowed');
      }
      // 문서는 받았지만 본문·상태를 읽지 못한 표본(관찰 중 브라우저 종료 등)은 판본까지만 대조한다.
      if (sample.valid === false) continue;
      const evaluation = sample.evaluation ?? { ok: true, domMismatches: [], assetMismatches: [], mismatches: [] };
      const domMismatches = evaluation.domMismatches ?? [];
      const assetMismatches = evaluation.assetMismatches ?? [];
      if (domMismatches.length > 0) failReasons.add('dynamic_mismatch');
      if (assetMismatches.length > 0) failReasons.add('mixed_assets');
      if (evaluation.ok === false && domMismatches.length === 0 && assetMismatches.length === 0 && sample.stageAllowed !== false) {
        failReasons.add('dynamic_mismatch');
      }
      const dataBgVersions = Array.isArray(policy.dataBgVersions) ? policy.dataBgVersions : null;
      const dataBgApplies = dataBgVersions ? (sample.documentVersion ? dataBgVersions.includes(sample.documentVersion) : false) : true;
      if (dataBgApplies && sample.dataBg !== undefined) {
        if (sample.dataBg !== env.expectedDataBg) {
          const allowedReasons = env.allowedReasons ?? [];
          if (sample.dataBgReason && allowedReasons.includes(sample.dataBgReason)) {
            warnings.add('allowed_data_bg_reason');
          } else {
            failReasons.add('disallowed_data_bg');
          }
        }
      }
      if ((sample.consoleErrors?.length ?? 0) > 0 && stopConditions.has('console_error')) {
        failReasons.add('console_error');
      }
    }

    for (const restart of Array.isArray(env.restarts) ? env.restarts : []) {
      const restartLatency = Number(restart.restartLatencySeconds ?? 0);
      const detectionLatency = Number(restart.detectionLatencySeconds ?? restartLatency);
      const within = restart.withinLimit === true && restartLatency <= restartLimit && detectionLatency <= restartLimit;
      if (!within) failReasons.add('restart_timeout');
      const cachePreserved = restart.cachePreserved !== false && Number(restart.cacheOnlyHtmlRequests ?? 0) === 0;
      if (!cachePreserved) {
        if (restart.cohort === 'primary' || restart.cohort === 'backup') cacheLost[restart.cohort] = true;
        warnings.add('cache_loss_recovered');
      } else if (within) {
        warnings.add('browser_restart_recovered');
      }
    }

    const usedCohortByStage = {};
    const missingStages = [];
    for (const stage of requiredStages) {
      const stageSamples = samples.filter((sample) => sample.stage === stage);
      const usable = stageSamples.filter((sample) => {
        if (sample.valid === false || sample.cacheLost || cacheLost[sample.cohort]) return false;
        if (sample.delayed === true) return false;
        if (sample.stageAllowed === false) return false;
        const evaluation = sample.evaluation;
        if (evaluation && (evaluation.ok === false
          || (evaluation.domMismatches?.length ?? 0) > 0
          || (evaluation.assetMismatches?.length ?? 0) > 0)) return false;
        const delay = Number(sample.delaySeconds ?? 0);
        const tolerance = Number(sample.delayToleranceSeconds ?? defaultTolerance);
        if (Math.abs(delay) > tolerance) return false;
        return true;
      });
      const primaryUsable = usable.find((sample) => sample.cohort === 'primary');
      const backupUsable = usable.find((sample) => sample.cohort === 'backup');
      if (primaryUsable) {
        usedCohortByStage[stage] = 'primary';
      } else if (backupUsable) {
        usedCohortByStage[stage] = 'backup';
        const primarySample = stageSamples.find((sample) => sample.cohort === 'primary');
        if ((primarySample && (primarySample.cacheLost || cacheLost.primary)) || cacheLost.primary) {
          warnings.add('cache_loss_recovered');
        } else {
          warnings.add('backup_cohort_substitution');
        }
      } else {
        missingStages.push(stage);
      }
    }
    if (missingStages.length > 0) unknownReasons.add('missing_required_evidence');

    for (const warning of warnings) {
      if (!allowedWarnings.has(warning)) unknownReasons.add(`unapproved_warning:${warning}`);
    }

    const reasons = [...new Set([...failReasons, ...unknownReasons, ...warnings])];
    let status;
    if (failReasons.size > 0) status = 'fail';
    else if (unknownReasons.size > 0) status = 'unknown';
    else if (warnings.size > 0) status = 'warn';
    else status = 'pass';
    return {
      id: env.id,
      status,
      reasons,
      warnings: [...warnings],
      usedCohortByStage,
    };
  });

  const presentIds = new Set(envResults.map((env) => env.id));
  const missingPolicyEnvs = policyEnvIds.filter((id) => !presentIds.has(id));
  const globalReasons = new Set();
  for (const env of envResults) for (const reason of env.reasons) globalReasons.add(reason);
  if (missingPolicyEnvs.length > 0) globalReasons.add('missing_environment_evidence');
  if (integrity?.tampered) globalReasons.add('checkpoint_tamper');

  let verdict;
  if (integrity?.tampered) verdict = 'unknown';
  else if (missingPolicyEnvs.length > 0) verdict = 'unknown';
  else if (envResults.length === 0) {
    verdict = 'unknown';
    globalReasons.add('missing_environment_evidence');
  } else if (envResults.some((env) => env.status === 'fail')) verdict = 'fail';
  else if (envResults.some((env) => env.status === 'unknown')) verdict = 'unknown';
  else if (envResults.some((env) => env.status === 'warn')) verdict = 'warn';
  else verdict = 'pass';

  return {
    implemented: true,
    verdict,
    reasons: [...globalReasons],
    tamper: integrity?.tampered ? (integrity.location ?? null) : null,
    integrity: { tampered: Boolean(integrity?.tampered), location: integrity?.location ?? null },
    environments: envResults,
  };
}
