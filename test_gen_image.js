// 测试:让 Gemini 生成图片,验证回复图片自动落盘
const http = require('http');

const payload = JSON.stringify({
  model: 'gemini-web', stream: false,
  messages: [{ role: 'user', content: '请生成一张图片：一只橘色的猫坐在窗台上，卡通风格。直接出图。' }],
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
      const msg = c && c.message;
      console.log('回复文本:', (msg && msg.content || '').slice(0, 300));
      console.log('附件字段:', JSON.stringify(msg && msg.attachments || null));
    } catch (_) { console.log('原始:', b.slice(0, 500)); }
  });
});
req.write(payload); req.end();
