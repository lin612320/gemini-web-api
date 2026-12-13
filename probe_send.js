// 验证 SEND_SELECTORS 是否真的匹配页面上的发送按钮
const { chromium } = require('playwright-core');

const SEND_SELECTORS = [
  'button[aria-label*="Send" i]',
  'button[aria-label*="发送" i]',
  'button[data-testid*="send" i]',
];

(async () => {
  const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
  const ctx = browser.contexts()[0];
  const page = ctx.pages().find((p) => p.url().includes('gemini.google.com/app'));

  const out = await page.evaluate((sels) => {
    const res = [];
    for (const s of sels) {
      const nodes = Array.from(document.querySelectorAll(s));
      res.push({
        sel: s,
        count: nodes.length,
        detail: nodes.slice(0, 3).map((n) => ({
          ariaLabel: n.getAttribute('aria-label'),
          disabled: n.disabled,
          ariaDisabled: n.getAttribute('aria-disabled'),
          visible: n.getBoundingClientRect().width > 0,
          text: (n.textContent || '').trim().slice(0, 20),
        })),
      });
    }
    // 顺便把所有"看起来像发送"的按钮原样列出
    const cand = Array.from(document.querySelectorAll('button')).filter((b) => {
      const l = b.getAttribute('aria-label') || '';
      const t = (b.textContent || '').trim();
      return /send|发送/i.test(l) || /send|发送/i.test(t);
    }).map((b) => ({
      ariaLabel: b.getAttribute('aria-label'),
      text: (b.textContent || '').trim().slice(0, 20),
      cls: (b.className || '').toString().slice(0, 70),
      disabled: b.disabled,
      visible: b.getBoundingClientRect().width > 0,
      outer: b.outerHTML.slice(0, 160),
    }));
    return { res, cand };
  }, SEND_SELECTORS);

  console.log('=== 选择器匹配 ===');
  console.log(JSON.stringify(out.res, null, 1));
  console.log('=== 疑似发送按钮 ===');
  console.log(JSON.stringify(out.cand, null, 1));
  browser.close().catch(() => {});
})();
