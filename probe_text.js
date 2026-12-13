// 探查回复区各选择器的匹配情况与真实结构
const { chromium } = require('playwright-core');

const RESPONSE_SELECTORS = ['.model-response-text', 'message-content', 'div.markdown'];

(async () => {
  const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
  const ctx = browser.contexts()[0];
  const page = ctx.pages().find((p) => p.url().includes('gemini.google.com'));
  if (!page) { console.log('无 gemini 页'); return; }

  const out = await page.evaluate((sels) => {
    const per = sels.map((s) => {
      const nodes = Array.from(document.querySelectorAll(s));
      return {
        sel: s, count: nodes.length,
        items: nodes.slice(0, 6).map((n) => ({
          text: (n.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 90),
          cls: (n.className || '').toString().slice(0, 50),
        })),
      };
    });

    // model-response 整体结构
    const mr = Array.from(document.querySelectorAll('model-response')).map((m) => ({
      text: (m.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 200),
      imgs: m.querySelectorAll('img[src^="blob:"]').length,
      canvas: m.querySelectorAll('canvas').length,
      loaded: Array.from(m.querySelectorAll('img[src^="blob:"]')).map((i) => i.naturalWidth),
    }));

    return { per, modelResponses: mr };
  }, RESPONSE_SELECTORS);

  console.log(JSON.stringify(out, null, 1));
  browser.close().catch(() => {});
})();
