#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Script } from 'node:vm';

// V3 게시 지문 스크립트(CSS·모션 JS). Node 내장 모듈만 쓴다.
// 원본 LF 정규화(JS는 주석 줄·들여쓰기·빈 줄도 뺀다) → 게시할 바이트의 SHA-256 앞 12자리
// → docs/site.<fp>.css·docs/assets/v3/motion.<fp>.js 쓰기
// → docs/index.html의 stylesheet·module script 참조 갱신 → 공개한 적 없고 참조도 없는 이전 V3 CSS/JS 삭제.
// V2 8경로와 이미 공개한 파일, package-lock.json은 건드리지 않는다.

const root = process.cwd();
const docsDir = resolve(root, 'docs');
const assetsDir = join(docsDir, 'assets', 'v3');
const indexPath = join(docsDir, 'index.html');
const cssSourcePath = resolve(root, 'src/v3/site.css');
const jsSourcePath = resolve(root, 'src/v3/motion.js');

const LEGACY_PATHS = new Set([
  '.nojekyll',
  'brand.png',
  'site.css',
  'broadcast-controls.webp',
  'site.f641f8f41f65.css',
  'site.180c7ddd8cf2.css',
  'assets/hero-optics.svg',
  'assets/og-image.f068c3df1384.png',
]);

// 이미 공개한 파일 이름. 방금 옛 문서를 연 브라우저가 캐시가 끝날 때까지 부르므로 지우지 않는다.
// 공개본은 마지막으로 받은 origin/main이다. Git 저장소가 아닌 사본에는 공개본이 없다.
function publishedNames() {
  try {
    const paths = execFileSync('git', ['ls-tree', '-r', '--name-only', 'origin/main', 'docs/'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    return new Set(paths.split('\n').map((path) => path.slice(path.lastIndexOf('/') + 1)));
  } catch {
    console.warn('공개본(origin/main)을 읽지 못했다. 이미 공개한 CSS·JS도 참조가 없으면 지운다');
    return new Set();
  }
}

const toLf = (text) => text.replace(/\r\n/g, '\n');
const hash12 = (bytes) => createHash('sha256').update(bytes).digest('hex').slice(0, 12);

// 모듈에서 주석 줄·들여쓰기·빈 줄만 뺀다. 이름과 줄 나눔은 그대로다.
// 문자열이나 블록 주석이 줄을 넘어가면 이 방법으로 뜻이 바뀔 수 있으므로 그런 원본은 받지 않는다.
function stripModule(source) {
  if (source.includes('/*')) throw new Error('src/v3/motion.js: 블록 주석은 줄 단위로 뺄 수 없다. 줄 주석(//)을 쓴다');
  const lines = source.split('\n');
  // 줄마다 붙이는 이 꼬리는 코드에서는 주석이고, 문자열이나 템플릿 안에서는 문법 오류다.
  const probe = lines.map((line) => `${line} //\${)`).join('\n');
  try {
    new Script(`'use strict';${probe}`, { filename: 'src/v3/motion.js' });
  } catch (error) {
    // 스택의 첫 줄이 "파일:줄"이다.
    throw new Error(`${error.stack.split('\n')[0]}: 문법 오류이거나 문자열이 줄을 넘어간다 (${error.message})`);
  }
  return `${lines.map((line) => line.trim()).filter((line) => line && !line.startsWith('//')).join('\n')}\n`;
}

for (const [label, path] of [['CSS', cssSourcePath], ['motion JS', jsSourcePath], ['docs/index.html', indexPath]]) {
  if (!existsSync(path)) {
    console.error(`missing source ${label}: ${path}`);
    process.exit(1);
  }
}

const cssSource = toLf(readFileSync(cssSourcePath, 'utf8'));
const cssBytes = Buffer.from(cssSource, 'utf8');
const cssFp = hash12(cssBytes);
const cssOutputName = `site.${cssFp}.css`;
const cssOutputPath = join(docsDir, cssOutputName);

const jsBytes = Buffer.from(stripModule(toLf(readFileSync(jsSourcePath, 'utf8'))), 'utf8');
const jsFp = hash12(jsBytes);
const jsOutputName = `motion.${jsFp}.js`;
const jsOutputPath = join(assetsDir, jsOutputName);

mkdirSync(assetsDir, { recursive: true });
writeFileSync(cssOutputPath, cssBytes);
writeFileSync(jsOutputPath, jsBytes);

let html = toLf(readFileSync(indexPath, 'utf8'));
const linkPattern = /<link\b[^>]*\brel="stylesheet"[^>]*>/i;
const link = html.match(linkPattern);
if (!link) {
  console.error('docs/index.html에 rel="stylesheet" link가 없습니다');
  process.exit(1);
}
const updatedLink = link[0].replace(/\bhref="[^"]*"/, `href="./${cssOutputName}"`);
if (updatedLink === link[0] && !link[0].includes(`href="./${cssOutputName}"`)) {
  console.error('stylesheet link href를 갱신하지 못했습니다');
  process.exit(1);
}
html = html.replace(linkPattern, updatedLink);

const modulePattern = /<script\b[^>]*\btype="module"[^>]*>/i;
const moduleTags = [...html.matchAll(new RegExp(modulePattern.source, 'gi'))];
if (moduleTags.length !== 1) {
  console.error(`docs/index.html module script가 정확히 1개여야 합니다(현재 ${moduleTags.length})`);
  process.exit(1);
}
const moduleTag = moduleTags[0][0];
const updatedModule = moduleTag.replace(/\bsrc="[^"]*"/, `src="./assets/v3/${jsOutputName}"`);
if (updatedModule === moduleTag && !moduleTag.includes(`src="./assets/v3/${jsOutputName}"`)) {
  console.error('module script src를 갱신하지 못했습니다');
  process.exit(1);
}
html = html.replace(modulePattern, updatedModule);

if (html.includes('\r')) {
  console.error('docs/index.html LF 정규화 실패');
  process.exit(1);
}
writeFileSync(indexPath, Buffer.from(html, 'utf8'));

const published = publishedNames();
const removedCss = [];
for (const name of readdirSync(docsDir)) {
  if (!/^site\.[0-9a-f]{12}\.css$/.test(name)) continue;
  if (name === cssOutputName || LEGACY_PATHS.has(name) || published.has(name)) continue;
  unlinkSync(join(docsDir, name));
  removedCss.push(name);
}

const removedJs = [];
if (existsSync(assetsDir)) {
  for (const name of readdirSync(assetsDir)) {
    if (!/^motion\.[0-9a-f]{12}\.js$/.test(name)) continue;
    if (name === jsOutputName || published.has(name)) continue;
    unlinkSync(join(assetsDir, name));
    removedJs.push(name);
  }
}

console.log(`fingerprint-v3 css: ${cssOutputName} (${cssBytes.length} bytes, sha256 ${cssFp})`);
console.log(`fingerprint-v3 js: assets/v3/${jsOutputName} (${jsBytes.length} bytes, sha256 ${jsFp})`);
if (removedCss.length > 0) console.log(`removed stale V3 CSS: ${removedCss.join(', ')}`);
if (removedJs.length > 0) console.log(`removed stale V3 JS: ${removedJs.join(', ')}`);
