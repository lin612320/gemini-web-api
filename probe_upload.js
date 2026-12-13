// 上传后现场:截图 + 采集附件区/按钮区状态
const { chromium } = require('playwright-core');
const path = require('path');

(async () => {
  const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
  const ctx = browser.contexts()[0];
  const page = ctx.pages().find((p) => p.url().includes('gemini.google.com/app'));
  if (!page) { console.log('找不到 gemini 页面'); return; }
  await page.bringToFront().catch(() => {});

  const info = await page.evaluate(() => {
    const pick = (el) => ({
      tag: el.tagName.toLowerCase(),
      label: (el.getAttribute('aria-label') || '').slice(0, 50),
      disabled: el.disabled === true || el.getAttribute('aria-disabled') === 'true',
      text: (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 40),
      spinner: !!el.querySelector('mat-progress-spinner, [role="progressbar"], circle'),
      cls: (el.className || '').toString().slice(0, 60),
    });
    const buttons = Array.from(document.querySelectorAll('button')).filter((b) => {
      const r = b.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    }).map(pick);

    const thumbs = Array.from(document.querySelectorAll('img[src^="blob:"], img[src^="data:"]')).map((el) => ({
      w: el.naturalWidth, h: el.naturalHeight, src: (el.src || '').slice(0, 40),
    }));

    const spinners = Array.from(document.querySelectorAll('mat-progress-spinner, [role="progressbar"]')).length;

    // 输入区附近所有可见元素文字,找"上传中/处理中"之类
    const composerArea = document.querySelector('rich-textarea, .input-area, .text-input-field, footer');
    const areaText = composerArea ? (composerArea.innerText || '').replace(/\s+/g, ' ').slice(0, 300) : '';

    return { buttons, thumbs, spinners, areaText, url: location.href.slice(0, 100) };
  });
  console.log(JSON.stringify(info, null, 1));

  await page.screenshot({ path: 'data/probe_upload.png', fullPage: false }).catch(() => {});
  console.log('截图: data/probe_upload.png');
  browser.close().catch(() => {});
})();
