// 探查 Gemini 页面的文件输入框与回复区图片结构
const { chromium } = require('playwright-core');

(async () => {
  const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
  const ctx = browser.contexts()[0];
  const page = ctx.pages().find((p) => p.url().includes('gemini.google.com')) || ctx.pages()[0];
  console.log('页面:', page.url());

  const info = await page.evaluate(() => {
    const fileInputs = Array.from(document.querySelectorAll('input[type="file"]')).map((el) => ({
      accept: el.getAttribute('accept'),
      multiple: el.multiple,
      hidden: el.offsetParent === null,
      cls: (el.className || '').slice(0, 60),
    }));
    const imgs = Array.from(document.querySelectorAll('img')).slice(0, 15).map((el) => ({
      src: (el.src || '').slice(0, 90),
      w: el.naturalWidth, h: el.naturalHeight,
      cls: (el.className || '').slice(0, 40),
    }));
    // 上传/附件按钮
    const attachBtns = Array.from(document.querySelectorAll('button')).filter((b) => {
      const t = ((b.getAttribute('aria-label') || '') + ' ' + (b.title || '') + ' ' + b.textContent).toLowerCase();
      return /upload|attach|添加|上传|图片|image|photo|file/.test(t);
    }).slice(0, 8).map((b) => ({
      label: b.getAttribute('aria-label') || b.title || b.textContent.trim().slice(0, 30),
      cls: (b.className || '').slice(0, 50),
    }));
    return { fileInputs, imgs, attachBtns, modelResponseCount: document.querySelectorAll('model-response').length };
  });
  console.log(JSON.stringify(info, null, 1));
  await browser.close().catch(() => {});
})();
