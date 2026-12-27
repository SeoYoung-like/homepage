# BlueSEO 홈페이지

AI-Native Developer BlueSEO를 소개하는 한 페이지 홈페이지입니다. 움직이는 AI 칩 그림을 라이브러리 없이 SVG와 브라우저 기본 기능만으로 만들었습니다.

**[홈페이지 보기](https://seoyoung-like.github.io/homepage/)** · **[만든 과정 보기](portfolio/README.md)**

[![홈페이지 첫 화면. 왼쪽에 BlueSEO 소개, 오른쪽에 세 층으로 나뉜 파란 AI 칩이 있습니다.](portfolio/images/v3.webp)](https://seoyoung-like.github.io/homepage/)

## 특징

- **가볍습니다.** 첫 방문에 받는 파일은 HTML, CSS, JavaScript, 아이콘을 합쳐 약 17 KB(gzip)입니다. 실행 라이브러리와 웹 글꼴을 쓰지 않습니다.
- **움직임이 실패해도 읽을 수 있습니다.** 칩은 HTML에 들어 있어 JavaScript가 꺼져 있거나 파일을 못 받아도 멈춘 그림과 본문이 그대로 보입니다.
- **움직임을 끌 수 있습니다.** 정지 버튼이 있고, 기기의 '움직임 줄이기' 설정을 따릅니다.
- **키보드로도 쓸 수 있습니다.** 본문 바로가기, 뚜렷한 포커스 표시, 글자 200% 확대를 검사합니다.
- **PC와 휴대폰에 맞춥니다.** 칩은 PC에서 초당 60번, 휴대폰에서 30번 움직이고, 화면 밖으로 나가면 쉽니다.

## 기술

| 구분 | 사용한 것 |
|---|---|
| 화면 | HTML, CSS, SVG |
| 움직임 | JavaScript, Web Animations API |
| 빌드 | Node.js 스크립트 하나(내장 모듈만 사용) |
| 검사 | Playwright(Chromium과 Chrome, 네 가지 화면 크기) |
| 공개 | GitHub Pages |

## 폴더

```text
docs/          공개되는 사이트. GitHub Pages가 이 폴더를 그대로 보여 줍니다
src/           CSS와 움직임 코드의 원본
scripts/       원본을 docs/에 넣는 빌드
tests/
  page/        문구, 배치, 접근성, 메타데이터
  motion/      칩의 움직임, 정지, 실패할 때의 처리
  publish/     공개되는 파일과 캐시
  helpers/     검사 도구
portfolio/     만든 과정을 정리한 문서와 그림
```

문구는 `docs/index.html`에서, 모양은 `src/site.css`에서, 움직임은 `src/motion.js`에서 고칩니다. `docs/`에 있는 `site.<지문>.css`와 `motion.<지문>.js`는 빌드가 만드는 파일이라 직접 고치지 않습니다.

## 실행

Node.js가 필요합니다.

```bash
npm ci

# 로컬에서 보기: http://127.0.0.1:4300
node tests/helpers/static-server.mjs --root docs --port 4300

# src/를 고친 뒤 docs/에 반영
npm run build

# 빠른 검사(설치된 Chrome, PC와 휴대폰 크기)
npm run test:quick

# 전체 검사(Chrome과 Playwright의 Chromium)
npx playwright install chromium
npm test
```

`docs/index.html`을 파일로 바로 열면 브라우저가 움직임 코드를 막아 칩이 멈춰 있습니다. 움직임까지 보려면 위의 로컬 서버로 엽니다.

## 공개

`main` 브랜치의 `docs/`가 바뀌면 GitHub Pages가 공개합니다. 파일 이름의 지문은 내용에서 나오므로, 내용이 바뀌면 이름도 바뀌어 방문자가 옛 CSS와 새 HTML을 섞어 보지 않습니다. 빌드는 지금 공개 중인 페이지가 쓰는 파일을 남겨 두고, 다음 빌드 때 지웁니다.
