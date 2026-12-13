// 探查当前对话页的回复区:图片/canvas/下载按钮
const { chromium } = require('playwright-core');

(async () => {
  const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
  const ctx = browser.contexts()[0];
  const page = ctx.pages().find((p) => p.url().includes('gemini.google.com'));
  if (!page) { console.log('无 gemini 页'); return; }

  const info = await page.evaluate(() => {
    const roots = Array.from(document.querySelectorAll('model-response, message-content, .response-container'));
    const imgs = [];
    for (const root of roots) {
      for (const el of root.querySelectorAll('img, canvas, video')) {
        imgs.push({
          tag: el.tagName.toLowerCase(),
          src: (el.currentSrc || el.src || '').slice(0, 90),
          w: el.naturalWidth || el.width,
          h: el.naturalHeight || el.height,
        });
      }
    }
    // 全页面所有 img
    const all = Array.from(document.querySelectorAll('img')).map((el) => ({
      src: (el.currentSrc || el.src || '').slice(0, 90),
      w: el.naturalWidth, h: el.naturalHeight,
    })).filter((x) => x.w > 60 && x.h > 60);

    const respText = Array.from(document.querySelectorAll('.model-response-text, message-content')).map((e) => (e.innerText || '').replace(/\s+/g, ' ').slice(0, 200));

    return {
      url: location.href.slice(0, 110),
      rootsCount: roots.length,
      imgsInResponse: imgs,
      bigImages: all,
      respText,
      bodyTail: (document.body.innerText || '').replace(/\s+/g, ' ').slice(-350),
    };
  });
  console.log(JSON.stringify(info, null, 1));
  await page.screenshot({ path: 'data/probe_gen.png' });
  console.log('截图 data/probe_gen.png');
  browser.close().catch(() => {});
})();
