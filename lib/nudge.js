// 续跑纠偏(anti-false-finish)
//
// 背景:网页版模型跑端到端任务时最常见的退化,是"读几个文件 → 回一段总结 → 问用户下一步"。
// 宿主只看到一段自然语言,就认为本轮结束,任务从此断在半路。提示词层已经写了禁止伪收尾,
// 但实测仍会复发,所以协议层再兜一道:识别到伪收尾就追加续跑指令重问。
//
// 单独成模块的理由:这段逻辑必须能被离线单测,不能只靠"跑一次真实请求看看"。
const { looksLikeFalseFinish } = require('./prompt');

const DELIVERED = '__DELIVERED__';

// 该不该续跑
function shouldNudge(opts) {
  const o = opts || {};
  if (!o.hasTools) return false;                 // 纯问答请求不要干预
  if ((o.rounds || 0) >= (o.maxRounds || 0)) return false;
  if ((o.elapsedMs || 0) >= (o.budgetMs || 0)) return false;   // 总耗时到顶,重问会让宿主超时
  // 调试开关:把兜底链路强行跑一遍,验证"重问 → 恢复工具调用"这条路本身是通的。
  // 正常使用时不要开,否则每轮都会多问一次。
  if (process.env.NUDGE_FORCE === '1') return true;
  return looksLikeFalseFinish(o.text);
}

// 续跑指令:给模型两条路,必须二选一,不留"再总结一次"的空间
function buildNudgePrompt(basePrompt) {
  return String(basePrompt || '')
    + '\n\n===== 续跑指令(优先于以上全部内容) =====\n'
    + '上一轮你用自然语言结束了,但【任务锚点】里的目标还没有交付。现在按顺序判断:\n'
    + `- 目标确实还没交付:不要解释、不要总结、不要询问,直接按上面的 JSON 格式输出下一步函数调用。\n`
    + `- 如果目标已经全部交付:只输出一行 ${DELIVERED}。\n`
    + '==========================================';
}

// 判断模型是否翻案("其实已经交付了")
function isDeliveredReply(text) {
  return new RegExp(DELIVERED).test(String(text || ''));
}

module.exports = { shouldNudge, buildNudgePrompt, isDeliveredReply, DELIVERED };
