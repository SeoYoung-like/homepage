# tests/ops-v3 — V3 운영 검증 도구 (T017~T019, US7 지원 도구)

실제 배포·공개 URL 접근 없이 로컬에서 운영 검증 정책(FR-022)을 모사하는 지원 도구다.
제품 빌드·게시 트리에 포함되지 않으며 `package*.json`·`playwright.config.mjs`·`docs/`·`src/`를 수정하지 않는다.
Playwright Test 수집에서 제외(`testIgnore: ['**/ops-v3/**']`)되어 `npx playwright test --list`에 나타나지 않는다.

## 실행 명령

```bash
# 고장 주입 회귀 시험 (port 4180만 사용, 실제 브라우저·실제 디스크 캐시·실제 프로세스 종료)
node --test tests/ops-v3/

# 로컬 모사 예행 실행 (정책 JSON과 증거 출력 폴더 지정)
node tests/ops-v3/runner.mjs --policy <policy.json> --out <evidence-dir>

# 원자료·체크포인트 사슬·판정 독립 재계산 검증 (실행기와 별도 프로세스)
node tests/ops-v3/verify.mjs <evidence-dir> [--out <verify-output.json>]
```

- Node 24에서 디렉터리 인자 `node --test tests/ops-v3/`를 지원하기 위해 `index.js`가 `runner.test.mjs`를 불러온다.
- 시험 증거를 보존하려면 `OPS_V3_EVIDENCE_DIR=<dir>`을 지정한다. 각 시험은 `<dir>/<시험 이름>/` 아래에 픽스처 Git 저장소와 증거 폴더를 직접 만들고 정리하지 않으므로, 나중에 같은 `verify.mjs`로 재검증할 수 있다(새 실행 전에는 대상 폴더를 새 경로로 지정하거나 비운다). 지정하지 않으면 OS 임시 폴더만 만들고 정리한다.
- `verify.mjs` 종료 코드: `0`(검증 일치, pass/warn), `2`(변조 감지, 매니페스트 누락 또는 unknown), `1`(불일치/오류).

## 파일

| 파일 | 역할 |
| --- | --- |
| `fixtures-server.mjs` | 시험용 임시 Git 저장소 생성, port 4180 Git 게시 바이트 서버(`Cache-Control: public, max-age=600`, 강한 ETag, Pages MIME, LF 정규화, 304), 배포 전환(`setRef`) |
| `runner.mjs` | 관찰 실행기 CLI/API: 사전 캐시 근거, 주·예비 영속 프로필 코호트, 표본, 감독 재시작(주입한 종료와 예고 없는 종료 모두), 강제 종료·캐시 소실 주입, 체크포인트, 판정, 매니페스트 |
| `checkpoint.mjs` | append-only 체크포인트 해시 사슬, 원자료 SHA-256 목록, 변조 위치 검증, 매니페스트 |
| `expect-from-blob.mjs` | Git blob(`<ref>` 트리 조회 + `git cat-file blob`, Windows MAX_PATH 회피)에서 본문 정규화 텍스트·`title`·`meta`·링크·노출 조작·자산 짝 기대값 파생과 DOM/자산 대조. 공개 문구 하드코딩 없음 |
| `verdict.mjs` | 원자료 → 판정 입력 구성, `pass`/`warn`/`unknown`/`fail` 판정(환경별 기대 `data-bg`·허용 사유·허용 경고·정지 기준) |
| `verify.mjs` | 원자료·정책·체크포인트만으로 사슬·동적 대조·판정을 재계산하고 `runner-result.json`과 대조 |
| `runner.test.mjs` | T017 고장 주입 시험 `(a)` 관찰·재시작, `(a2)` 캐시 소실, `(a3)` 재시작 뒤 캐시 보존 기록, `(a4)` 재시작 한도, `(a5)` 증명하지 못한 캐시, `(b)` 변조·독립 검증, `(c)` 동적 대조, `(d)` 판정 매트릭스, `(d2)` 문서를 받지 못한 표본, `(d3)` 문서만 받은 표본, `(e)` 늦게 정착하는 상태, `(f)` 출력 폴더 누락 |
| `index.js` | `node --test tests/ops-v3/` 디렉터리 인자용 진입점 |

## 정책 JSON 개요

```jsonc
{
  "policyId": "...",
  "approvalState": "proposed_unapproved | simulated_unapproved",
  "candidate": { "sha": "...", "buildTree": "...", "r3Tree": "...", "previousRelease": "..." },
  "documentPath": "docs/index.html",
  "gitRepo": "<versions blob을 가진 Git 저장소 절대 경로>",
  "versions": { "old": { "ref": "<commit>" }, "candidate": { "ref": "<commit>" } },
  "dataBgVersions": ["candidate"],
  "stages": {
    "preExpiry": { "allowedVersions": ["old", "candidate"] },
    "postExpiry": { "allowedVersions": ["candidate"] }
  },
  "environments": [
    {
      "id": "chromium-1440x900", "engine": "chromium | chrome",
      "viewport": { "width": 1440, "height": 900 },
      "isMobile": false, "hasTouch": false, "deviceScaleFactor": 1,
      "expectedDataBg": "running", "allowedReasons": ["low-end"]
    }
  ],
  "cohorts": { "startOffsetSeconds": 30 },
  "schedule": {
    "durationSeconds": 720,
    "checkpointsSeconds": [0, 300, 600, 660],
    "samples": [
      { "atSeconds": 5, "stage": "preExpiry", "cohort": "primary" },
      { "atSeconds": 610, "stage": "postExpiry", "cohort": "primary" }
    ]
  },
  "timing": { "ttlSeconds": 600, "delayToleranceSeconds": 30, "restartDetectionSeconds": 10, "maxRestarts": 3 },
  "requiredStages": ["postExpiry"],
  "verdictRules": {
    "allowedWarnings": [
      "browser_restart_recovered", "backup_cohort_substitution",
      "cache_loss_recovered", "allowed_data_bg_reason"
    ],
    "stopConditions": [
      "dynamic_mismatch", "mixed_assets", "stale_document_after_expiry",
      "disallowed_data_bg", "restart_timeout", "console_error"
    ]
  },
  "simulation": {
    "server": {
      "host": "127.0.0.1", "port": 4180, "maxAgeSeconds": 600,
      "initialVersion": "old", "deployVersion": "candidate", "deployAtSeconds": 0
    },
    "faults": {
      "crashes": [
        { "environment": "chromium-1440x900", "cohort": "primary", "atSeconds": 120 },
        { "environment": "chromium-390x844", "cohort": "primary", "afterCheckpointSeconds": 660, "offsetSeconds": 3 }
      ],
      "cacheLoss": [
        { "environment": "chromium-1440x900", "cohort": "primary" }
      ]
    }
  }
}
```

- `schedule`·`timing`은 정책 입력이다. T017 자동 시험은 빠른 회귀를 위해 일정을 압축하지만, T019 예행은 0·300·600·660초와 `max-age=600`을 실제 시계로 실행한다(단축 없음).
- `requiredStages`는 꼭 적는다. 없거나 비어 있으면 무엇이 빠졌는지 알 수 없으므로 `unknown`(`missing_required_stages`)이다.
- `data-bg` 기대 상태·허용 사유는 환경별 정책 입력이며, `dataBgVersions`에 속한 판본(보통 후보)에만 적용한다.

## 감독 재시작과 관찰하지 못한 표본

- 관찰 중 브라우저가 죽으면 감독이 종료 이벤트를 받아 같은 프로필로 다시 띄우고 `restart` 원자료를 남긴다. 고장 주입은 프로세스만 죽이고, 감지·재시작·캐시 확인은 예고 없는 종료(`injected: false`)와 같은 경로를 쓴다.
- `timing.maxRestarts`는 코호트마다 센다. 한도를 넘거나 다시 띄우지 못하면 그 코호트를 이유(`reason`)와 함께 `cache-loss` 원자료로 남기고, 나머지 코호트의 관찰은 끝까지 잇는다.
- 문서를 받지 못한 방문은 `documentRequestedFromServer: null`(모름)이다. 재시작 확인 방문이 그러면 캐시 보존을 증명하지 못한 것이므로 소실로 본다.
- 문서를 받지 못한 표본은 사이트 위반의 증거가 아니라 증거 누락이다. 허용폭 안의 예비 표본으로 대체되거나 `unknown`이 된다. 받은 문서가 승인 판본이 아니면 그대로 `fail`이다.
- 문서는 받았지만 본문·상태를 읽지 못한 표본(관찰 중 브라우저 종료 등)은 문서 판본만 대조하고 나머지는 증거 누락으로 둔다.
- `load` 뒤에 `data-bg`가 아직 `loading`이면 정착할 때까지 최대 5초 기다린 뒤 읽는다. 그래도 `loading`이면 그대로 기록한다.

## 한계

- 캐시에서 왔는지를 port 4180 서버의 요청 기록으로 판단하므로 로컬 모사만 관찰한다. 실제 공개 주소를 관찰하려면 요청 여부를 브라우저 쪽 기록에서 얻는 구현과 대상 주소 입력이 따로 필요하다.

## 증거 폴더 구성

- `policy.json` — 실행 정책 원바이트(정책 SHA-256은 `runner-result.json`·`manifest.json`에 기록)
- `raw/*.json` — 수집 즉시 기록한 원자료(`warm`, `precache`, `sample`, `crash`, `restart`, `cache-loss`)
- `checkpoints.jsonl` — append-only 체크포인트(그때까지의 원자료 목록·이전 체크포인트 해시·`checkpointHash`)
- `server-requests.json` — port 4180 서버 요청 로그
- `runner-result.json` — 실행기 판정·환경별 상태·체크포인트 해시·매니페스트 이전 요약
- `manifest.json` — 정책·원자료·체크포인트·결과 파일 SHA-256
- `verify-output.json` — `verify.mjs` 독립 재계산 출력(실행기가 아니라 검증 명령이 기록)

## 고장 주입 안전 경계

- 모든 브라우저는 `mkdtemp`로 만든 소유 임시 프로필 폴더에서만 실행한다.
- 강제 종료는 Playwright 소유 브라우저의 CDP `SystemInfo.getProcessInfo`(browser PID)와 `Browser.getBrowserCommandLine`의 `--user-data-dir`가 정확히 소유 프로필 경로와 일치할 때만 Node `process.kill(pid, 'SIGKILL')`로 수행한다. 셸 `taskkill`·외부 프로세스·사용자 브라우저/데이터는 건드리지 않는다.
- 캐시 소실 주입은 소유 프로필 폴더 안의 `Default/Cache`만 비운다. 경로 포함 관계를 검증한 뒤 Node `fs.rmSync`로만 삭제한다.
- 실행 종료 시 소유 임시 프로필 루트만 검증 후 정리한다. 서버·브라우저는 `finally`에서 닫는다.
- 공개 URL·비밀 값은 코드에 없다. 서버 주소·판본·일정은 정책/인자로 받는다.
