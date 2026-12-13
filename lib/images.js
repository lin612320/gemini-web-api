// 图片处理:输入图片落盘上传 / 输出图片下载保存
const fs = require('fs');
const path = require('path');

const MIME_EXT = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/bmp': '.bmp',
  'image/svg+xml': '.svg',
};

// 从 OpenAI messages 的 content 数组里收集图片
// 支持形态:{type:'image_url', image_url:{url:'data:image/png;base64,...'}}
//          {type:'image_url', image_url:'https://...'}
//          {type:'input_image', image_url:'...'}
function collectImageParts(messages) {
  const found = [];
  for (const m of messages || []) {
    if (!m || !Array.isArray(m.content)) continue;
    for (const part of m.content) {
      if (!part || typeof part !== 'object') continue;
      if (part.type !== 'image_url' && part.type !== 'input_image') continue;
      let url = part.image_url;
      if (url && typeof url === 'object') url = url.url;
      if (url && typeof url === 'string') found.push({ url, role: m.role });
    }
  }
  return found;
}

function safeName(i, ext) {
  return `in-${Date.now()}-${i}${ext}`;
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

// 把图片(可能是 data URL 或 http 链接)落成本地文件,返回绝对路径数组
async function materializeImages(parts, dir, maxBytes = 10 * 1024 * 1024) {
  if (!parts || !parts.length) return [];
  ensureDir(dir);
  const out = [];
  for (let i = 0; i < parts.length; i++) {
    const url = parts[i].url;
    try {
      if (url.startsWith('data:')) {
        const m = url.match(/^data:([^;,]+)?(;base64)?,(.*)$/s);
        if (!m) continue;
        const mime = m[1] || 'image/png';
        const isB64 = !!m[2];
        const buf = isB64 ? Buffer.from(m[3], 'base64') : Buffer.from(decodeURIComponent(m[3]), 'binary');
        if (buf.length > maxBytes) continue;
        const file = path.join(dir, safeName(i, MIME_EXT[mime] || '.png'));
        fs.writeFileSync(file, buf);
        out.push(file);
      } else if (/^https?:\/\//i.test(url)) {
        const res = await fetch(url);
        if (!res.ok) continue;
        const ab = await res.arrayBuffer();
        const buf = Buffer.from(ab);
        if (buf.length > maxBytes) continue;
        const ct = res.headers.get('content-type') || 'image/png';
        const file = path.join(dir, safeName(i, MIME_EXT[ct.split(';')[0]] || '.png'));
        fs.writeFileSync(file, buf);
        out.push(file);
      }
    } catch (_) { /* 单张失败不影响其它 */ }
  }
  return out;
}

// 从回复里找生成的图片(限定在模型回复区域内,避免抓到头像/图标)
// 关键:Gemini 生成的图片是 blob: URL,而页面 CSP 会拦掉 fetch(blob:)(实测 "Failed to fetch"),
// 所以必须把 img 画到 canvas 再 toDataURL 取回;http(s) 的交给 Node 直接下载。
async function findGeneratedImageUrls(page) {
  return page.evaluate(() => {
    const roots = Array.from(document.querySelectorAll('model-response, message-content'));
    const srcs = [];

    const toDataUrl = (el) => {
      const src = el.currentSrc || el.src || '';
      if (!src) return '';
      if (src.startsWith('data:')) return src;
      if (/^https?:/i.test(src)) return src;
      try {
        const w = el.naturalWidth || el.width;
        const h = el.naturalHeight || el.height;
        if (!w || !h) return '';
        const c = document.createElement('canvas');
        c.width = w; c.height = h;
        c.getContext('2d').drawImage(el, 0, 0);
        return c.toDataURL('image/png');
      } catch (_) { return ''; }
    };

    for (const root of roots) {
      for (const el of root.querySelectorAll('img')) {
        const src = el.currentSrc || el.src || '';
        if (!src) continue;
        if (/sparkle|default-user|gstatic\.com\/lamda|googleusercontent\.com\/a\//.test(src)) continue;
        if (el.naturalWidth < 80 || el.naturalHeight < 80) continue;
        const d = toDataUrl(el);
        if (d && d.length > 2000) srcs.push(d);
      }
      // 部分产物只渲染在 canvas 上
      for (const c of root.querySelectorAll('canvas')) {
        if (c.width >= 80 && c.height >= 80) {
          try { srcs.push(c.toDataURL('image/png')); } catch (_) {}
        }
      }
    }
    return Array.from(new Set(srcs));
  });
}

function parseDataUrl(url) {
  const m = String(url).match(/^data:([^;,]+)?(;base64)?,(.*)$/s);
  if (!m) return null;
  const mime = m[1] || 'image/png';
  try {
    const buf = m[2]
      ? Buffer.from(m[3], 'base64')
      : Buffer.from(decodeURIComponent(m[3]), 'binary');
    return { mime, buf };
  } catch (_) { return null; }
}

// 下载/落地生成的图片到输出目录
async function saveGeneratedImages(urls, outDir, maxImages = 4, maxBytes = 20 * 1024 * 1024) {
  if (!urls || !urls.length) return [];
  ensureDir(outDir);
  const saved = [];
  const seen = new Set();
  for (const url of urls) {
    if (saved.length >= maxImages) break;
    try {
      let mime = 'image/png';
      let buf = null;

      if (url.startsWith('data:')) {
        const p = parseDataUrl(url);
        if (!p) continue;
        mime = p.mime; buf = p.buf;
      } else if (/^https?:\/\//i.test(url)) {
        const res = await fetch(url);
        if (!res.ok) continue;
        buf = Buffer.from(await res.arrayBuffer());
        mime = (res.headers.get('content-type') || 'image/png').split(';')[0];
      } else {
        continue;
      }

      if (!buf || !buf.length || buf.length > maxBytes) continue;
      // base64 图片常常重复(同一图在 img 与 canvas 各出现一次),按内容去重
      const key = buf.length + ':' + buf.slice(0, 32).toString('hex');
      if (seen.has(key)) continue;
      seen.add(key);

      const ext = MIME_EXT[mime] || '.png';
      const file = path.join(outDir, `out-${Date.now()}-${saved.length}${ext}`);
      fs.writeFileSync(file, buf);
      saved.push(file);
    } catch (_) {}
  }
  return saved;
}

module.exports = { collectImageParts, materializeImages, findGeneratedImageUrls, saveGeneratedImages, ensureDir };
