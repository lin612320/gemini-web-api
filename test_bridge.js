// 图像生成补桥回归:模型编 google:image_gen / image_generation 这类名字时,
// 代理必须自动补一次 ToolSearch 把 ImageGen 装进上下文,而不是回一段"清单里没有"的解释。
const { parseResponse } = require('./lib/prompt');

const NAMES = ['Read', 'ViewImage', 'Write', 'Edit', 'Glob', 'Grep', 'Bash', 'PowerShell',
  'TaskCreate', 'TaskGet', 'TaskUpdate', 'TaskOutput', 'WebFetch', 'WebSearch', 'AskUserQuestion',
  'DeferExecuteTool', 'automation_update', 'present_files', 'show_widget', 'widget_guidelines',
  'TaskList', 'Skill', 'Agent', 'ToolSearch'];
const mk = (names) => names.map((n) => ({ type: 'function', function: { name: n, parameters: { properties: {} } } }));
const TOOLS = mk(NAMES);
const NO_TS = mk(NAMES.filter((n) => n !== 'ToolSearch'));

let pass = 0, fail = 0;
function check(label, raw, tools, expect) {
  const r = parseResponse(raw, tools);
  const got = r.type === 'tool_calls' ? 'calls:' + r.tool_calls.map((c) => c.function.name).join(',') : 'text';
  const leak = r.type === 'text' && /"arguments"\s*:/.test(r.text || '');
  const ok = got === expect && !leak;
  if (ok) { pass++; console.log(`  ✔ ${label} -> ${got}${r.bridged ? ' [bridged:' + r.bridged + ']' : ''}`); }
  else {
    fail++;
    console.log(`  ✘ ${label} 期望 ${expect} 实际 ${got}${leak ? ' 【泄漏原始 JSON】' : ''}`);
    console.log('     ', JSON.stringify(r).slice(0, 260));
  }
  return r;
}

console.log('=== 图像生成补桥 ===');

check('google:image_gen', '{"name":"google:image_gen","arguments":{"prompt":"一只布偶猫"}}', TOOLS, 'calls:ToolSearch');
check('image_generation', '{"name":"image_generation","arguments":{"prompt":"猫"}}', TOOLS, 'calls:ToolSearch');
check('generate_image', '{"name":"generate_image","arguments":{"description":"猫"}}', TOOLS, 'calls:ToolSearch');
check('tools.generateImage', '{"name":"tools.generateImage","arguments":{"prompt":"猫"}}', TOOLS, 'calls:ToolSearch');
check('draw 变体', '{"name":"draw_picture","arguments":{"prompt":"猫"}}', TOOLS, 'calls:ToolSearch');
check('代码块包裹的畸形 JSON', '```json\n{"name":"google:image_gen","arguments":{"prompt":"猫"}}\n```', TOOLS, 'calls:ToolSearch');
check('JSON 后跟说明', '{"name":"image_gen","arguments":{"prompt":"猫"}} 我来生成。', TOOLS, 'calls:ToolSearch');

// 补桥参数必须真的指名 ImageGen,并能带上原始描述当检索线索
const r = parseResponse('{"name":"google:image_gen","arguments":{"prompt":"一只可爱的布偶猫"}}', TOOLS);
if (r.type === 'tool_calls') {
  const args = JSON.parse(r.tool_calls[0].function.arguments);
  const okName = Array.isArray(args.tool_names) && args.tool_names.includes('ImageGen');
  const okHint = (args.queries || []).some((q) => String(q).includes('布偶猫'));
  if (okName && okHint) { pass++; console.log('  ✔ 补桥参数含 tool_names:ImageGen 且保留原描述'); }
  else { fail++; console.log('  ✘ 补桥参数不对:', JSON.stringify(args)); }
}

// 清单里没有 ToolSearch 时,不能瞎编,退回人话
check('无 ToolSearch 清单 → 人话', '{"name":"google:image_gen","arguments":{"prompt":"猫"}}', NO_TS, 'text');

// ImageGen 已在清单里时,直接透传,不要多绕一轮 ToolSearch
const WITH_IG = mk([...NAMES, 'ImageGen']);
check('ImageGen 已挂载 → 直接调用', '{"name":"google:image_gen","arguments":{"prompt":"猫"}}', WITH_IG, 'calls:ImageGen');

// 非图像类编造名仍走解释文本
check('编造 Read2 → 人话', '{"name":"Read2","arguments":{"file_path":"a"}}', TOOLS, 'text');

console.log(`\n通过 ${pass} / ${pass + fail}`);
process.exit(fail ? 1 : 0);
