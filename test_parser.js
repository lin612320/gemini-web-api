const { parseResponse } = require('./lib/prompt');

const tools = [
  { type: 'function', function: { name: 'Read' } },
  { type: 'function', function: { name: 'Bash' } },
  { type: 'function', function: { name: 'Grep' } },
];

const cases = [
  ['A 简化单调用+反斜杠路径', '{"name":"Read","arguments":{"file_path":"D:\\demo\\config.json"}}'],
  ['B 前置JSON标签+标准结构', 'JSON\n{"tool_calls":[{"id":"call_1","type":"function","function":{"name":"Read","arguments":"{\\"file_path\\":\\"D:\\\\demo\\\\config.json\\"}"}}]}'],
  ['C 简化多调用', '{"tool_calls":[{"name":"Read","arguments":{"file_path":"C:/a.txt"}},{"name":"Bash","arguments":{"command":"ls"}}]}'],
  ['D 代码块包裹', '```json\n{"name":"Grep","arguments":{"pattern":"port","path":"D:\\demo"}}\n```'],
  ['E 普通文本', '你好!有什么可以帮你?'],
  ['F 未知工具名', '{"name":"Hack","arguments":{}}'],
  ['G 未转义arguments', '{"tool_calls":[{"function":{"name":"Bash","arguments":"{"command":"dir"}"}}]}'],
];

for (const [label, txt] of cases) {
  const r = parseResponse(txt, tools);
  const out = r.type === 'tool_calls'
    ? JSON.stringify(r.tool_calls.map((c) => c.function))
    : 'TEXT: ' + String(r.text).slice(0, 30).replace(/\n/g, ' ');
  console.log('[' + label + '] => ' + r.type + ' | ' + out);
}
