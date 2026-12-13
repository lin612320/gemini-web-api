// 对照探针:普通工具请求 vs 出图请求,看代理是否只在出图场景退化
const NAMES = ['Read', 'Write', 'Edit', 'Glob', 'Grep', 'Bash', 'WebSearch', 'ToolSearch'];
const tools = NAMES.map((n) => ({ type: 'function', function: { name: n, description: n, parameters: { type: 'object', properties: {} } } }));

async function ask(c) {
  const t = Date.now();
  const r = await fetch('http://127.0.0.1:8317/v1/chat/completions', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'gemini-web', messages: [{ role: 'user', content: c }], tools, stream: false }),
  });
  const j = await r.json();
  const ch = (j.choices || [{}])[0] || {};
  const m = ch.message || {};
  console.log(JSON.stringify({ q: c, ms: Date.now() - t, finish: ch.finish_reason, calls: (m.tool_calls || []).map((x) => x.function.name), text: String(m.content || '').slice(0, 120) }));
}

(async () => {
  await ask('读一下 C:/a.txt 的内容');
  await ask('帮我生成一只可爱的布偶猫');
})();
