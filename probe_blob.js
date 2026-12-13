// 诊断:页面内取 blob 图片的三种途径
const { chromium } = require('playwright-core');

(async () => {
  const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
  const ctx = browser.contexts()[0];
  const page = ctx.pages().find((p) => p.url().includes('gemini.google.com'));

  const r = await page.evaluate(async () => {
    const out = { roots: 0, imgs: [], attempts: [] };
    const roots = Array.from(document.querySelectorAll('model-response, message-content'));
    out.roots = roots.length;

    const imgs = [];
    for (const root of roots) {
      for (const el of root.querySelectorAll('img')) {
        const src = el.currentSrc || el.src || '';
        out.imgs.push({
          src: src.slice(0, 70),
          nw: el.naturalWidth, nh: el.naturalHeight,
          complete: el.complete,
          crossOrigin: el.crossOrigin,
          skippedByFilter: /sparkle|default-user|gstatic\.com\/lamda|googleusercontent\.com\/a\//.test(src) || (el.naturalWidth < 80 || el.naturalHeight < 80),
        });
        if (!/sparkle|default-user|gstatic\.com\/lamda|googleusercontent\.com\/a\//.test(src) && el.naturalWidth >= 80) imgs.push(el);
      }
    }

    for (const el of imgs.slice(0, 2)) {
      const src = el.currentSrc || el.src || '';
      // 途径1: fetch(blob) + FileReader
      try {
        const res = await fetch(src);
        const blob = await res.blob();
        const durl = await new Promise((ok, no) => {
          const fr = new FileReader();
          fr.onload = () => ok(fr.result);
          fr.onerror = () => no(new Error('FileReader error'));
          fr.readAsDataURL(blob);
        });
        out.attempts.push({ way: 'fetch+FileReader', ok: true, size: blob.size, head: String(durl).slice(0, 40) });
      } catch (e) {
        out.attempts.push({ way: 'fetch+FileReader', ok: false, err: String(e && e.message).slice(0, 120) });
      }

      // 途径2: canvas 绘制 + toDataURL
      try {
        const c = document.createElement('canvas');
        c.width = el.naturalWidth; c.height = el.naturalHeight;
        c.getContext('2d').drawImage(el, 0, 0);
        const d = c.toDataURL('image/png');
        out.attempts.push({ way: 'canvas.toDataURL', ok: d.length > 1000, len: d.length });
      } catch (e) {
        out.attempts.push({ way: 'canvas.toDataURL', ok: false, err: String(e && e.message).slice(0, 120) });
      }
    }
    return out;
  });

  console.log(JSON.stringify(r, null, 1));
  browser.close().catch(() => {});
})();
