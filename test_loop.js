// 两轮闭环验证:第一轮拿到 tool_calls,第二轮喂回结果,应输出自然语言结论
const http = require('http');

const tools = [
  { type: 'function', function: { name: 'Read', description: '读取文件内容', parameters: { type: 'object', properties: { file_path: { type: 'string' } }, required: ['file_path'] } } },
  { type: 'function', function: { name: 'Bash', description: '执行 shell 命令', parameters: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] } } },
];

function post(body) {
  return new Promise((resolve) => {
    const payload = JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port: 8317, path: '/v1/chat/completions', method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } }, (res) => {
      let b = '';
      res.on('data', (d) => b += d);
      res.on('end', () => { try { resolve(JSON.parse(b)); } catch (_) { resolve({ raw: b }); } });
    });
    req.on('error', (e) => resolve({ error: e.message }));
    req.write(payload); req.end();
  });
}

(async () => {
  const t0 = Date.now();
  const messages = [{ role: 'user', content: '看下 gemini-api/config.json 里 dailyLimit 是多少' }];
  const r1 = await post({ model: 'gemini-web', stream: false, messages, tools });
  const c1 = r1.choices && r1.choices[0];
  console.log('[第1轮] ' + (Date.now() - t0) + 'ms  finish_reason=' + (c1 && c1.finish_reason));
  if (!c1 || !c1.message.tool_calls) { console.log('未产生工具调用:', JSON.stringify(r1).slice(0, 400)); return; }
  const call = c1.message.tool_calls[0];
  console.log('  调用:', call.function.name, call.function.arguments);

  const messages2 = [
    ...messages,
    { role: 'assistant', content: null, tool_calls: c1.message.tool_calls },
    { role: 'tool', tool_call_id: call.id, content: '{\n  "dailyLimit": 200,\n  "promptBudget": { "totalMax": 11000 },\n  "engineTimeoutMs": 90000\n}' },
  ];
  const t1 = Date.now();
  const r2 = await post({ model: 'gemini-web', stream: false, messages: messages2, tools });
  const c2 = r2.choices && r2.choices[0];
  console.log('[第2轮] ' + (Date.now() - t1) + 'ms  finish_reason=' + (c2 && c2.finish_reason));
  console.log('  回复:', c2 && c2.message.content);
})();
