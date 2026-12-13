// 生成一张 256x256 纯色 PNG,并用它测试图片上传链路
const zlib = require('zlib');
const fs = require('fs');
const path = require('path');

function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

function makePng(w, h, [r, g, b]) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const raw = Buffer.alloc(h * (1 + w * 3));
  for (let y = 0; y < h; y++) {
    const off = y * (1 + w * 3);
    raw[off] = 0;
    for (let x = 0; x < w; x++) {
      const p = off + 1 + x * 3;
      raw[p] = r; raw[p + 1] = g; raw[p + 2] = b;
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const png = makePng(256, 256, [220, 30, 40]); // 红色
const file = path.join(__dirname, 'data', 'test-red.png');
fs.mkdirSync(path.dirname(file), { recursive: true });
fs.writeFileSync(file, png);
console.log('生成测试图:', file, png.length + ' 字节');

const dataUrl = 'data:image/png;base64,' + png.toString('base64');

const http = require('http');
const payload = JSON.stringify({
  model: 'gemini-web', stream: false,
  messages: [{
    role: 'user',
    content: [
      { type: 'text', text: '这张图片是什么颜色？只回答颜色名，两个字以内。' },
      { type: 'image_url', image_url: { url: dataUrl } },
    ],
  }],
});

const t0 = Date.now();
const req = http.request({ host: '127.0.0.1', port: 8317, path: '/v1/chat/completions', method: 'POST',
  headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } }, (res) => {
  let b = '';
  res.on('data', (d) => b += d);
  res.on('end', () => {
    console.log('耗时:' + (Date.now() - t0) + 'ms');
    try {
      const j = JSON.parse(b);
      if (j.error) return console.log('错误:', j.error.message);
      const c = j.choices && j.choices[0];
      console.log('回复:', c && c.message && c.message.content);
    } catch (_) { console.log('原始:', b.slice(0, 400)); }
  });
});
req.write(payload); req.end();
