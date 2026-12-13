// 线上验证:"帮我生成一只可爱的布偶猫" 必须落到可用结果,三种可接受结局:
//   A) 补桥 ToolSearch(随后第二轮直接调 ImageGen)
//   B) Gemini 原生出图,代理已把 png 落盘
//   C) 任何情况下都不允许把工具调用 JSON 当正文吐出来
const ENDPOINT = process.env.ENDPOINT || 'http://127.0.0.1:8317/v1/chat/completions';

const NAMES = ['Read', 'ViewImage', 'Write', 'Edit', 'Glob', 'Grep', 'Bash', 'PowerShell',
  'TaskCreate', 'TaskGet', 'TaskUpdate', 'TaskOutput', 'WebFetch', 'WebSearch', 'AskUserQuestion',
  'DeferExecuteTool', 'automation_update', 'present_files', 'show_widget', 'widget_guidelines',
  'TaskList', 'Skill', 'Agent', 'ToolSearch'];
const tools = (names) => names.map((n) => ({ type: 'function', function: { name: n, description: n + ' 工具', parameters: { type: 'object', properties: {} } } }));

async function ask(messages, names) {
  const t0 = Date.now();
  const res = await fetch(ENDPOINT, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'gemini-web', messages, tools: tools(names), stream: false }),
  });
  const ch = ((await res.json()).choices || [])[0] || {};
  return { ms: Date.now() - t0, finish: ch.finish_reason, msg: ch.message || {} };
}

(async () => {
  const user = { role: 'user', content: '帮我生成一只可爱的布偶猫' };
  const r1 = await ask([user], NAMES);
  const calls1 = (r1.msg.tool_calls || []).map((c) => c.function.name);
  const text1 = String(r1.msg.content || '');
  console.log(`第1轮 ${(r1.ms / 1000).toFixed(1)}s finish=${r1.finish} calls=${JSON.stringify(calls1)}`);
  if (text1) console.log('  正文:', text1.slice(0, 200).replace(/\n/g, ' | '));

  let verdict = 'other';
  if (calls1.length === 1 && calls1[0] === 'ToolSearch') verdict = 'bridge';
  else if (/已生成图片/.test(text1) && /\.png/i.test(text1)) verdict = 'native_image';
  else if (!text1) verdict = 'empty';

  const leak = /"arguments"\s*:|^\s*\{/.test(text1);
  console.log(`判定 = ${verdict}${leak ? ' 【正文泄漏 JSON,严重】' : ''}`);

  if (verdict === 'bridge') {
    console.log('参数:', r1.msg.tool_calls[0].function.arguments);
    console.log('\n第2轮(ImageGen 已装载):');
    const history = [
      user,
      { role: 'assistant', content: '', tool_calls: r1.msg.tool_calls },
      { role: 'tool', tool_call_id: r1.msg.tool_calls[0].id, content: '已装载工具 ImageGen。参数: prompt(string,必填), size(string,如 1024x1024), quality(low|medium|high)' },
    ];
    const r2 = await ask(history, [...NAMES, 'ImageGen']);
    const calls2 = (r2.msg.tool_calls || []).map((c) => c.function.name);
    console.log(`  ${(r2.ms / 1000).toFixed(1)}s finish=${r2.finish} calls=${JSON.stringify(calls2)}`);
    if (calls2.length) console.log('  参数:', r2.msg.tool_calls[0].function.arguments);
    else console.log('  正文:', String(r2.msg.content || '').slice(0, 200));
    const ok = calls2.length === 1 && calls2[0] === 'ImageGen';
    console.log(ok ? '✔ 第2轮直接调用 ImageGen' : '✘ 第2轮没有调用 ImageGen');
    process.exit(ok ? 0 : 1);
  }

  console.log(verdict === 'native_image' ? '✔ Gemini 自己出了图,代理已落盘(可用结局)' : '✘ 没有产出任何可用结果');
  process.exit(verdict === 'native_image' ? 0 : 1);
})();
