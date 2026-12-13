// 验证增量转发:记录首个"内容"分片到达时间,以及内容分片的到达节奏
const http = require('http');

const payload = JSON.stringify({
  model: 'gemini-web', stream: true,
  messages: [{ role: 'user', content: '用三句话介绍一下杭州，每句之间换行。' }],
});

const t0 = Date.now();
let firstContent = null, arrivals = [], text = '', done = false;

const req = http.request({ host: '127.0.0.1', port: 8317, path: '/v1/chat/completions', method: 'POST',
  headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } }, (res) => {
  res.on('data', (d) => {
    for (const line of d.toString().split('\n')) {
      if (!line.startsWith('data: ')) continue;
      const raw = line.slice(6).trim();
      if (raw === '[DONE]') continue;
      try {
        const j = JSON.parse(raw);
        if (j.error) { console.log('ERROR:', j.error.message); continue; }
        const c = j.choices && j.choices[0] && j.choices[0].delta && j.choices[0].delta.content;
        const fr = j.choices && j.choices[0] && j.choices[0].finish_reason;
        if (c) {
          if (firstContent === null) { firstContent = Date.now() - t0; console.log('首个内容分片:' + firstContent + 'ms'); }
          arrivals.push(Date.now() - t0);
          text += c;
        }
        if (fr) done = true;
      } catch (_) {}
    }
  });
  res.on('end', () => {
    console.log('内容分片数:' + arrivals.length);
    console.log('到达时刻(ms):', arrivals.join(', '));
    console.log('总耗时:' + (Date.now() - t0) + 'ms');
    console.log('---- 完整文本 ----');
    console.log(text);
  });
});
req.write(payload); req.end();
