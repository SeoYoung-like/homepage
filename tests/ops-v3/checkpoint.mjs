// T018: append-only 체크포인트 해시 사슬과 원자료 해시 검증.
import { createHash } from 'node:crypto';
import {
  closeSync,
  existsSync,
  fsyncSync,
  openSync,
  readFileSync,
  readdirSync,
  statSync,
  writeSync,
} from 'node:fs';
import { join, relative, sep } from 'node:path';

export function canonicalize(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => canonicalize(item)).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalize(value[key])}`).join(',')}}`;
}

export function sha256Hex(data) {
  return createHash('sha256').update(data).digest('hex');
}

export function sha256File(path) {
  return sha256Hex(readFileSync(path));
}

export function listFiles(evidenceDir, subDir) {
  const root = join(evidenceDir, subDir);
  const entries = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir).sort()) {
      const full = join(dir, name);
      const info = statSync(full);
      if (info.isDirectory()) walk(full);
      else if (info.isFile()) {
        const rel = relative(evidenceDir, full).split(sep).join('/');
        entries.push({ path: rel, sha256: sha256File(full), bytes: info.size });
      }
    }
  };
  if (existsSync(root)) walk(root);
  entries.sort((a, b) => a.path.localeCompare(b.path));
  return entries;
}

export function listRawFiles(evidenceDir) {
  return listFiles(evidenceDir, 'raw');
}

export function checkpointPayload(record) {
  return {
    version: 1,
    index: record.index,
    scheduledSeconds: record.scheduledSeconds,
    scheduledAt: record.scheduledAt,
    actualAt: record.actualAt,
    actualSeconds: record.actualSeconds,
    delaySeconds: record.delaySeconds,
    previousCheckpointHash: record.previousCheckpointHash ?? null,
    rawFiles: record.rawFiles,
  };
}

export function computeCheckpointHash(record) {
  return sha256Hex(canonicalize(checkpointPayload(record)));
}

export function appendCheckpoint({
  evidenceDir,
  checkpointsPath,
  index,
  scheduledSeconds,
  scheduledAt,
  actualAt,
  actualSeconds,
  delaySeconds,
  previousCheckpointHash,
}) {
  const rawFiles = listRawFiles(evidenceDir);
  const record = {
    version: 1,
    index,
    scheduledSeconds,
    scheduledAt,
    actualAt,
    actualSeconds,
    delaySeconds,
    previousCheckpointHash: previousCheckpointHash ?? null,
    rawFiles,
  };
  record.checkpointHash = computeCheckpointHash(record);
  const line = `${JSON.stringify(record)}\n`;
  const fd = openSync(checkpointsPath, 'a');
  try {
    writeSync(fd, line);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  return record;
}

export function readCheckpointLines(checkpointsPath) {
  const text = readFileSync(checkpointsPath, 'utf8');
  return text.split('\n').filter((line) => line.length > 0);
}

export function verifyCheckpointChain({ evidenceDir, checkpointsPath }) {
  let lines;
  try {
    lines = readCheckpointLines(checkpointsPath);
  } catch (error) {
    return {
      ok: false,
      checkpointCount: 0,
      records: [],
      tamper: { detected: true, line: null, field: 'checkpoints', detail: String(error.message ?? error) },
    };
  }
  const records = [];
  let previousHash = null;
  for (let i = 0; i < lines.length; i += 1) {
    const lineNo = i + 1;
    let record;
    try {
      record = JSON.parse(lines[i]);
    } catch (error) {
      return {
        ok: false,
        checkpointCount: lines.length,
        records,
        tamper: { detected: true, line: lineNo, index: i, field: 'json', detail: String(error.message ?? error) },
      };
    }
    if (!record || typeof record !== 'object' || Array.isArray(record)) {
      return {
        ok: false,
        checkpointCount: lines.length,
        records,
        tamper: { detected: true, line: lineNo, index: i, field: 'record', detail: 'checkpoint record must be an object' },
      };
    }
    if (record.index !== i) {
      return {
        ok: false,
        checkpointCount: lines.length,
        records,
        tamper: { detected: true, line: lineNo, index: i, field: 'index', expected: i, actual: record.index },
      };
    }
    if ((record.previousCheckpointHash ?? null) !== previousHash) {
      return {
        ok: false,
        checkpointCount: lines.length,
        records,
        tamper: {
          detected: true,
          line: lineNo,
          index: i,
          field: 'previousCheckpointHash',
          expected: previousHash,
          actual: record.previousCheckpointHash ?? null,
        },
      };
    }
    const expectedHash = computeCheckpointHash(record);
    if (record.checkpointHash !== expectedHash) {
      return {
        ok: false,
        checkpointCount: lines.length,
        records,
        tamper: {
          detected: true,
          line: lineNo,
          index: i,
          field: 'checkpointHash',
          expected: expectedHash,
          actual: record.checkpointHash ?? null,
        },
      };
    }
    if (!Array.isArray(record.rawFiles)) {
      return {
        ok: false,
        checkpointCount: lines.length,
        records,
        tamper: { detected: true, line: lineNo, index: i, field: 'rawFiles', detail: 'rawFiles must be an array' },
      };
    }
    for (const entry of record.rawFiles) {
      if (!entry || typeof entry.path !== 'string') {
        return {
          ok: false,
          checkpointCount: lines.length,
          records,
          tamper: { detected: true, line: lineNo, index: i, field: 'rawFiles', detail: 'raw file entry missing path' },
        };
      }
      const full = join(evidenceDir, ...entry.path.split('/'));
      let actual = null;
      try {
        actual = sha256File(full);
      } catch {
        actual = null;
      }
      if (actual !== entry.sha256) {
        return {
          ok: false,
          checkpointCount: lines.length,
          records,
          tamper: {
            detected: true,
            line: lineNo,
            index: i,
            field: 'rawFiles',
            path: entry.path,
            expected: entry.sha256 ?? null,
            actual,
          },
        };
      }
    }
    previousHash = record.checkpointHash;
    records.push(record);
  }
  return { ok: true, checkpointCount: records.length, records, tamper: null };
}

export function buildManifest({ evidenceDir, extraPaths = [] }) {
  const paths = [];
  const add = (path) => {
    if (!paths.includes(path) && existsSync(join(evidenceDir, ...path.split('/')))) paths.push(path);
  };
  add('policy.json');
  for (const entry of listRawFiles(evidenceDir)) add(entry.path);
  add('checkpoints.jsonl');
  for (const path of extraPaths) add(path);
  paths.sort();
  return paths.map((path) => {
    const full = join(evidenceDir, ...path.split('/'));
    const info = statSync(full);
    return { path, sha256: sha256File(full), bytes: info.size };
  });
}

export function verifyManifest({ evidenceDir, manifest }) {
  if (!manifest || !Array.isArray(manifest.files)) {
    return { ok: false, tamper: { detected: true, field: 'manifest', detail: 'missing or invalid manifest' } };
  }
  for (const entry of manifest.files) {
    const full = join(evidenceDir, ...String(entry.path).split('/'));
    let actual = null;
    try {
      actual = sha256File(full);
    } catch {
      actual = null;
    }
    if (actual !== entry.sha256) {
      return {
        ok: false,
        tamper: { detected: true, field: 'manifest', path: entry.path, expected: entry.sha256 ?? null, actual },
      };
    }
  }
  return { ok: true, tamper: null };
}
