// parseResponse 回归测试:重点验证"绝不把工具调用 JSON 原样当正文"
const { parseResponse } = require('./lib/prompt');

// 复刻 WorkBuddy 真实发来的 24 个工具名(注意:里面没有 ImageGen,ImageGen 是 deferred)
const NAMES = ['Read', 'ViewImage', 'Write', 'Edit', 'Glob', 'Grep', 'Bash', 'PowerShell',
  'TaskCreate', 'TaskGet', 'TaskUpdate', 'TaskOutput', 'WebFetch', 'WebSearch', 'AskUserQuestion',
  'DeferExecuteTool', 'automation_update', 'present_files', 'show_widget', 'widget_guidelines',
  'TaskList', 'Skill', 'Agent', 'ToolSearch'];
const TOOLS = NAMES.map((n) => ({ type: 'function', function: { name: n, parameters: { properties: {} } } }));

let pass = 0;
let fail = 0;

function check(label, raw, expect) {
  const r = parseResponse(raw, TOOLS);
  const got = r.type === 'tool_calls'
    ? 'calls:' + r.tool_calls.map((c) => c.function.name).join(',')
    : 'text';
  const ok = got === expect;
  // 关键断言:任何情况下正文里都不能出现 arguments 字段
  const leak = r.type === 'text' && /"arguments"\s*:/.test(r.text || '');
  if (ok && !leak) { pass++; console.log(`  ✔ ${label}  -> ${got}`); }
  else {
    fail++;
    console.log(`  ✘ ${label}  期望 ${expect} 实际 ${got}${leak ? ' 【仍在泄漏原始 JSON!】' : ''}`);
    console.log('     返回:', JSON.stringify(r).slice(0, 300));
  }
}

const cases = [
  // 就是这次线上翻车的输入:现在不再回"清单里没有"的解释,而是自动补桥 ToolSearch
  ['编造 google:image_gen → 补桥 ToolSearch', '{"name":"google:image_gen","arguments":{"prompt":"a cute cat"}}', 'calls:ToolSearch'],
  // 带前缀但能映射回真实函数名
  ['前缀写法 google:read', '{"name":"google:read","arguments":{"file_path":"C:/a.txt"}}', 'calls:Read'],
  ['驼峰前缀 web:web_search', '{"name":"web:web_search","arguments":{"query":"x"}}', 'calls:WebSearch'],
  // 正常单调用
  ['标准单调用', '{"name":"Read","arguments":{"file_path":"C:/a.txt","limit":10}}', 'calls:Read'],
  // 嵌套对象/数组参数
  ['嵌套参数', '{"name":"Edit","arguments":{"file_path":"a.js","old_string":"x","new_string":"y"}}', 'calls:Edit'],
  // 多调用
  ['tool_calls 多调用', '{"tool_calls":[{"name":"Read","arguments":{"file_path":"a"}},{"name":"Bash","arguments":{"command":"ls"}}]}', 'calls:Read,Bash'],
  // 代码块包裹
  ['```json 代码块', '```json\n{"name":"Bash","arguments":{"command":"ls -la"}}\n```', 'calls:Bash'],
  // JSON 后面跟着解释文字
  ['JSON + 尾随说明', '{"name":"Glob","arguments":{"pattern":"**/*.js"}} 我查一下有哪些 JS 文件。', 'calls:Glob'],
  // 非法 JSON(反斜杠未转义)也要能救回来
  ['Windows 路径反斜杠', '{"name":"Read","arguments":{"file_path":"C:\\Users\\a.txt"}}', 'calls:Read'],
  // 正常散文不能被误判
  ['普通回答', '这是一只很可爱的狸花猫。', 'text'],
  ['散文里出现花括号', '示例配置长这样：{"name":"demo","arguments":{"a":1}} ，仅供参考。', 'text'],
];

console.log('=== parseResponse 回归 ===');
for (const [label, raw, expect] of cases) check(label, raw, expect);

console.log(`\n通过 ${pass} / ${pass + fail}`);
process.exit(fail ? 1 : 0);
