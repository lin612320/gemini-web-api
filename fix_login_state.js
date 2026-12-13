// 跳过 Google 账号恢复选项页,进入 Gemini 并确认登录态
const { chromium } = require('playwright-core');

(async () => {
  const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
  const ctx = browser.contexts()[0];
  const pages = ctx.pages();

  let page = pages.find((p) => p.url().includes('gds.google.com') || p.url().includes('accounts.google.com'))
    || pages.find((p) => p.url().includes('gemini.google.com'));

  if (!page) {
    page = await ctx.newPage();
  }

  // 1. 若在恢复选项页,点"取消"跳过
  if (/gds\.google\.com|accounts\.google\.com/.test(page.url())) {
    const cancel = page.getByRole('button', { name: /取消|Cancel|以后再说|稍后/ }).first();
    if (await cancel.count()) {
      await cancel.click({ timeout: 8000 }).catch(() => {});
      console.log('[1] 已点取消,跳过恢复选项页');
      await page.waitForTimeout(2500);
    } else {
      console.log('[1] 未找到取消按钮,直接导航');
    }
  }

  // 2. 进入 Gemini
  await page.goto('https://gemini.google.com/app', { waitUntil: 'domcontentloaded', timeout: 60000 }).catch((e) => {
    console.log('[2] 导航警告: ' + e.message.slice(0, 80));
  });
  await page.waitForTimeout(4000);

  // 3. 检查登录态
  const info = await page.evaluate(() => {
    const texts = Array.from(document.querySelectorAll('a,button')).map((e) => (e.textContent || '').trim());
    const loginLinks = texts.filter((t) => t === '登录' || /^sign in$/i.test(t));
    const avatar = document.querySelectorAll('img[src*="googleusercontent.com/a/"], a[href*="SignOutOptions"], [aria-label*="Google 账号"]').length;
    return {
      url: location.href.slice(0, 120),
      title: document.title,
      loginLinks: loginLinks.length,
      avatarCount: avatar,
      hasComposer: !!document.querySelector('div.ql-editor[contenteditable="true"]'),
      hasFileInput: !!document.querySelector('input[type="file"]'),
      bodyHead: (document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 200),
    };
  });
  console.log('[3] ' + JSON.stringify(info, null, 1));

  await page.screenshot({ path: 'data/probe_login.png' }).catch(() => {});
  browser.close().catch(() => {});
})();
