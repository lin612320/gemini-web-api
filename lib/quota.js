// 额度统计层:本地请求计数 + 可配置每日上限 + JSON 持久化
const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '..', 'data');
const CONFIG_PATH = path.join(__dirname, '..', 'config.json');

function todayKey() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function loadConfig() {
  try {
    return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  } catch (_) {
    return { dailyLimit: 200 };
  }
}

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
}

function dayFile() {
  ensureDataDir();
  return path.join(DATA_DIR, `${todayKey()}.json`);
}

function loadDay() {
  try {
    return JSON.parse(fs.readFileSync(dayFile(), 'utf8'));
  } catch (_) {
    return { date: todayKey(), requests: 0, tokens: 0, records: [] };
  }
}

function saveDay(data) {
  fs.writeFileSync(dayFile(), JSON.stringify(data, null, 2), 'utf8');
}

class Quota {
  constructor() {
    this.config = loadConfig();
  }

  // 记录一次请求
  record(sessionId, usage, success, model) {
    const d = loadDay();
    d.requests += 1;
    if (success && usage) d.tokens += usage.total_tokens || 0;
    d.records.push({
      time: new Date().toISOString(),
      session: sessionId,
      model: model || 'gemini-web',
      success,
      tokens: usage ? usage.total_tokens : 0,
    });
    saveDay(d);
    return this.status();
  }

  // 查询今日额度状态
  status() {
    const d = loadDay();
    const limit = this.config.dailyLimit || 200;
    const used = d.requests;
    const remaining = Math.max(0, limit - used);
    return {
      date: d.date,
      limit,
      used,
      remaining,
      tokens_used: d.tokens,
      percent_used: Math.min(100, Math.round((used / limit) * 100)),
      note: '网页端不公开真实额度,此为本地计数估算。可在 config.json 调整 dailyLimit。',
    };
  }

  // 检查是否超额
  exceeded() {
    return this.status().remaining <= 0;
  }

  // 查询历史日期列表
  history() {
    ensureDataDir();
    return fs.readdirSync(DATA_DIR)
      .filter((f) => f.endsWith('.json'))
      .map((f) => f.replace('.json', ''))
      .sort()
      .reverse();
  }
}

module.exports = { Quota };
