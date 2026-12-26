import { test, expect } from '@playwright/test';

const RESUME = 'https://seoyoung-like.github.io/blueseo-resume/';
const GITHUB = 'https://github.com/SeoYoung-like';
const HERO = 'main#main > section#top';

const heroLinks = (page) =>
  page.locator(HERO).getByRole('navigation', { name: '공개 링크' }).getByRole('link');

// Hero에서 화면에 보이는 글자의 줄 단위 사각형과 계산 스타일. .sr-only처럼 1px로 잘린 글자는 뺀다.
const textBoxes = (page) =>
  page.locator(HERO).evaluate((hero) => {
    const boxes = [];
    const walker = document.createTreeWalker(hero, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      const element = node.parentElement;
      const own = element.getBoundingClientRect();
      const text = node.textContent.trim();
      if (!text || !element.checkVisibility({ visibilityProperty: true }) || own.width <= 1 || own.height <= 1) continue;
      const style = getComputedStyle(element);
      const size = parseFloat(style.fontSize);
      const large = size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700);
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const { left, top, right, bottom } of range.getClientRects()) {
        boxes.push({ text, color: style.color, large, inLink: !!element.closest('a'), left, top, right, bottom });
      }
    }
    return boxes;
  });

const outsideViewport = (page, boxes) => {
  const { width, height } = page.viewportSize();
  return boxes.filter((b) => b.left < 0 || b.top < 0 || b.right > width || b.bottom > height);
};

async function expectInFirstScreen(page) {
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  const hero = page.locator(HERO);
  const targets = {
    'h1 BlueSEO': hero.getByRole('heading', { level: 1, name: 'BlueSEO', exact: true }),
    '역할': hero.getByText('AI-Native Developer', { exact: true }),
    '소개(전문 분야)': hero.locator('p', { hasText: 'WebCrawling' }),
    '소개(제품 구현)': hero.locator('p', { hasText: '배포' }),
    'Resume 링크': hero.locator(`a[href="${RESUME}"]`),
    'GitHub 링크': hero.locator(`a[href="${GITHUB}"]`),
  };
  for (const [name, target] of Object.entries(targets)) {
    await expect(target, name).toHaveCount(1);
    await expect(target, name).toBeVisible();
    const box = await target.evaluate((element) => element.getBoundingClientRect().toJSON());
    expect(outsideViewport(page, [box]), `${name}: 첫 화면 밖`).toEqual([]);
  }
  for (const url of [RESUME, GITHUB]) {
    const hit = await hero.locator(`a[href="${url}"]`).evaluate((link) => {
      const box = link.getBoundingClientRect();
      return link.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
    });
    expect(hit, `${url}: 링크 중심점이 가려짐`).toBe(true);
  }
  expect(outsideViewport(page, await textBoxes(page)), '첫 화면 밖 글자').toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), '가로 스크롤').toBe(true);
}

test('(a) 첫 화면에 정체성 문구와 두 링크가 모두 보이고 링크가 가려지지 않는다', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByText('AI-Native Developer', { exact: true }), '역할 문구').toBeVisible();
  await expectInFirstScreen(page);
});

test('(b) 소개는 AI/AX·Python·WebCrawling을 먼저 말하고 제품 구현·배포·운영을 잇는다', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('main'), '소개 문구').toContainText('WebCrawling');
  const intro = (await page.locator(`${HERO} p`).allInnerTexts()).join(' ');
  const position = (word) => {
    expect(intro, `Hero 소개에 "${word}"`).toContain(word);
    return intro.indexOf(word);
  };
  const first = ['AI/AX', 'Python', 'WebCrawling'].map(position);
  const then = ['풀스택', '모바일', 'GUI', '배포', '운영'].map(position);
  expect(Math.max(...first), '전문 분야가 먼저').toBeLessThan(Math.min(...then));
});

test('(c) Hero 링크는 정한 주소를 원문에 한 번만 두고 같은 탭에서 연다', async ({ page, context, request }) => {
  const visited = [];
  await page.route((url) => url.hostname !== '127.0.0.1', (route) => {
    if (route.request().isNavigationRequest()) visited.push(route.request().url());
    return route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>stub</title>' });
  });
  await page.goto('/');
  const links = heroLinks(page);
  await expect(links, 'Hero 공개 링크 2개').toHaveCount(2);
  const source = await (await request.get('/')).text();
  for (const [i, url] of [RESUME, GITHUB].entries()) {
    await expect(links.nth(i)).toHaveAttribute('href', url);
    await expect(links.nth(i)).not.toHaveAttribute('target', '_blank');
    expect(source.split(url).length - 1, `${url} 원문 정의 횟수`).toBe(1);
  }
  await expect(page.getByRole('link', { name: /blog|tools|블로그|도구/i })).toHaveCount(0);

  for (const [i, url] of [RESUME, GITHUB].entries()) {
    await page.goto('/');
    await links.nth(i).click();
    await expect(page).toHaveURL(url);
  }
  expect(visited).toEqual([RESUME, GITHUB]);
  expect(context.pages()).toHaveLength(1);
});

test('(d) 링크 이름에 목적지와 외부 이동 표시가 있다', async ({ page }) => {
  await page.goto('/');
  for (const [url, destination] of [[RESUME, /Resume|이력서/], [GITHUB, /GitHub/]]) {
    const link = page.locator(`a[href="${url}"]`);
    await expect(link).toHaveCount(1);
    await expect(link).toHaveAccessibleName(destination);
    await expect(link).toHaveAccessibleName(/외부 사이트/);
  }
});

