#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Script } from 'node:vm';

// 게시 스크립트(CSS·모션 JS). Node 내장 모듈만 쓴다.
// 원본 LF 정규화(JS는 주석 줄·들여쓰기·빈 줄도 뺀다) → 게시할 바이트의 SHA-256 앞 12자리
// → docs/site.<fp>.css·docs/assets/v3/motion.<fp>.js 쓰기
// → docs/index.html의 stylesheet·module script 참조 갱신 → 새 문서도 공개 중인 문서도 부르지 않는 CSS/JS 삭제.
// 지금 공개 중인 문서가 부르는 파일과 package-lock.json은 건드리지 않는다.

const root = process.cwd();
const docsDir = resolve(root, 'docs');
const assetsDir = join(docsDir, 'assets', 'v3');
const indexPath = join(docsDir, 'index.html');
const cssSourcePath = resolve(root, 'src/site.css');
const jsSourcePath = resolve(root, 'src/motion.js');
// 배경 음악. 원본이 있을 때만 만든다.
const soundSourcePath = resolve(root, 'src/sound.js');

// 공개 중인 문서(마지막으로 받은 origin/main의 index.html)가 부르는 파일 이름.
// 방금 그 문서를 연 브라우저가 캐시가 끝날 때까지 부르므로 이번 공개까지는 남기고, 다음 빌드 때 지운다.
// Git 저장소가 아닌 사본에는 공개본이 없다.
function publishedNames() {
  try {
    const html = execFileSync('git', ['show', 'origin/main:docs/index.html'], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'ignore'] });
    return new Set([...html.matchAll(/\b(?:href|src)="\.\/([^"]+)"/g)].map((match) => match[1].slice(match[1].lastIndexOf('/') + 1)));
  } catch {
    console.warn('공개본(origin/main)을 읽지 못했다. 공개 중인 CSS·JS도 새 문서가 부르지 않으면 지운다');
    return new Set();
  }
}

const toLf = (text) => text.replace(/\r\n/g, '\n');
const hash12 = (bytes) => createHash('sha256').update(bytes).digest('hex').slice(0, 12);

// 모듈에서 주석 줄·들여쓰기·빈 줄만 뺀다. 이름과 줄 나눔은 그대로다.
// 문자열이나 블록 주석이 줄을 넘어가면 이 방법으로 뜻이 바뀔 수 있으므로 그런 원본은 받지 않는다.
function stripModule(source, label = 'src/motion.js') {
  if (source.includes('/*')) throw new Error(`${label}: 블록 주석은 줄 단위로 뺄 수 없다. 줄 주석(//)을 쓴다`);
  const lines = source.split('\n');
  // 줄마다 붙이는 이 꼬리는 코드에서는 주석이고, 문자열이나 템플릿 안에서는 문법 오류다.
  const probe = lines.map((line) => `${line} //\${)`).join('\n');
  try {
    new Script(`'use strict';${probe}`, { filename: label });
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

let soundName = null;
if (existsSync(soundSourcePath)) {
  const soundBytes = Buffer.from(stripModule(toLf(readFileSync(soundSourcePath, 'utf8')), 'src/sound.js'), 'utf8');
  soundName = `sound.${hash12(soundBytes)}.js`;
  const soundTag = /(<script\b[^>]*\bsrc="\.\/assets\/v3\/)sound\.[0-9a-f]{12}\.js"/i;
  if (!soundTag.test(html)) {
    console.error('docs/index.html에 배경 음악 script가 없습니다');
    process.exit(1);
  }
  writeFileSync(join(assetsDir, soundName), soundBytes);
  html = html.replace(soundTag, (match, head) => `${head}${soundName}"`);
  console.log(`build sound: assets/v3/${soundName} (${soundBytes.length} bytes)`);
}

if (html.includes('\r')) {
  console.error('docs/index.html LF 정규화 실패');
  process.exit(1);
}
writeFileSync(indexPath, Buffer.from(html, 'utf8'));

const published = publishedNames();
const removedCss = [];
for (const name of readdirSync(docsDir)) {
  if (!/^site\.[0-9a-f]{12}\.css$/.test(name)) continue;
  if (name === cssOutputName || published.has(name)) continue;
  unlinkSync(join(docsDir, name));
  removedCss.push(name);
}

const removedJs = [];
if (existsSync(assetsDir)) {
  for (const name of readdirSync(assetsDir)) {
    if (!/^(?:motion|sound)\.[0-9a-f]{12}\.js$/.test(name)) continue;
    if (name === jsOutputName || name === soundName || published.has(name)) continue;
    unlinkSync(join(assetsDir, name));
    removedJs.push(name);
  }
}

console.log(`build css: ${cssOutputName} (${cssBytes.length} bytes, sha256 ${cssFp})`);
console.log(`build js: assets/v3/${jsOutputName} (${jsBytes.length} bytes, sha256 ${jsFp})`);
if (removedCss.length > 0) console.log(`removed stale CSS: ${removedCss.join(', ')}`);
if (removedJs.length > 0) console.log(`removed stale JS: ${removedJs.join(', ')}`);
