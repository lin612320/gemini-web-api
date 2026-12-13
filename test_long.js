// 重上下文 + 要求长回答,测真实上限
const http = require('http');

const toolNames = ['Read','Write','Edit','Bash','Grep','Glob','WebFetch','WebSearch','TaskCreate',
  'TaskUpdate','present_files','show_widget','Skill','Agent','ToolSearch','ViewImage','TaskList',
  'TaskGet','TaskOutput','AskUserQuestion','automation_update','DeferExecuteTool','widget_guidelines','TaskList2'];
const tools = toolNames.map((n) => ({ type: 'function', function: { name: n,
  description: '工具 ' + n + '：' + '用于执行相关操作。'.repeat(5),
  parameters: { type: 'object', properties: { file_path: { type: 'string' }, command: { type: 'string' } }, required: ['file_path'] } } }));

const sys = '你是 WorkBuddy，一个强大的 AI 助手。以下是完整行为规范。\n'.repeat(420).slice(0, 54000);
const messages = [{ role: 'system', content: sys }];
for (let i = 0; i < 30; i++) {
  messages.push({ role: 'user', content: '第' + i + '轮：分析项目结构。' + '补充说明。'.repeat(50) });
  messages.push({ role: 'assistant', content: '第' + i + '轮回答：' + '分析结论。'.repeat(50) });
}
messages.push({ role: 'user', content: '请写一段约 500 字的风险分析，分点说明，要有小标题。' });

const payload = JSON.stringify({ model: 'gemini-web', stream: true, messages, tools });
const t0 = Date.now();
const req = http.request({ host: '127.0.0.1', port: 8317, path: '/v1/chat/completions', method: 'POST',
  headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } }, (res) => {
  let text = '', first = null, n = 0;
  res.on('data', (d) => {
    for (const line of d.toString().split('\n')) {
      if (!line.startsWith('data: ')) continue;
      const raw = line.slice(6).trim();
      if (raw === '[DONE]') continue;
      try {
        const j = JSON.parse(raw);
        const c = j.choices && j.choices[0] && j.choices[0].delta && j.choices[0].delta.content;
        if (c) { if (!first) { first = Date.now() - t0; console.log('首个内容分片:' + first + 'ms'); } n++; text += c; }
      } catch (_) {}
    }
  });
  res.on('end', () => {
    console.log('总耗时:' + (Date.now() - t0) + 'ms  分片:' + n + '  字数:' + text.length);
    console.log('--- 开头 ---'); console.log(text.slice(0, 300));
    console.log('--- 结尾 ---'); console.log(text.slice(-150));
  });
});
req.write(payload); req.end();
