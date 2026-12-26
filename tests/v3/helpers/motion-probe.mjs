// T008 장면 검사 전용 계측·참조·로컬 gzip 게시 서버 도우미(제품 코드 아님).
// 제품 코드는 시험용 전역 후크를 두지 않는다(plan D-20). 이 파일은 검사가 선택적으로 주입한다.

import { createServer } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { addInstrumentation, readInstrumentation } from './instrumentation.mjs';

export const MOTION_PLATES = Object.freeze([
  { name: 'bus', selector: 'svg[data-cue="split"][data-a="1"]' },
  { name: 'core', selector: 'svg[data-cue="split"][data-a="2"]' },
]);

// r6-reference-measurements.json frames에서 뽑은 고정 참조값(4 화면 × 7 절대 시각).
export const REFERENCE_FRAMES = {
  "1440x900": {
    "base": {
      "point": [
        72,
        45
      ],
      "rgb": [
        242,
        246,
        255
      ]
    },
    "primary_cta": {
      "point": [
        128,
        604
      ],
      "rgb": [
        21,
        63,
        220
      ]
    },
    "frames": [
      {
        "time_s": 0,
        "chip_phase_sample": {
          "point": [
            1058,
            450
          ],
          "rgb": [
            21,
            67,
            232
          ]
        },
        "chip_face": {
          "point": [
            1058,
            333
          ],
          "rgb": [
            21,
            67,
            232
          ]
        },
        "chip_dark_edge": {
          "point": [
            1050,
            357
          ],
          "rgb": [
            11,
            40,
            142
          ]
        },
        "scene_transforms": [
          [
            "split",
            "matrix(1, 0, 0, 1, 0, 76.8647)"
          ],
          [
            "split",
            "matrix(1, 0, 0, 1, 0, 153.729)"
          ]
        ]
      },
      {
        "time_s": 1.433,
        "chip_phase_sample": {
          "point": [
            1058,
            450
          ],
          "rgb": [
            210,
            226,
            255
          ]
        },
        "chip_face": {
          "point": [
            1058,
            149
          ],
          "rgb": [
            21,
            67,
            232
          ]
        },
        "chip_dark_edge": {
          "point": [
            1058,
            169
          ],
          "rgb": [
            11,
            40,
            142
          ]
        },
        "scene_transforms": [
          [
            "split",
            "matrix(1, 0, 0, 1, 0, -15.6798)"
          ],
          [
            "split",
            "matrix(1, 0, 0, 1, 0, -31.3596)"
          ]
        ]
      },
      {
        "time_s": 2,
        "chip_phase_sample": {
          "point": [
            1058,
            450
          ],
          "rgb": [
            210,
            226,
            255
          ]
        },
        "chip_face": {
          "point": [
            1054,
            193
          ],
          "rgb": [
            21,
            67,
            232
          ]
        },
        "chip_dark_edge": {
          "point": [
            1058,
            213
          ],
          "rgb": [
            11,
            40,
            142
          ]
        },
        "scene_transforms": [
          [
            "split",
            "matrix(1, 0, 0, 1, 0, 5.45456)"
          ],
          [
            "split",
            "matrix(1, 0, 0, 1, 0, 10.9091)"
          ]
        ]
      },
      {
        "time_s": 3.433,
        "chip_phase_sample": {
          "point": [
            1058,
            450
          ],
          "rgb": [
            255,
            255,
            255
          ]
        },
        "chip_face": {
          "point": [
            1058,
            377
          ],
          "rgb": [
            21,
            67,
            232
          ]
        },
        "chip_dark_edge": {
          "point": [
            1058,
            397
          ],
          "rgb": [
            11,
            40,
            142
          ]
        },
        "scene_transforms": [
          [
            "split",
            "matrix(1, 0, 0, 1, 0, 97.9991)"
          ],
          [
            "split",
            "matrix(1, 0, 0, 1, 0, 195.998)"
          ]
        ]
      },
      {
        "time_s": 4,
        "chip_phase_sample": {
          "point": [
            1058,
            450
          ],
          "rgb": [
            21,
            67,
            232
          ]
        },
        "chip_face": {
          "point": [
            1058,
            333
          ],
          "rgb": [
            21,
            67,
            232
          ]
        },
        "chip_dark_edge": {
          "point": [
            1050,
            357
          ],
          "rgb": [
            11,
            40,
            142
          ]
        },
        "scene_transforms": [
          [
            "split",
            "matrix(1, 0, 0, 1, 0, 76.8647)"
          ],
          [
            "split",
            "matrix(1, 0, 0, 1, 0, 153.729)"
          ]
        ]
      },
      {
        "time_s": 5,
        "chip_phase_sample": {
          "point": [
            1058,
            450
          ],
          "rgb": [
            24,
            68,
            228
          ]
        },
        "chip_face": {
          "point": [
            1058,
            173
          ],
          "rgb": [
            21,
            67,
            232
          ]
        },
        "chip_dark_edge": {
          "point": [
            1054,
            197
          ],
          "rgb": [
            11,
            40,
            142
          ]
        },
        "scene_transforms": [
          [
            "split",
            "matrix(1, 0, 0, 1, 0, -3.06566)"
          ],
          [
            "split",
            "matrix(1, 0, 0, 1, 0, -6.13131)"
          ]
        ]
      },
      {
        "time_s": 10,
        "chip_phase_sample": {
          "point": [
            1058,
            450
          ],
          "rgb": [
            210,
            226,
            255
          ]
        },
        "chip_face": {
          "point": [
            1054,
            193
          ],
          "rgb": [
            21,
            67,
            232
          ]
        },
        "chip_dark_edge": {
          "point": [
            1058,
            213
          ],
          "rgb": [
            11,
            40,
            142
          ]
        },
        "scene_transforms": [
          [
            "split",
            "matrix(1, 0, 0, 1, 0, 5.45456)"
          ],
          [
            "split",
            "matrix(1, 0, 0, 1, 0, 10.9091)"
          ]
        ]
      }
    ]
  },
  "1280x720": {
    "base": {
      "point": [
        64,
        36
      ],
      "rgb": [
        242,
        246,
        255
      ]
    },
    "primary_cta": {
      "point": [
        88,
        505
      ],
      "rgb": [
        21,
        63,
        220
      ]
    },
    "frames": [
      {
        "time_s": 0,
        "chip_phase_sample": {
          "point": [
            940,
            360
          ],
          "rgb": [
            21,
            67,
            232
          ]
        },
        "chip_face": {
          "point": [
            936,
            258
          ],
          "rgb": [
            21,
            67,
            232
          ]
        },
        "chip_dark_edge": {
          "point": [
            936,
            278
          ],
          "rgb": [
            11,
            40,
            142
          ]
        },
        "scene_transforms": [
          [
            "split",
            "matrix(1, 0, 0, 1, 0, 68.3234)"
          ],
          [
            "split",
            "matrix(1, 0, 0, 1, 0, 136.647)"
          ]
        ]
      },
      {
        "time_s": 1.433,
        "chip_phase_sample": {
          "point": [
            940,
            360
          ],
          "rgb": [
            210,
            226,
            255
          ]
        },
        "chip_face": {
          "point": [
            936,
            94
          ],
          "rgb": [
            21,
            67,
            232
          ]
        },
        "chip_dark_edge": {
          "point": [
            936,
            114
          ],
          "rgb": [
            11,
            40,
            142
          ]
        },
        "scene_transforms": [
          [
            "split",
            "matrix(1, 0, 0, 1, 0, -13.9374)"
          ],
          [
            "split",
            "matrix(1, 0, 0, 1, 0, -27.8749)"
          ]
        ]
      },
      {
        "time_s": 2,
        "chip_phase_sample": {
          "point": [
            940,
            360
          ],
          "rgb": [
            210,
            226,
            255
          ]
        },
        "chip_face": {
          "point": [
            940,
            130
          ],
          "rgb": [
            21,
            67,
            232
          ]
        },
        "chip_dark_edge": {
          "point": [
            940,
            150
          ],
          "rgb": [
            11,
            40,
            142
          ]
        },
        "scene_transforms": [
          [
            "split",
            "matrix(1, 0, 0, 1, 0, 4.84845)"
          ],
          [
            "split",
            "matrix(1, 0, 0, 1, 0, 9.6969)"
          ]
        ]
      },
      {
        "time_s": 3.433,
        "chip_phase_sample": {
          "point": [
            940,
            360
          ],
          "rgb": [
            255,
            255,
            255
          ]
        },
        "chip_face": {
          "point": [
            932,
            298
          ],
          "rgb": [
            21,
            67,
            232
          ]
        },
        "chip_dark_edge": {
          "point": [
            940,
            314
          ],
          "rgb": [
            11,
            40,
            142
          ]
        },
        "scene_transforms": [
          [
            "split",
            "matrix(1, 0, 0, 1, 0, 87.1093)"
          ],
          [
            "split",
            "matrix(1, 0, 0, 1, 0, 174.219)"
          ]
        ]
      },
      {
        "time_s": 4,
        "chip_phase_sample": {
          "point": [
            940,
            360
          ],
          "rgb": [
            21,
            67,
            232
          ]
        },
        "chip_face": {
          "point": [
            936,
            258
          ],
          "rgb": [
            21,
            67,
            232
          ]
        },
        "chip_dark_edge": {
          "point": [
            936,
            278
          ],
          "rgb": [
            11,
            40,
            142
          ]
        },
        "scene_transforms": [
          [
            "split",
            "matrix(1, 0, 0, 1, 0, 68.3234)"
          ],
          [
            "split",
            "matrix(1, 0, 0, 1, 0, 136.647)"
          ]
        ]
      },
      {
        "time_s": 5,
        "chip_phase_sample": {
          "point": [
            940,
            360
          ],
          "rgb": [
            47,
            88,
            231
          ]
        },
        "chip_face": {
          "point": [
            932,
            118
          ],
          "rgb": [
            21,
            67,
            232
          ]
        },
        "chip_dark_edge": {
          "point": [
            940,
            134
          ],
          "rgb": [
            11,
            40,
            142
          ]
        },
        "scene_transforms": [
          [
            "split",
            "matrix(1, 0, 0, 1, 0, -2.725)"
          ],
          [
            "split",
            "matrix(1, 0, 0, 1, 0, -5.44999)"
          ]
        ]
      },
      {
        "time_s": 10,
        "chip_phase_sample": {
          "point": [
            940,
            360
          ],
          "rgb": [
            210,
            226,
            255
          ]
        },
        "chip_face": {
          "point": [
            940,
            130
          ],
          "rgb": [
            21,
            67,
            232
          ]
        },
        "chip_dark_edge": {
          "point": [
            940,
            150
          ],
          "rgb": [
            11,
            40,
            142
          ]
        },
        "scene_transforms": [
          [
            "split",
            "matrix(1, 0, 0, 1, 0, 4.84845)"
          ],
          [
            "split",
            "matrix(1, 0, 0, 1, 0, 9.6969)"
          ]
        ]
      }
    ]
  },
  "390x844": {
    "base": {
      "point": [
        19,
        42
      ],
      "rgb": [
        242,
        246,
        255
      ]
    },
    "primary_cta": {
      "point": [
        32,
        360
      ],
      "rgb": [
        21,
        63,
        220
      ]
    },
    "frames": [
      {
        "time_s": 0,
        "chip_phase_sample": {
          "point": [
            195,
            633
          ],
          "rgb": [
            158,
            173,
            225
          ]
        },
        "chip_face": {
          "point": [
            192,
            545
          ],
          "rgb": [
            21,
            67,
            232
          ]
        },
        "chip_dark_edge": {
          "point": [
            188,
            553
          ],
          "rgb": [
            11,
            40,
            142
          ]
        },
        "scene_transforms": [
          [
            "split",
            "matrix(1, 0, 0, 1, 0, 40.7847)"
          ],
          [
            "split",
            "matrix(1, 0, 0, 1, 0, 81.5694)"
          ]
        ]
      },
      {
        "time_s": 1.433,
        "chip_phase_sample": {
          "point": [
            195,
            633
          ],
          "rgb": [
            38,
            82,
            224
          ]
        },
        "chip_face": {
          "point": [
            188,
            449
          ],
          "rgb": [
            21,
            67,
            232
          ]
        },
        "chip_dark_edge": {
          "point": [
            192,
            453
          ],
          "rgb": [
            11,
            40,
            142
          ]
        },
        "scene_transforms": [
          [
            "split",
            "matrix(1, 0, 0, 1, 0, -8.31976)"
          ],
          [
            "split",
            "matrix(1, 0, 0, 1, 0, -16.6395)"
          ]
        ]
      },
      {
        "time_s": 2,
        "chip_phase_sample": {
          "point": [
            195,
            633
          ],
          "rgb": [
            27,
            73,
            222
          ]
        },
        "chip_face": {
          "point": [
            196,
            469
          ],
          "rgb": [
            21,
            67,
            232
          ]
        },
        "chip_dark_edge": {
          "point": [
            192,
            477
          ],
          "rgb": [
            11,
            40,
            142
          ]
        },
        "scene_transforms": [
          [
            "split",
            "matrix(1, 0, 0, 1, 0, 2.89421)"
          ],
          [
            "split",
            "matrix(1, 0, 0, 1, 0, 5.78842)"
          ]
        ]
      },
      {
        "time_s": 3.433,
        "chip_phase_sample": {
          "point": [
            195,
            633
          ],
          "rgb": [
            21,
            67,
            232
          ]
        },
        "chip_face": {
          "point": [
            200,
            569
          ],
          "rgb": [
            21,
            67,
            232
          ]
        },
        "chip_dark_edge": {
          "point": [
            188,
            577
          ],
          "rgb": [
            11,
            40,
            142
          ]
        },
        "scene_transforms": [
          [
            "split",
            "matrix(1, 0, 0, 1, 0, 51.9987)"
          ],
          [
            "split",
            "matrix(1, 0, 0, 1, 0, 103.997)"
          ]
        ]
      },
      {
        "time_s": 4,
        "chip_phase_sample": {
          "point": [
            195,
            633
          ],
          "rgb": [
            158,
            173,
            225
          ]
        },
        "chip_face": {
          "point": [
            192,
            545
          ],
          "rgb": [
            21,
            67,
            232
          ]
        },
        "chip_dark_edge": {
          "point": [
            188,
            553
          ],
          "rgb": [
            11,
            40,
            142
          ]
        },
        "scene_transforms": [
          [
            "split",
            "matrix(1, 0, 0, 1, 0, 40.7847)"
          ],
          [
            "split",
            "matrix(1, 0, 0, 1, 0, 81.5694)"
          ]
        ]
      },
      {
        "time_s": 5,
        "chip_phase_sample": {
          "point": [
            195,
            633
          ],
          "rgb": [
            102,
            136,
            236
          ]
        },
        "chip_face": {
          "point": [
            192,
            461
          ],
          "rgb": [
            21,
            67,
            232
          ]
        },
        "chip_dark_edge": {
          "point": [
            188,
            469
          ],
          "rgb": [
            11,
            40,
            142
          ]
        },
        "scene_transforms": [
          [
            "split",
            "matrix(1, 0, 0, 1, 0, -1.62665)"
          ],
          [
            "split",
            "matrix(1, 0, 0, 1, 0, -3.25329)"
          ]
        ]
      },
      {
        "time_s": 10,
        "chip_phase_sample": {
          "point": [
            195,
            633
          ],
          "rgb": [
            27,
            73,
            222
          ]
        },
        "chip_face": {
          "point": [
            196,
            469
          ],
          "rgb": [
            21,
            67,
            232
          ]
        },
        "chip_dark_edge": {
          "point": [
            192,
            477
          ],
          "rgb": [
            11,
            40,
            142
          ]
        },
        "scene_transforms": [
          [
            "split",
            "matrix(1, 0, 0, 1, 0, 2.89421)"
          ],
          [
            "split",
            "matrix(1, 0, 0, 1, 0, 5.78842)"
          ]
        ]
      }
    ]
  },
  "360x740": {
    "base": {
      "point": [
        18,
        37
      ],
      "rgb": [
        242,
        246,
        255
      ]
    },
    "primary_cta": {
      "point": [
        32,
        338
      ],
      "rgb": [
        21,
        63,
        220
      ]
    },
    "frames": [
      {
        "time_s": 0,
        "chip_phase_sample": {
          "point": [
            180,
            555
          ],
          "rgb": [
            255,
            255,
            255
          ]
        },
        "chip_face": {
          "point": [
            180,
            511
          ],
          "rgb": [
            21,
            67,
            232
          ]
        },
        "chip_dark_edge": {
          "point": [
            176,
            519
          ],
          "rgb": [
            11,
            40,
            142
          ]
        },
        "scene_transforms": [
          [
            "split",
            "matrix(1, 0, 0, 1, 0, 37.6477)"
          ],
          [
            "split",
            "matrix(1, 0, 0, 1, 0, 75.2953)"
          ]
        ]
      },
      {
        "time_s": 1.433,
        "chip_phase_sample": {
          "point": [
            180,
            555
          ],
          "rgb": [
            159,
            183,
            248
          ]
        },
        "chip_face": {
          "point": [
            184,
            423
          ],
          "rgb": [
            21,
            67,
            232
          ]
        },
        "chip_dark_edge": {
          "point": [
            180,
            427
          ],
          "rgb": [
            11,
            40,
            142
          ]
        },
        "scene_transforms": [
          [
            "split",
            "matrix(1, 0, 0, 1, 0, -7.67983)"
          ],
          [
            "split",
            "matrix(1, 0, 0, 1, 0, -15.3597)"
          ]
        ]
      },
      {
        "time_s": 2,
        "chip_phase_sample": {
          "point": [
            180,
            555
          ],
          "rgb": [
            199,
            217,
            253
          ]
        },
        "chip_face": {
          "point": [
            176,
            443
          ],
          "rgb": [
            21,
            67,
            232
          ]
        },
        "chip_dark_edge": {
          "point": [
            172,
            451
          ],
          "rgb": [
            11,
            40,
            142
          ]
        },
        "scene_transforms": [
          [
            "split",
            "matrix(1, 0, 0, 1, 0, 2.6716)"
          ],
          [
            "split",
            "matrix(1, 0, 0, 1, 0, 5.3432)"
          ]
        ]
      },
      {
        "time_s": 3.433,
        "chip_phase_sample": {
          "point": [
            180,
            555
          ],
          "rgb": [
            21,
            67,
            232
          ]
        },
        "chip_face": {
          "point": [
            172,
            535
          ],
          "rgb": [
            21,
            67,
            232
          ]
        },
        "chip_dark_edge": {
          "point": [
            176,
            539
          ],
          "rgb": [
            11,
            40,
            142
          ]
        },
        "scene_transforms": [
          [
            "split",
            "matrix(1, 0, 0, 1, 0, 47.9991)"
          ],
          [
            "split",
            "matrix(1, 0, 0, 1, 0, 95.9982)"
          ]
        ]
      },
      {
        "time_s": 4,
        "chip_phase_sample": {
          "point": [
            180,
            555
          ],
          "rgb": [
            255,
            255,
            255
          ]
        },
        "chip_face": {
          "point": [
            180,
            511
          ],
          "rgb": [
            21,
            67,
            232
          ]
        },
        "chip_dark_edge": {
          "point": [
            176,
            519
          ],
          "rgb": [
            11,
            40,
            142
          ]
        },
        "scene_transforms": [
          [
            "split",
            "matrix(1, 0, 0, 1, 0, 37.6477)"
          ],
          [
            "split",
            "matrix(1, 0, 0, 1, 0, 75.2953)"
          ]
        ]
      },
      {
        "time_s": 5,
        "chip_phase_sample": {
          "point": [
            180,
            555
          ],
          "rgb": [
            210,
            226,
            255
          ]
        },
        "chip_face": {
          "point": [
            184,
            435
          ],
          "rgb": [
            21,
            67,
            232
          ]
        },
        "chip_dark_edge": {
          "point": [
            180,
            439
          ],
          "rgb": [
            11,
            40,
            142
          ]
        },
        "scene_transforms": [
          [
            "split",
            "matrix(1, 0, 0, 1, 0, -1.50153)"
          ],
          [
            "split",
            "matrix(1, 0, 0, 1, 0, -3.00306)"
          ]
        ]
      },
      {
        "time_s": 10,
        "chip_phase_sample": {
          "point": [
            180,
            555
          ],
          "rgb": [
            199,
            217,
            253
          ]
        },
        "chip_face": {
          "point": [
            176,
            443
          ],
          "rgb": [
            21,
            67,
            232
          ]
        },
        "chip_dark_edge": {
          "point": [
            172,
            451
          ],
          "rgb": [
            11,
            40,
            142
          ]
        },
        "scene_transforms": [
          [
            "split",
            "matrix(1, 0, 0, 1, 0, 2.6716)"
          ],
          [
            "split",
            "matrix(1, 0, 0, 1, 0, 5.3432)"
          ]
        ]
      }
    ]
  }
};

// 인계본 r6-reference-measurements.json layouts의 조작 상자(보이는 running 상태).
export const MOTION_CONTROL = Object.freeze({
  '1440x900': [1274, 37.796875, 46, 46],
  '1280x720': [1154, 30.234375, 46, 46],
  '390x844': [321.625, 14, 44, 44],
  '360x740': [292, 14, 44, 44],
});

export function matrixTranslateY(matrix) {
  const match = /matrix\(([^)]+)\)/.exec(String(matrix ?? ''));
  if (!match) return null;
  const parts = match[1].split(',').map(Number);
  return Number.isFinite(parts[5]) ? parts[5] : null;
}

export function parseCssRgb(css) {
  const parts = String(css ?? '').match(/[\d.]+/g)?.map(Number) ?? [];
  return parts.slice(0, 3);
}

export function maxChannelDelta(actual, expected) {
  return Math.max(...actual.slice(0, 3).map((value, index) => Math.abs(value - expected[index])));
}

function installMotionProbe(config) {
  if (window.__v3MotionProbe) return;
  const state = {
    createdAt: performance.now(),
    states: [],
    animations: [],
    calls: { play: [], pause: [], cancel: [] },
    shifts: [],
    errors: [],
    listenerStacks: [],
    visibility: {
      controlled: Boolean(config.visibilityControl),
      initial: config.initialVisibility ?? 'visible',
      changes: [],
    },
  };

  const root = () => document.documentElement;
  const describeButton = () => {
    const button = document.querySelector('.motion-toggle');
    if (!button) return null;
    return {
      hidden: button.hasAttribute('hidden'),
      visible: typeof button.checkVisibility === 'function'
        ? button.checkVisibility({ visibilityProperty: true })
        : !button.hasAttribute('hidden'),
      pressed: button.getAttribute('aria-pressed'),
      title: button.getAttribute('title'),
    };
  };
  const recordState = (source) => {
    const html = root();
    state.states.push({
      t: performance.now(),
      bg: html?.getAttribute('data-bg') ?? null,
      reason: html?.getAttribute('data-bg-reason') ?? null,
      button: describeButton(),
      source,
    });
  };

  recordState('init');
  try {
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        if (record.attributeName === 'data-bg' || record.attributeName === 'data-bg-reason') recordState('mutation');
      }
    });
    observer.observe(document, {
      attributes: true,
      subtree: true,
      attributeFilter: ['data-bg', 'data-bg-reason'],
    });
  } catch (error) {
    state.errors.push(`observer:${String(error)}`);
  }

  const nativeAnimate = Element.prototype.animate;
  if (typeof nativeAnimate === 'function') {
    Element.prototype.animate = function animateProbe(...args) {
      const animation = nativeAnimate.apply(this, args);
      try {
        const options = args[1] ?? {};
        state.animations.push({
          t: performance.now(),
          target: this.getAttribute?.('data-a') ?? null,
          cue: this.getAttribute?.('data-cue') ?? null,
          keyframes: Array.isArray(args[0]) ? args[0].length : null,
          options: {
            duration: options.duration ?? null,
            iterations: String(options.iterations ?? ''),
            fill: options.fill ?? null,
            delay: options.delay ?? null,
          },
        });
      } catch (error) {
        state.errors.push(`animate:${String(error)}`);
      }
      return animation;
    };
  }

  const nativeAddEventListener = EventTarget.prototype.addEventListener;
  EventTarget.prototype.addEventListener = function addEventListenerProbe(type, listener, options) {
    try {
      if (['wheel', 'touchstart', 'touchmove', 'touchend', 'touchcancel', 'scroll', 'pointerdown', 'pointermove', 'pointerup', 'pointercancel'].includes(String(type))) {
        state.listenerStacks.push({
          t: performance.now(),
          type: String(type),
          capture: Boolean(typeof options === 'boolean' ? options : options?.capture),
          stack: String(new Error().stack ?? ''),
        });
      }
    } catch (error) {
      state.errors.push(`addEventListener:${String(error)}`);
    }
    return nativeAddEventListener.call(this, type, listener, options);
  };

  const wrapAnimation = (name) => {
    const native = typeof Animation !== 'undefined' ? Animation.prototype[name] : null;
    if (typeof native !== 'function') return;
    Animation.prototype[name] = function animationProbe(...args) {
      try {
        const target = this.effect?.target;
        state.calls[name].push({
          t: performance.now(),
          currentTime: this.currentTime,
          playState: this.playState,
          target: target?.getAttribute?.('data-a') ?? null,
          cue: target?.getAttribute?.('data-cue') ?? null,
        });
      } catch (error) {
        state.errors.push(`${name}:${String(error)}`);
      }
      return native.apply(this, args);
    };
  };
  wrapAnimation('play');
  wrapAnimation('pause');
  wrapAnimation('cancel');

  try {
    if (typeof PerformanceObserver === 'function' && PerformanceObserver.supportedEntryTypes?.includes('layout-shift')) {
      const observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          if (!entry.hadRecentInput) state.shifts.push({ value: entry.value, t: entry.startTime });
        }
      });
      observer.observe({ type: 'layout-shift', buffered: true });
    }
  } catch (error) {
    state.errors.push(`layout-shift:${String(error)}`);
  }

  if (config.visibilityControl) {
    let current = config.initialVisibility === 'hidden' ? 'hidden' : 'visible';
    try {
      Object.defineProperty(Document.prototype, 'visibilityState', {
        configurable: true,
        get() { return current; },
      });
      Object.defineProperty(Document.prototype, 'hidden', {
        configurable: true,
        get() { return current === 'hidden'; },
      });
      window.__v3SetVisibility = (next) => {
        current = next === 'hidden' ? 'hidden' : 'visible';
        state.visibility.changes.push({ t: performance.now(), value: current });
        document.dispatchEvent(new Event('visibilitychange'));
      };
    } catch (error) {
      state.errors.push(`visibility:${String(error)}`);
    }
  }

  const snapshot = () => ({
    createdAt: state.createdAt,
    states: state.states.map((entry) => ({ ...entry, button: entry.button ? { ...entry.button } : null })),
    animations: state.animations.map((entry) => ({ ...entry, options: { ...entry.options } })),
    calls: {
      play: state.calls.play.map((entry) => ({ ...entry })),
      pause: state.calls.pause.map((entry) => ({ ...entry })),
      cancel: state.calls.cancel.map((entry) => ({ ...entry })),
    },
    shifts: state.shifts.map((entry) => ({ ...entry })),
    errors: [...state.errors],
    listenerStacks: state.listenerStacks.map((entry) => ({ ...entry })),
    visibility: {
      ...state.visibility,
      changes: state.visibility.changes.map((entry) => ({ ...entry })),
    },
  });

  window.__v3MotionProbe = { snapshot };
}

export async function addMotionProbe(target, options = {}) {
  await addInstrumentation(target, { plates: options.plates ?? MOTION_PLATES, maxSamples: options.maxSamples ?? 20000 });
  await target.addInitScript(installMotionProbe, {
    visibilityControl: Boolean(options.visibilityControl),
    initialVisibility: options.initialVisibility ?? 'visible',
  });
}

export async function readMotionProbe(target) {
  const probe = await target.evaluate(() => window.__v3MotionProbe?.snapshot() ?? null);
  const instrumentation = await readInstrumentation(target);
  return { probe, instrumentation };
}

// 제품이 등록한 휠·터치·스크롤·포인터 리스너. 검사 도구(Playwright)가 클릭할 때 직접 다는 것은 뺀다.
export const productForbiddenListeners = (probe) =>
  probe.listenerStacks.filter((entry) => !/InjectedScript|addHitTargetInterceptorListeners/.test(entry.stack));

export async function sampleScreenshotColors(page, points) {
  const png = (await page.screenshot({ scale: 'css' })).toString('base64');
  return page.evaluate(async ({ png: data, points: samples }) => {
    const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
    const context = new OffscreenCanvas(image.width, image.height).getContext('2d');
    context.drawImage(image, 0, 0);
    return samples.map(({ x, y }) => {
      const pixel = context.getImageData(Math.floor(x), Math.floor(y), 1, 1).data;
      return [pixel[0], pixel[1], pixel[2], pixel[3]];
    });
  }, { png, points });
}

const MIME_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.webp': 'image/webp',
});

const TEXT_EXTENSIONS = new Set(['.html', '.css', '.js', '.svg']);

// T008(f) 로컬 모델: Git 게시 바이트(LF 텍스트)를 Pages MIME과 gzip으로 제공하는 캐시 없는 서버.
export async function startGzipPagesServer({ root, port = 0 } = {}) {
  const docsRoot = resolve(root ?? 'docs');
  const requests = [];
  const server = createServer((req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const relative = decodeURIComponent(url.pathname).replace(/^\/+/, '');
      const normalized = relative === '' ? 'index.html' : relative;
      if (normalized.includes('..')) {
        res.writeHead(403).end('forbidden');
        return;
      }
      const filePath = resolve(docsRoot, normalized);
      if (!filePath.startsWith(resolve(docsRoot)) || !existsSync(filePath) || !statSync(filePath).isFile()) {
        requests.push({ path: url.pathname, status: 404, encoding: null, rawBytes: 0, sentBytes: 0 });
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }).end('not found');
        return;
      }
      const extension = /\.[a-z0-9]+$/i.exec(normalized)?.[0]?.toLowerCase() ?? '';
      const type = MIME_TYPES[extension] ?? 'application/octet-stream';
      let body = readFileSync(filePath);
      if (TEXT_EXTENSIONS.has(extension)) body = Buffer.from(body.toString('utf8').replace(/\r\n/g, '\n'), 'utf8');
      const acceptsGzip = /\bgzip\b/i.test(String(req.headers['accept-encoding'] ?? ''));
      const compressible = TEXT_EXTENSIONS.has(extension);
      const sent = acceptsGzip && compressible ? gzipSync(body) : body;
      const headers = {
        'Content-Type': type,
        'Content-Length': String(sent.length),
        'Cache-Control': 'no-store',
        Vary: 'Accept-Encoding',
      };
      if (acceptsGzip && compressible) headers['Content-Encoding'] = 'gzip';
      requests.push({
        path: url.pathname,
        status: 200,
        encoding: headers['Content-Encoding'] ?? null,
        rawBytes: body.length,
        sentBytes: sent.length,
      });
      res.writeHead(200, headers).end(sent);
    } catch (error) {
      requests.push({ path: req.url ?? '', status: 500, encoding: null, rawBytes: 0, sentBytes: 0, error: String(error) });
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' }).end('error');
    }
  });
  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(port, '127.0.0.1', resolveListen);
  });
  const address = server.address();
  return {
    url: `http://127.0.0.1:${address.port}`,
    requests,
    close: () => new Promise((resolveClose, rejectClose) => server.close((error) => (error ? rejectClose(error) : resolveClose()))),
  };
}
