// 截图当前 Gemini 页面,便于排查上传卡住的问题
const { chromium } = require('playwright-core');
(async () => {
  const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
  const ctx = browser.contexts()[0];
  const page = ctx.pages().find((p) => p.url().includes('gemini.google.com')) || ctx.pages()[0];
  const out = require('path').join(__dirname, 'data', 'probe.png');
  await page.screenshot({ path: out, fullPage: false });
  console.log('截图:', out);
  const txt = await page.evaluate(() => (document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 600));
  console.log('页面文本:', txt);
  await browser.close().catch(() => {});
})();
