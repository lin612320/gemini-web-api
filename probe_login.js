// 探查:所有标签页 + 登录状态
const { chromium } = require('playwright-core');

(async () => {
  const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
  const ctx = browser.contexts()[0];
  const pages = ctx.pages();
  console.log('=== 标签页 (' + pages.length + ') ===');
  for (const p of pages) {
    console.log(' - ' + p.url().slice(0, 120));
  }

  // 优先找 gemini 页面
  let page = pages.find((p) => p.url().includes('gemini.google.com'));
  const onlyOther = !page;
  if (!page) page = pages[0];

  if (onlyOther) {
    // 当前没有 gemini 标签页,开一个
    const np = await ctx.newPage();
    await np.goto('https://gemini.google.com/app', { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
    await np.waitForTimeout(3000);
    page = np;
  }

  console.log('\n=== 使用页面 ===\n' + page.url().slice(0, 160));

  const info = await page.evaluate(() => {
    const texts = Array.from(document.querySelectorAll('a,button')).map((e) => (e.textContent || '').trim());
    const loginLinks = texts.filter((t) => t === '登录' || /^sign in$/i.test(t));
    const avatar = document.querySelectorAll('img[src*="googleusercontent.com/a/"], a[href*="SignOutOptions"], [aria-label*="Google 账号"]').length;
    const composer = document.querySelector('div.ql-editor[contenteditable="true"]');
    return {
      url: location.href.slice(0, 160),
      title: document.title,
      loginLinks: loginLinks.length,
      loginSample: loginLinks.slice(0, 3),
      avatarCount: avatar,
      hasComposer: !!composer,
      bodyHead: (document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 220),
    };
  });
  console.log(JSON.stringify(info, null, 1));

  await page.screenshot({ path: 'data/probe_login.png' }).catch(() => {});
  browser.close().catch(() => {});
})();
