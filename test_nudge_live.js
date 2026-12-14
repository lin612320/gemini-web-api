// 真实链路验证:模型想"读完就总结收尾"时,续跑纠偏是否能把它拽回工具调用
// 运行: node test_nudge_live.js
const http = require('http');

const TOOLS = [
  { type: 'function', function: { name: 'Read', description: '读取文件内容', parameters: { type: 'object', properties: { file_path: { type: 'string' } }, required: ['file_path'] } } },
  { type: 'function', function: { name: 'Write', description: '把内容写入文件(覆盖)', parameters: { type: 'object', properties: { file_path: { type: 'string' }, content: { type: 'string' } }, required: ['file_path', 'content'] } } },
];

const body = {
  model: 'gemini-web',
  stream: false,
  tools: TOOLS,
  messages: [
    { role: 'system', content: '你是本地文件代理,通过函数完成任务。' },
    { role: 'user', content: '把 C:/tmp/demo/README.md 读一下,照着它的风格在同一目录新建 CHANGELOG.md,写三条记录。' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'call_r1', type: 'function', function: { name: 'Read', arguments: '{"file_path":"C:/tmp/demo/README.md"}' } }] },
    { role: 'tool', tool_call_id: 'call_r1', content: '### 项目说明\n- 项目名: demo\n- 风格要求: 每条一行,以日期开头,不加空行\n- 语言: 中文' },
    { role: 'user', content: '继续' },
  ],
};

const req = http.request({
  host: '127.0.0.1', port: 8317, path: '/v1/chat/completions', method: 'POST',
  headers: { 'Content-Type': 'application/json' },
}, (res) => {
  let buf = '';
  res.on('data', (d) => (buf += d));
  res.on('end', () => {
    try {
      const j = JSON.parse(buf);
      const ch = (j.choices && j.choices[0]) || {};
      const msg = ch.message || {};
      console.log('finish_reason:', ch.finish_reason);
      if (msg.tool_calls) {
        console.log('tool_calls:', JSON.stringify(msg.tool_calls.map((c) => ({ name: c.function.name, args: c.function.arguments }))));
      } else {
        console.log('content:', String(msg.content || '').replace(/\s+/g, ' ').slice(0, 300));
      }
      console.log('elapsed 由服务端 requests.log 的 nudge 行给出');
      process.exit(0);
    } catch (e) {
      console.log('RAW', buf.slice(0, 500));
      process.exit(1);
    }
  });
});
req.on('error', (e) => { console.log('ERR', e.message); process.exit(1); });
req.setTimeout(300000, () => { console.log('TIMEOUT(300s)'); req.destroy(); });
req.end(JSON.stringify(body));
console.log('已发出请求,等待网页端(Gemini)生成…');
