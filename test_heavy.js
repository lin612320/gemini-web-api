// 复现 harness(WorkBuddy 等)的真实重负载:大系统提示 + 多个工具 + 长历史
// 用途:验证提示词压缩效果与单轮耗时
const { messagesToPrompt } = require('./lib/prompt');

const toolNames = ['Read','ViewImage','Write','Edit','Glob','Grep','Bash','PowerShell',
  'TaskCreate','TaskGet','TaskUpdate','TaskOutput','WebFetch','WebSearch','AskUserQuestion',
  'DeferExecuteTool','automation_update','present_files','show_widget','widget_guidelines',
  'TaskList','Skill','Agent','ToolSearch'];

const tools = toolNames.map((n) => ({
  type: 'function',
  function: {
    name: n,
    description: '工具 ' + n + ' 的描述文本，' + '用于执行各种操作。'.repeat(6),
    parameters: {
      type: 'object',
      properties: {
        file_path: { type: 'string', description: '文件路径' },
        limit: { type: 'number' },
        offset: { type: 'number' },
        command: { type: 'string' },
      },
      required: ['file_path'],
    },
  },
}));

const sysPrompt = ('你是 WorkBuddy，一个强大的 AI 助手。以下是你的完整行为规范与工具使用策略。\n'.repeat(300))
  .slice(0, 54000);

const messages = [{ role: 'system', content: sysPrompt }];
for (let i = 0; i < 30; i++) {
  messages.push({ role: 'user', content: `第 ${i} 轮问题：请分析项目结构与依赖关系。` + '补充说明文字。'.repeat(40) });
  messages.push({ role: 'assistant', content: `第 ${i} 轮回答：我来查看。` + '分析结论说明。'.repeat(40) });
}
messages.push({ role: 'user', content: '你好，用一句话介绍你自己。' });

const prompt = messagesToPrompt(messages, tools, require('./config.json').promptBudget);
console.log('原始规模: messages=' + messages.length + '  tools=' + tools.length
  + '  system=' + sysPrompt.length + '  rawToolsJson=' + JSON.stringify(tools).length);
console.log('压缩后提示词字符数:', prompt.length);
console.log('---- 前 900 字符 ----');
console.log(prompt.slice(0, 900));
console.log('---- 后 400 字符 ----');
console.log(prompt.slice(-400));
