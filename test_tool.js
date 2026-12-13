// 验证紧凑工具清单下的工具调用解析是否正常
const http = require('http');

const tools = [
  { type: 'function', function: { name: 'Read', description: '读取文件内容', parameters: { type: 'object', properties: { file_path: { type: 'string', description: '绝对路径' } }, required: ['file_path'] } } },
  { type: 'function', function: { name: 'Bash', description: '执行 shell 命令', parameters: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] } } },
  { type: 'function', function: { name: 'Grep', description: '在文件中搜索', parameters: { type: 'object', properties: { pattern: { type: 'string' }, path: { type: 'string' } }, required: ['pattern'] } } },
];

const payload = JSON.stringify({
  model: 'gemini-web', stream: false,
  messages: [{ role: 'user', content: '读一下 C:/Users/86180/WorkBuddy/2026-12-13-20-29-51/gemini-api/config.json 的内容' }],
  tools,
});

const t0 = Date.now();
const req = http.request({ host: '127.0.0.1', port: 8317, path: '/v1/chat/completions', method: 'POST',
  headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } }, (res) => {
  let body = '';
  res.on('data', (d) => body += d);
  res.on('end', () => {
    console.log('耗时:' + (Date.now() - t0) + 'ms');
    try {
      const j = JSON.parse(body);
      const c = j.choices && j.choices[0];
      console.log('finish_reason:', c && c.finish_reason);
      if (c && c.message && c.message.tool_calls) {
        console.log('工具调用:', JSON.stringify(c.message.tool_calls, null, 1));
      } else {
        console.log('文本回复:', c && c.message && c.message.content);
      }
    } catch (e) { console.log('原始响应:', body.slice(0, 500)); }
  });
});
req.on('error', (e) => console.log('失败:', e.message));
req.write(payload); req.end();
