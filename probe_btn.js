// 探查输入框区域:发送按钮的真实状态(转圈元素是什么)
const { chromium } = require('playwright-core');
(async () => {
  const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
  const ctx = browser.contexts()[0];
  const page = ctx.pages().find((p) => p.url().includes('gemini.google.com')) || ctx.pages()[0];

  const info = await page.evaluate(() => {
    const btns = Array.from(document.querySelectorAll('button')).map((b) => ({
      label: (b.getAttribute('aria-label') || '').slice(0, 40),
      disabled: b.disabled,
      ariaDisabled: b.getAttribute('aria-disabled'),
      hasSpinner: !!b.querySelector('mat-progress-spinner, [role="progressbar"], .spinner, circle'),
      html: b.outerHTML.slice(0, 200),
    })).filter((b) => b.label || b.hasSpinner);
    const progress = Array.from(document.querySelectorAll('mat-progress-spinner, [role="progressbar"]')).length;
    const login = Array.from(document.querySelectorAll('a,button'))
      .map((e) => (e.textContent || '').trim())
      .filter((t) => t === '登录' || /sign in/i.test(t));
    return { btns: btns.slice(0, 10), progressCount: progress, loginButtons: login.length };
  });
  console.log(JSON.stringify(info, null, 1));
  await browser.close().catch(() => {});
})();
