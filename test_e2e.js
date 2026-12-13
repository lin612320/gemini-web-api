// 端到端压测:模拟 harness 的重负载请求,流式,记录首字节与总耗时
const http = require('http');

const toolNames = ['Read','Write','Edit','Bash','Grep','Glob','WebFetch','WebSearch',
  'TaskCreate','TaskUpdate','present_files','show_widget','Skill','Agent','ToolSearch',
  'ViewImage','TaskList','TaskGet','TaskOutput','AskUserQuestion','automation_update',
  'DeferExecuteTool','widget_guidelines','TaskUpdate2'];

const tools = toolNames.map((n) => ({
  type: 'function',
  function: {
    name: n,
    description: '工具 ' + n + '：' + '用于执行相关操作并返回结果。'.repeat(5),
    parameters: {
      type: 'object',
      properties: { file_path: { type: 'string' }, limit: { type: 'number' }, command: { type: 'string' } },
      required: ['file_path'],
    },
  },
}));

const sys = '你是 WorkBuddy，一个强大的 AI 助手。以下是完整行为规范。\n'.repeat(420).slice(0, 54000);

const messages = [{ role: 'system', content: sys }];
for (let i = 0; i < 30; i++) {
  messages.push({ role: 'user', content: '第' + i + '轮：分析项目结构。' + '补充说明。'.repeat(50) });
  messages.push({ role: 'assistant', content: '第' + i + '轮回答：' + '分析结论。'.repeat(50) });
}
messages.push({ role: 'user', content: '你好，用一句话介绍你自己。' });

const payload = JSON.stringify({
  model: 'gemini-web', stream: true, stream_options: { include_usage: true },
  messages, tools, temperature: 0.7, max_tokens: 4096,
});

const t0 = Date.now();
const req = http.request({
  host: '127.0.0.1', port: 8317, path: '/v1/chat/completions', method: 'POST',
  headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) },
}, (res) => {
  let firstByte = null, body = '', chunks = 0, text = '';
  res.on('data', (d) => {
    if (firstByte === null) { firstByte = Date.now() - t0; console.log('首字节:' + firstByte + 'ms'); }
    body += d.toString();
    for (const line of d.toString().split('\n')) {
      if (!line.startsWith('data: ')) continue;
      const raw = line.slice(6).trim();
      if (raw === '[DONE]') continue;
      try {
        const j = JSON.parse(raw);
        if (j.error) { console.log('ERROR:', j.error.message); continue; }
        chunks++;
        const c = j.choices && j.choices[0] && j.choices[0].delta && j.choices[0].delta.content;
        if (c) text += c;
      } catch (_) {}
    }
  });
  res.on('end', () => {
    console.log('总耗时:' + (Date.now() - t0) + 'ms  分片数:' + chunks);
    console.log('回复内容:', text.slice(0, 600) || '(空)');
  });
});
req.on('error', (e) => console.log('请求失败:', e.message));
req.write(payload);
req.end();
