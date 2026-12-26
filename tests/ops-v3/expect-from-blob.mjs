// T018: 승인 판본 Git blob에서 기대값을 파생해 관찰 DOM·메타데이터·조작·자산 짝을 동적 대조한다.
// 공개 문구를 코드에 하드코딩하지 않는다. 모든 기대값은 정책의 versions[].ref blob에서 실행 때 파생한다.
import { execFileSync } from 'node:child_process';
import { posix } from 'node:path';
import { sha256Hex } from './checkpoint.mjs';
import { mimeTypeFor } from './fixtures-server.mjs';

const VOID_ELEMENTS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr',
]);
const RAW_TEXT_ELEMENTS = new Set(['script', 'style']);

const NAMED_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0',
};

export function decodeEntities(text) {
  return String(text).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, code) => {
    if (code[0] === '#') {
      const numeric = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      try {
        return String.fromCodePoint(numeric);
      } catch {
        return match;
      }
    }
    const named = NAMED_ENTITIES[code.toLowerCase()];
    return named ?? match;
  });
}

export function normalizeText(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

function parseAttributes(raw) {
  const attrs = {};
  const re = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match;
  while ((match = re.exec(raw)) !== null) {
    const name = match[1].toLowerCase();
    const value = match[2] ?? match[3] ?? match[4] ?? '';
    attrs[name] = decodeEntities(value);
  }
  return attrs;
}

export function parseHtml(html) {
  const source = String(html ?? '');
  const root = { type: 'element', tag: '#document', attrs: {}, children: [] };
  const stack = [root];
  const top = () => stack[stack.length - 1];
  let i = 0;
  while (i < source.length) {
    const lt = source.indexOf('<', i);
    if (lt < 0) {
      if (i < source.length) top().children.push({ type: 'text', value: decodeEntities(source.slice(i)) });
      break;
    }
    if (lt > i) top().children.push({ type: 'text', value: decodeEntities(source.slice(i, lt)) });
    if (source.startsWith('<!--', lt)) {
      const end = source.indexOf('-->', lt + 4);
      i = end < 0 ? source.length : end + 3;
      continue;
    }
    if (source.startsWith('<!', lt) || source.startsWith('<?', lt)) {
      const end = source.indexOf('>', lt + 2);
      i = end < 0 ? source.length : end + 1;
      continue;
    }
    if (source[lt + 1] === '/') {
      const end = source.indexOf('>', lt + 2);
      if (end < 0) break;
      const name = source.slice(lt + 2, end).trim().toLowerCase().split(/\s+/)[0];
      for (let s = stack.length - 1; s >= 1; s -= 1) {
        if (stack[s].tag === name) {
          stack.length = s;
          break;
        }
      }
      i = end + 1;
      continue;
    }
    let j = lt + 1;
    let quote = null;
    while (j < source.length) {
      const ch = source[j];
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        break;
      }
      j += 1;
    }
    if (j >= source.length) break;
    const rawTag = source.slice(lt + 1, j);
    i = j + 1;
    const selfClosing = /\/\s*$/.test(rawTag);
    const tagContent = selfClosing ? rawTag.replace(/\/\s*$/, '') : rawTag;
    const nameMatch = /^([a-zA-Z0-9:-]+)/.exec(tagContent);
    if (!nameMatch) continue;
    const tag = nameMatch[1].toLowerCase();
    const attrs = parseAttributes(tagContent.slice(nameMatch[0].length));
    const node = { type: 'element', tag, attrs, children: [] };
    top().children.push(node);
    if (RAW_TEXT_ELEMENTS.has(tag) && !selfClosing) {
      const closeRe = new RegExp(`</${tag}\\s*>`, 'i');
      const rest = source.slice(i);
      const closeMatch = closeRe.exec(rest);
      const content = closeMatch ? rest.slice(0, closeMatch.index) : rest;
      if (content) node.children.push({ type: 'text', value: content });
      i = closeMatch ? i + closeMatch.index + closeMatch[0].length : source.length;
      continue;
    }
    if (!selfClosing && !VOID_ELEMENTS.has(tag)) stack.push(node);
  }
  return root;
}

function findAll(node, predicate, out = []) {
  if (!node) return out;
  if (node.type === 'element' && predicate(node)) out.push(node);
  for (const child of node.children ?? []) findAll(child, predicate, out);
  return out;
}

function textOf(node, { skipAriaHidden = false } = {}) {
  let out = '';
  const walk = (current) => {
    if (!current) return;
    if (current.type === 'text') {
      out += current.value;
      return;
    }
    if (current.type !== 'element') return;
    if (current.tag !== '#document') {
      if (['script', 'style', 'noscript', 'template'].includes(current.tag)) return;
      if (skipAriaHidden && current.attrs['aria-hidden'] === 'true') return;
    }
    for (const child of current.children ?? []) walk(child);
  };
  walk(node);
  return out;
}

function isControlElement(node) {
  if (node.tag === 'button') return true;
  if (node.attrs.role === 'button') return true;
  if (Object.prototype.hasOwnProperty.call(node.attrs, 'data-motion-control')) return true;
  if (node.tag === 'input') {
    const type = (node.attrs.type ?? '').toLowerCase();
    return type === 'button' || type === 'submit' || type === 'reset';
  }
  return false;
}

export function extractFactsFromHtml(html) {
  const tree = parseHtml(html);
  const titleNode = findAll(tree, (node) => node.tag === 'title')[0];
  const title = normalizeText(titleNode ? textOf(titleNode) : '');
  const meta = {};
  for (const node of findAll(tree, (n) => n.tag === 'meta')) {
    const key = node.attrs.name ?? node.attrs.property;
    if (!key) continue;
    meta[key] = node.attrs.content ?? '';
  }
  const body = findAll(tree, (node) => node.tag === 'body')[0] ?? tree;
  const bodyText = normalizeText(textOf(body));
  const links = findAll(tree, (node) => node.tag === 'a' && Object.prototype.hasOwnProperty.call(node.attrs, 'href'))
    .map((node) => ({
      href: node.attrs.href,
      name: normalizeText(node.attrs['aria-label'] ?? textOf(node, { skipAriaHidden: true })),
    }));
  const controls = findAll(tree, isControlElement).map((node) => ({
    tag: node.tag,
    text: normalizeText(textOf(node, { skipAriaHidden: true })),
    ariaLabel: node.attrs['aria-label'] ?? null,
  }));
  const stylesheets = findAll(
    tree,
    (node) => node.tag === 'link'
      && (node.attrs.rel ?? '').toLowerCase().split(/\s+/).includes('stylesheet')
      && node.attrs.href,
  ).map((node) => node.attrs.href);
  const scripts = findAll(tree, (node) => node.tag === 'script' && node.attrs.src).map((node) => node.attrs.src);
  return {
    title,
    meta,
    bodyText,
    links,
    controls,
    assets: { stylesheets, scripts },
  };
}

// page.evaluate에 그대로 넘기는 브라우저 측 관찰 함수. extractFactsFromHtml과 같은 정규화를 쓴다.
export function extractObservedFactsInPage() {
  const norm = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();
  const excluded = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE']);
  const textOf = (node, skipAriaHidden) => {
    let out = '';
    const walk = (current) => {
      if (!current) return;
      if (current.nodeType === 3) {
        out += current.nodeValue ?? '';
        return;
      }
      if (current.nodeType !== 1) return;
      if (excluded.has(current.tagName)) return;
      if (skipAriaHidden && current.getAttribute('aria-hidden') === 'true') return;
      for (const child of current.childNodes) walk(child);
    };
    walk(node);
    return out;
  };
  const titleEl = document.querySelector('title');
  const title = norm(titleEl ? textOf(titleEl, false) : '');
  const meta = {};
  for (const el of document.querySelectorAll('meta[name], meta[property]')) {
    const key = el.getAttribute('name') ?? el.getAttribute('property');
    if (!key) continue;
    meta[key] = el.getAttribute('content') ?? '';
  }
  const bodyText = norm(textOf(document.body, false));
  const links = Array.from(document.querySelectorAll('a[href]')).map((a) => ({
    href: a.getAttribute('href'),
    name: norm(a.getAttribute('aria-label') ?? textOf(a, true)),
  }));
  const controls = Array.from(document.querySelectorAll(
    'button, [role="button"], [data-motion-control], input[type="button"], input[type="submit"], input[type="reset"]',
  )).map((el) => ({
    tag: el.tagName.toLowerCase(),
    text: norm(textOf(el, true)),
    ariaLabel: el.getAttribute('aria-label') ?? null,
  }));
  const stylesheets = Array.from(document.querySelectorAll('link[rel~="stylesheet"][href]'))
    .map((el) => el.getAttribute('href'));
  const scripts = Array.from(document.querySelectorAll('script[src]')).map((el) => el.getAttribute('src'));
  return {
    title,
    meta,
    bodyText,
    links,
    controls,
    assets: { stylesheets, scripts },
    dataBg: document.documentElement.getAttribute('data-bg') ?? null,
    dataBgReason: document.documentElement.getAttribute('data-bg-reason') ?? null,
  };
}

const gitTreeCache = new Map();

function gitTreeFor(repo, ref) {
  const key = `${repo}|${ref}`;
  if (gitTreeCache.has(key)) return gitTreeCache.get(key);
  let output;
  try {
    output = execFileSync('git', ['-C', repo, 'ls-tree', '-r', '-z', ref], { maxBuffer: 64 * 1024 * 1024 });
  } catch (error) {
    throw new Error(`git ls-tree ${ref} failed: ${String(error.message ?? error).split('\n')[0]}`);
  }
  const map = new Map();
  for (const entry of output.toString('utf8').split('\0')) {
    if (!entry) continue;
    const tab = entry.indexOf('\t');
    if (tab < 0) continue;
    const [mode, type, object] = entry.slice(0, tab).split(' ');
    if (type !== 'blob') continue;
    map.set(entry.slice(tab + 1), object);
  }
  gitTreeCache.set(key, map);
  return map;
}

export function getGitBlob(repo, ref, path) {
  if (typeof repo !== 'string' || !repo) throw new Error('policy.gitRepo is required');
  if (typeof ref !== 'string' || !ref) throw new Error('version ref is required');
  if (typeof path !== 'string' || !path || path.startsWith('-') || path.split('/').includes('..')) {
    throw new Error(`invalid git path: ${path}`);
  }
  // Windows MAX_PATH 회피: <ref>:<path> 인자를 git에 넘기지 않고 트리에서 blob 객체를 찾은 뒤 cat-file로 읽는다.
  const object = gitTreeFor(repo, ref).get(path);
  if (!object) throw new Error(`git path not found: ${ref}:${path}`);
  try {
    return execFileSync('git', ['-C', repo, 'cat-file', 'blob', object], { maxBuffer: 64 * 1024 * 1024 });
  } catch (error) {
    throw new Error(`git cat-file blob ${object} failed: ${String(error.message ?? error).split('\n')[0]}`);
  }
}

const versionDocumentCache = new Map();

export function deriveVersionDocument(policy, versionId) {
  const version = policy?.versions?.[versionId];
  if (!version || typeof version.ref !== 'string' || !version.ref) {
    throw new Error(`unknown version: ${versionId}`);
  }
  const documentPath = version.documentPath ?? policy.documentPath ?? 'docs/index.html';
  const key = `${policy.gitRepo}|${version.ref}|${documentPath}`;
  if (versionDocumentCache.has(key)) return versionDocumentCache.get(key);
  const bytes = getGitBlob(policy.gitRepo, version.ref, documentPath);
  const html = bytes.toString('utf8');
  const facts = extractFactsFromHtml(html);
  const documentSha256 = sha256Hex(bytes);
  const documentDir = posix.dirname(documentPath);
  const assets = [];
  for (const [kind, hrefs] of [['stylesheet', facts.assets.stylesheets], ['script', facts.assets.scripts]]) {
    for (const href of hrefs) {
      const resolved = resolveAssetPath(documentPath, documentDir, href);
      if (!resolved) continue;
      let sha256 = null;
      let error = null;
      try {
        sha256 = sha256Hex(getGitBlob(policy.gitRepo, version.ref, resolved.path));
      } catch (caught) {
        error = String(caught.message ?? caught);
      }
      assets.push({
        kind,
        href,
        path: resolved.path,
        urlPath: resolved.urlPath,
        mime: mimeTypeFor(resolved.path),
        sha256,
        error,
      });
    }
  }
  const derived = { versionId, ref: version.ref, path: documentPath, documentSha256, facts, assets };
  versionDocumentCache.set(key, derived);
  return derived;
}

function resolveAssetPath(documentPath, documentDir, href) {
  const raw = String(href ?? '').trim();
  if (!raw || raw.startsWith('#') || /^(data|blob|mailto|javascript):/i.test(raw) || raw.startsWith('//')) return null;
  if (/^https?:\/\//i.test(raw)) return null;
  const withoutSuffix = raw.split('#')[0].split('?')[0];
  let relative;
  if (withoutSuffix.startsWith('/')) relative = withoutSuffix.replace(/^\/+/, '');
  else relative = posix.join(documentDir, withoutSuffix);
  const normalized = posix.normalize(relative);
  if (normalized.startsWith('..') || normalized === '.' || normalized.startsWith('/')) return null;
  let urlPath;
  try {
    urlPath = new URL(raw, 'http://127.0.0.1/').pathname;
  } catch {
    return null;
  }
  return { path: normalized, urlPath };
}

export function compareFacts(expected, observed) {
  const mismatches = [];
  if (expected.title !== observed.title) {
    mismatches.push({ field: 'title', expected: expected.title, actual: observed.title });
  }
  const metaKeys = [...new Set([...Object.keys(expected.meta ?? {}), ...Object.keys(observed.meta ?? {})])].sort();
  for (const key of metaKeys) {
    const expectedValue = expected.meta?.[key];
    const actualValue = observed.meta?.[key];
    if (expectedValue !== actualValue) {
      mismatches.push({ field: 'meta', key, expected: expectedValue ?? null, actual: actualValue ?? null });
    }
  }
  if (expected.bodyText !== observed.bodyText) {
    mismatches.push({ field: 'bodyText', expected: expected.bodyText, actual: observed.bodyText });
  }
  if (JSON.stringify(expected.links ?? []) !== JSON.stringify(observed.links ?? [])) {
    mismatches.push({ field: 'links', expected: expected.links ?? [], actual: observed.links ?? [] });
  }
  if (JSON.stringify(expected.controls ?? []) !== JSON.stringify(observed.controls ?? [])) {
    mismatches.push({ field: 'controls', expected: expected.controls ?? [], actual: observed.controls ?? [] });
  }
  if (JSON.stringify(expected.assets ?? {}) !== JSON.stringify(observed.assets ?? {})) {
    mismatches.push({ field: 'assets', expected: expected.assets ?? {}, actual: observed.assets ?? {} });
  }
  return mismatches;
}

export function compareAssets(versionDocument, observedResponses = []) {
  const mismatches = [];
  for (const asset of versionDocument.assets) {
    const response = observedResponses.find((item) => item.pathname === asset.urlPath);
    if (!response) {
      mismatches.push({ field: 'assets.missing', href: asset.href, urlPath: asset.urlPath });
      continue;
    }
    if (response.status !== 200) {
      mismatches.push({ field: 'assets.status', href: asset.href, expected: 200, actual: response.status });
    }
    const contentType = response.contentType ?? response.headers?.['content-type'] ?? null;
    if (contentType !== asset.mime) {
      mismatches.push({ field: 'assets.mime', href: asset.href, expected: asset.mime, actual: contentType });
    }
    if (asset.sha256 && response.bodySha256 !== asset.sha256) {
      mismatches.push({
        field: 'assets.content',
        href: asset.href,
        path: asset.path,
        expectedSha256: asset.sha256,
        actualSha256: response.bodySha256 ?? null,
      });
    }
  }
  return mismatches;
}

export function evaluateObservation(policy, observation) {
  const stage = observation.stage ?? null;
  const allowedVersions = policy?.stages?.[stage]?.allowedVersions ?? [];
  const observedSha = observation.document?.sha256 ?? null;
  let matchedVersion = null;
  let matchedDocument = null;
  if (observedSha) {
    for (const versionId of Object.keys(policy?.versions ?? {})) {
      try {
        const document = deriveVersionDocument(policy, versionId);
        if (document.documentSha256 === observedSha) {
          matchedVersion = versionId;
          matchedDocument = document;
          break;
        }
      } catch {
        // 버전 blob을 읽지 못하면 다음 판본으로 넘어간다. 최종적으로 unknown version으로 기록된다.
      }
    }
  }
  const stageAllowed = matchedVersion !== null && allowedVersions.includes(matchedVersion);
  let stageReason = null;
  if (matchedVersion === null) stageReason = 'unknown_document_version';
  else if (!stageAllowed) stageReason = stage === 'postExpiry' ? 'stale_document_after_expiry' : 'document_version_not_allowed';

  const domMismatches = [];
  const assetMismatches = [];
  if (matchedDocument) {
    const factsMismatches = compareFacts(matchedDocument.facts, observation.facts ?? {});
    for (const mismatch of factsMismatches) {
      if (mismatch.field === 'assets') assetMismatches.push(mismatch);
      else domMismatches.push(mismatch);
    }
    assetMismatches.push(...compareAssets(matchedDocument, observation.responses ?? []));
  }
  const mismatches = [];
  if (!stageAllowed) {
    mismatches.push({
      field: 'stage',
      stage,
      allowedVersions,
      observedVersion: matchedVersion,
      reason: stageReason,
    });
  }
  mismatches.push(...domMismatches, ...assetMismatches);
  return {
    implemented: true,
    ok: stageAllowed && domMismatches.length === 0 && assetMismatches.length === 0,
    stage,
    allowedVersions,
    observedVersion: matchedVersion,
    observedDocumentSha256: observedSha,
    stageAllowed,
    stageReason,
    expectations: matchedDocument
      ? {
        versionId: matchedVersion,
        ref: matchedDocument.ref,
        path: matchedDocument.path,
        documentSha256: matchedDocument.documentSha256,
        facts: matchedDocument.facts,
        assets: matchedDocument.assets,
      }
      : null,
    domMismatches,
    assetMismatches,
    mismatches,
  };
}

export function compareFactsToVersion(policy, versionId, observedFacts) {
  const versionDocument = deriveVersionDocument(policy, versionId);
  const mismatches = compareFacts(versionDocument.facts, observedFacts ?? {});
  return {
    implemented: true,
    ok: mismatches.length === 0,
    versionId,
    documentSha256: versionDocument.documentSha256,
    expectations: versionDocument.facts,
    mismatches,
  };
}
