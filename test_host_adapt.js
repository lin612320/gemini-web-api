// 验证提示词与解析逻辑是否随"宿主实际挂载的工具集"自适应。
// 起因:在 dsh 里请求出图,回复是一句"要调用的 ToolSearch 不在当前函数清单里(共 44 个)…
// 需要的能力可以用 ToolSearch 先装载"—— 因为提示词把 ToolSearch/ImageGen 写死了,
// 而 dsh 的清单里这两个函数都不存在。
const { messagesToPrompt, parseResponse } = require('./lib/prompt');

let pass = 0, fail = 0;
function check(label, cond, extra) {
  if (cond) { pass++; console.log('  ok  ' + label); }
  else { fail++; console.log('  FAIL ' + label + (extra ? '  → ' + extra : '')); }
}
const t = (name) => ({ type: 'function', function: { name, description: name, parameters: { type: 'object', properties: {} } } });

// dsh 的 44 个工具:没有任何出图能力,也没有 ToolSearch
const DSH = [
  'ask_user_question', 'create_goal', 'edit', 'exit_plan_mode', 'get_goal', 'glob', 'grep',
  'interrupt_agent', 'job_kill', 'job_list', 'job_output', 'lingshu_cg', 'read', 'write',
  'bash', 'todo_write', 'web_fetch', 'web_search', 'task', 'notebook_edit', 'skill',
  'agent_list', 'plan_mode', 'memory_read', 'memory_write', 'mcp_call', 'python', 'git_diff',
  'git_log', 'git_status', 'lint', 'typecheck', 'test_run', 'apply_patch', 'list_dir',
  'file_info', 'search_files', 'symbol_lookup', 'rename_symbol', 'format_code',
  'install_deps', 'run_script', 'container_exec', 'view_image',
].map(t);

// WorkBuddy 的形态:ImageGen 是 deferred,列在清单里的是 ToolSearch 等
const WB = [
  'Bash', 'Read', 'Edit', 'Write', 'Glob', 'Grep', 'ToolSearch', 'ViewImage',
  'WebFetch', 'WebSearch', 'TaskCreate', 'TaskUpdate', 'present_files',
].map(t);

const ask = [{ role: 'user', content: '帮我生成一只可爱的鲸鱼娘图片' }];

console.log('\n[1] dsh 清单:提示词不应出现 ToolSearch / ImageGen');
const pDsh = messagesToPrompt(ask, DSH, {});
check('不含 ToolSearch 字样', !/ToolSearch/.test(pDsh), pDsh.match(/.{0,40}ToolSearch.{0,40}/));
check('不含 ImageGen 字样', !/ImageGen/.test(pDsh));
check('明确要求"不具备就直说"', /不具备|没有这个能力|没有出图函数/.test(pDsh));
check('保留中文规则骨架', /硬性规则/.test(pDsh));

console.log('\n[2] dsh 清单:模型仍编造 ToolSearch,降级文案不应再推荐 ToolSearch');
const r2 = parseResponse('{"name":"ToolSearch","arguments":{"tool_names":["ImageGen"]}}', DSH);
check('结果是 text 而不是 tool_calls', r2.type === 'text', r2.type);
check('文案不再推荐 ToolSearch 装载', !/ToolSearch 先装载/.test(r2.text || ''), r2.text);
check('文案点明清单里没有承接工具', /没有能承接|换原生模型/.test(r2.text || ''), r2.text);

console.log('\n[3] WorkBuddy 清单:出图仍走 ToolSearch 补桥(回归)');
const pWb = messagesToPrompt(ask, WB, {});
check('提示词给的是 ToolSearch 装载示例', /ToolSearch/.test(pWb) && /tool_names/.test(pWb));
const r3 = parseResponse('{"name":"google:image_gen","arguments":{"prompt":"a cute whale girl"}}', WB);
check('补桥为 ToolSearch', r3.type === 'tool_calls' && r3.tool_calls[0].function.name === 'ToolSearch', JSON.stringify(r3).slice(0, 120));
check('标记 bridged=image', r3.bridged === 'image');
check('queries 带上了原始描述', /cute whale girl/.test(r3.tool_calls[0].function.arguments));

console.log('\n[4] 清单里真有出图工具时,直接映射而不是补桥');
const WB2 = [...WB, t('ImageGen')];
const pWb2 = messagesToPrompt(ask, WB2, {});
check('提示词点名 ImageGen 并给参数示例', /"name":"ImageGen"/.test(pWb2), pWb2.match(/.{0,30}ImageGen.{0,60}/));
const r4 = parseResponse('{"name":"image_generation","arguments":{"prompt":"whale girl"}}', WB2);
check('映射到 ImageGen', r4.type === 'tool_calls' && r4.tool_calls[0].function.name === 'ImageGen', JSON.stringify(r4).slice(0, 120));
check('不打补桥标记', !r4.bridged);

console.log('\n[5] dsh 正常工具调用不受影响');
const r5 = parseResponse('{"name":"read","arguments":{"file_path":"C:/a.txt"}}', DSH);
check('read 正常解析', r5.type === 'tool_calls' && r5.tool_calls[0].function.name === 'read', JSON.stringify(r5).slice(0, 100));

console.log('\n[6] 工具清单超预算时分级降级,不能把参数 schema 抹成裸名单');
const rich = DSH.map((x) => ({
  type: 'function',
  function: {
    name: x.function.name,
    description: 'Execute the operation against the workspace, honouring permissions.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string' }, content: { type: 'string' }, mode: { type: 'string', enum: ['a', 'b'] },
        recursive: { type: 'boolean' }, limit: { type: 'number' }, pattern: { type: 'string' },
      },
      required: ['path', 'content'],
    },
  },
}));
const pRich = messagesToPrompt(ask, rich, {});
const blockRich = pRich.split('函数清单:')[1].split('输出格式')[0].trim();
check('清单段未超上限', blockRich.length <= 4000, blockRich.length + ' 字符');
check('仍保留参数名', /\(path\*/.test(blockRich), blockRich.split('\n')[0]);
check('没有退化成只剩函数名', /\(/.test(blockRich));

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
process.exit(fail ? 1 : 0);
