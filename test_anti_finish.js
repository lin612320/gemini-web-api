// 验证"伪收尾识别"与"任务锚点"两个改动是否真的生效
// 运行: node test_anti_finish.js
const { looksLikeFalseFinish, messagesToPrompt, extractTaskAnchor } = require('./lib/prompt');

let pass = 0, fail = 0;
function check(name, actual, expect) {
  const ok = actual === expect;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  (got ${actual}, want ${expect})`);
  ok ? pass++ : fail++;
}

// --- 1. 伪收尾:应该命中 ---
const shouldHit = {
  '截图原文(读完 9 个文件 + 请告诉我)':
    '目前已经查看了 gemini-api 的 package.json、config.json、lib/ 目录和 README.md，主要信息如下：项目定位：gemini-web-api（v1.0.0）。目前没有待执行的特定任务；如果你有想进一步查看的文件或要做的修改，请告诉我。',
  '典型征询收尾': '我已经梳理完项目结构了。需要我继续帮你写代码吗？',
  '纯调研无交付': '我已读取了 README.md 和 server.js，了解了大致的架构。',
  '下一步建议式收尾': '接下来可以这样推进：先建仓库，再写代码。下一步建议你先确认目录名。',
  '如需进一步式': '以上就是当前的分析结论。如需进一步优化，我可以继续。',
};

// --- 2. 正常回复:不应该命中 ---
const shouldMiss = {
  '工具调用JSON': '{"tool_calls":[{"name":"Read","arguments":{"file_path":"a.txt"}}]}',
  '真交付短回复': '已创建 chatgpt-api/server.js 并推送成功，commit 3f2a1c9。',
  '纯事实回答': 'dailyLimit 是 200，配置在 config.json 第 2 行。',
  '长文回答(超过1500字符)': 'x'.repeat(1600),
  '带交付动词的调研': '我已读取了 9 个文件，并已写入 chatgpt-api/README.md 与 server.js，推送到 main。',
};

console.log('--- 伪收尾应命中 ---');
for (const [k, v] of Object.entries(shouldHit)) check(k, looksLikeFalseFinish(v), true);
console.log('--- 正常回复不应命中 ---');
for (const [k, v] of Object.entries(shouldMiss)) check(k, looksLikeFalseFinish(v), false);

// --- 3. 任务锚点必须出现在提示词里,且不被压缩挤掉 ---
const longHistory = [{ role: 'system', content: 'S'.repeat(40000) }];
longHistory.push({ role: 'user', content: '现在我需要你模仿 gemini-api 把网页版 gpt 配置成 ChatGPT-web 模型 api，并开源在 github 上，建立仓库 Chat-GPT-web' });
for (let i = 0; i < 60; i++) {
  longHistory.push({ role: 'assistant', content: null, tool_calls: [{ id: 'c' + i, type: 'function', function: { name: 'Read', arguments: '{"file_path":"f' + i + '.js"}' } }] });
  longHistory.push({ role: 'tool', tool_call_id: 'c' + i, content: '文件内容 '.repeat(300) });
}
const tools = [{ type: 'function', function: { name: 'Read', description: 'Read file', parameters: { type: 'object', properties: { file_path: { type: 'string' } }, required: ['file_path'] } } }];
const out = messagesToPrompt(longHistory, tools, { systemMax: 4500, totalMax: 16000 });

check('锚点块存在', out.includes('本次任务锚点'), true);
check('锚点含"Chat-GPT-web"', out.includes('Chat-GPT-web'), true);
check('锚点含"开源在 github"', out.includes('开源在 github'), true);
check('禁止伪收尾规则存在', out.includes('禁止伪收尾'), true);
check('提示词未超预算', out.length <= 16000 + 1200, true);
console.log(`提示词长度 ${out.length} 字符 / 历史 ${longHistory.length} 条`);
console.log('锚点抽取结果:', extractTaskAnchor(longHistory).slice(0, 60) + '…');

console.log(`\n合计: ${pass} 通过, ${fail} 失败`);
process.exit(fail ? 1 : 0);
