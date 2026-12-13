// 线上复现验证:用和翻车时完全相同的场景(工具清单里没有生图工具)再问一次
const body = {
  model: 'gemini-web',
  stream: false,
  messages: [{ role: 'user', content: '帮我生成一只可爱的狸花猫' }],
  tools: [{
    type: 'function',
    function: {
      name: 'Read',
      description: '读取本地文件内容',
      parameters: { type: 'object', properties: { file_path: { type: 'string' } }, required: ['file_path'] },
    },
  }],
};

const t0 = Date.now();
fetch('http://127.0.0.1:8317/v1/chat/completions', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
})
  .then((r) => r.json())
  .then((j) => {
    const msg = (j.choices && j.choices[0] && j.choices[0].message) || {};
    console.log('耗时 %d ms  finish=%s', Date.now() - t0, j.choices && j.choices[0] && j.choices[0].finish_reason);
    console.log('tool_calls:', JSON.stringify(msg.tool_calls || null));
    console.log('--- content ---');
    console.log(msg.content || '(空)');
    const bad = /"arguments"\s*:/.test(msg.content || '');
    console.log('\n结论:', bad ? '✘ 仍在泄漏原始 JSON' : '✔ 正文干净,没有再出现工具调用 JSON');
  })
  .catch((e) => console.error('请求失败:', e.message));
