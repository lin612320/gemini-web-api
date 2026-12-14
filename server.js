// Gemini Web API - OpenAI 兼容代理服务
// 让本地 harness/agent 通过标准 /v1/chat/completions 端点调用网页版 Gemini
const http = require('http');
const fs = require('fs');
const path = require('path');
const { GeminiEngine } = require('./lib/engine');
const { messagesToPrompt, parseResponse } = require('./lib/prompt');
const { shouldNudge, buildNudgePrompt, isDeliveredReply } = require('./lib/nudge');
const { Quota } = require('./lib/quota');
const { collectImageParts, materializeImages, saveGeneratedImages, ensureDir } = require('./lib/images');
const selfSetup = require('./lib/selfsetup');

const PORT = process.env.PORT || 8317;

// 读取配置(提示词预算、引擎超时、额度上限)
let CONFIG = {};
try { CONFIG = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf8')); } catch (_) {}
const PROMPT_BUDGET = CONFIG.promptBudget || {};
const ENGINE_TIMEOUT = CONFIG.engineTimeoutMs || 90000;

// 续跑纠偏:识别到"伪收尾"时自动重问的预算。
// 每轮网页端约 40 秒,所以次数和时间都必须卡死,否则 harness 先超时。
const NUDGE_MAX = (CONFIG.nudge && CONFIG.nudge.maxRounds) || 1;
const NUDGE_BUDGET_MS = (CONFIG.nudge && CONFIG.nudge.budgetMs) || 150000;
const JSON_PROMPT_LIMIT = PROMPT_BUDGET.totalMax || 11000;
const IMG_CFG = {
  enabled: true,
  uploadDir: 'data/uploads',
  outputDir: 'data/output',
  maxImages: 4,
  maxBytes: 10 * 1024 * 1024,
  ...(CONFIG.images || {}),
};

// ── 通道(engine lane)────────────────────────────────────────────
// 主通道接管已登录的 Chrome(9222),游客通道接管一份从未登录过的独立 Chrome(9223)。
// 两条通道各自持有浏览器实例与串行队列,通过 /v1/models 暴露成不同 model id,
// 由调用方自己选 —— 想降低主号被风控的概率,就切到游客档。
const GUEST_CFG = { enabled: true, cdp: 'http://127.0.0.1:9223', ...(CONFIG.guest || {}) };
// 自举配置:启动时自检并补齐 Node/playwright-core/Chrome/CDP
const SELF_CFG = {
  auto: true,
  allowAnyPackage: false,
  allowedPackages: ['playwright-core', 'playwright'],
  ...(CONFIG.selfsetup || {}),
};
const LANE_CFG = CONFIG.lanes || {};
const AUTO_START_BROWSER = SELF_CFG.auto !== false;
let selfSetupState = null;

const engines = {
  'gemini-web': new GeminiEngine({
    cdpUrl: (LANE_CFG['gemini-web'] || {}).cdp || process.env.GEMINI_CDP || 'http://127.0.0.1:9222',
    profile: (LANE_CFG['gemini-web'] || {}).profile,
    label: '已登录主通道',
    autoStartBrowser: AUTO_START_BROWSER,
  }),
};
if (GUEST_CFG.enabled) {
  engines['gemini-guest'] = new GeminiEngine({
    cdpUrl: (LANE_CFG['gemini-guest'] || {}).cdp || GUEST_CFG.cdp,
    profile: (LANE_CFG['gemini-guest'] || {}).profile,
    label: '匿名游客通道',
    autoStartBrowser: AUTO_START_BROWSER,
  });
}
// gemini-web-pro 是老别名,历史上就和 gemini-web 同源,保持向后兼容
const MODEL_ALIASES = { 'gemini-web-pro': 'gemini-web' };

function laneFor(model) {
  const id = MODEL_ALIASES[model] || model;
  return engines[id] ? id : 'gemini-web';
}
function engineFor(model) {
  return engines[laneFor(model)];
}

const quota = new Quota();

function json(res, code, obj) {
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  });
  res.end(JSON.stringify(obj));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => { data += c; });
    req.on('end', () => {
      try { resolve(JSON.parse(data || '{}')); }
      catch (e) { reject(new Error('JSON 解析失败: ' + e.message)); }
    });
  });
}

function chatId() {
  return 'chatcmpl-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

// 处理 chat completion
async function handleChat(body, res) {
  const { messages, tools, stream, model } = body;

  // 调试:记录真实请求摘要
  try {
    const sysLen = (messages || []).filter(m => m.role === 'system')
      .map(m => typeof m.content === 'string' ? m.content.length : JSON.stringify(m.content).length)
      .reduce((a, b) => a + b, 0);
    const dbg = {
      time: new Date().toISOString(),
      model,
      stream: !!stream,
      msgCount: (messages || []).length,
      toolCount: (tools || []).length,
      systemChars: sysLen,
      roles: (messages || []).map(m => m.role),
      toolNames: (tools || []).map(t => t.function && t.function.name).slice(0, 50),
      bodyKeys: Object.keys(body),
      contentTypes: (messages || []).map(m => typeof m.content),
    };
    console.log('[REQ]', JSON.stringify(dbg));
    require('fs').appendFileSync(require('path').join(__dirname, 'data', 'requests.log'),
      JSON.stringify(dbg) + '\n');
  } catch (_) {}

  if (!Array.isArray(messages) || messages.length === 0) {
    return json(res, 400, { error: { message: 'messages 不能为空', type: 'invalid_request' } });
  }

  if (quota.exceeded()) {
    return json(res, 429, {
      error: { message: '今日请求额度已用尽(本地计数)。可在 config.json 调整 dailyLimit。', type: 'quota_exceeded' },
    });
  }

  // 会话 ID:支持客户端传 user 或 conversation_id,否则用默认
  const sessionId = body.user || body.conversation_id || 'default';
  const hasTools = Array.isArray(tools) && tools.length > 0;
  const prompt = messagesToPrompt(messages, tools, PROMPT_BUDGET);
  const t0 = Date.now();

  // 输入图片:落盘后上传到网页端
  let imageFiles = [];
  if (IMG_CFG.enabled) {
    try {
      const parts = collectImageParts(messages).slice(0, IMG_CFG.maxImages);
      if (parts.length) {
        imageFiles = await materializeImages(parts, path.join(__dirname, IMG_CFG.uploadDir), IMG_CFG.maxBytes);
      }
    } catch (_) { imageFiles = []; }
  }

  // 提前记录压缩结果,便于定位"卡住"是提示词过长还是页面问题
  console.log(`[PROMPT] ${prompt.length} 字符 (预算 ${JSON_PROMPT_LIMIT}) 图片 ${imageFiles.length} 张`);
  try {
    fs.appendFileSync(path.join(__dirname, 'data', 'requests.log'),
      JSON.stringify({ time: new Date().toISOString(), promptLen: prompt.length, phase: 'built' }) + '\n');
  } catch (_) {}

  // 流式:必须立即返回响应头并保持心跳
  // 否则 Gemini 一轮要几十秒~上百秒,客户端会因等不到首字节而超时/中止
  let heartbeat = null;
  if (stream) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
      'Access-Control-Allow-Origin': '*',
    });
    res.write(': connected\n\n');
    heartbeat = setInterval(() => {
      try { res.write(': ping\n\n'); } catch (_) {}
    }, 5000);
  }

  // 响应对象与发送器需提前准备:流式时要把网页端增量实时转发出去
  const base = {
    id: chatId(),
    object: stream ? 'chat.completion.chunk' : 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: model || 'gemini-web',
  };
  const send = (obj) => { try { res.write(`data: ${JSON.stringify(obj)}\n\n`); } catch (_) {} };
  let streamedAny = false;
  let firstDelta = true;
  let streamedText = '';

  // 流式时代理必须先"看一眼开头"再决定要不要往外推。
  // 原因:网页端模型有时直接吐 {"name":...,"arguments":...} 这种工具调用 JSON。
  // 如果边生成边转发,等结束时才发现这是工具调用,那段 JSON 早就进客户端了,收不回来,
  // 用户看到的就是一坨乱码。所以:
  //   probe 阶段先攒着,确认是正常散文才转为 pass 直通;
  //   一旦开头是 { [ ` 就进入 hold,全程憋住,结束后按最终解析结果一次性输出。
  // 带 tools 的请求直接 hold 到底:这类请求可能要续跑重问,
  // 提前推给客户端的文本收不回来,续跑后就会前后矛盾。
  let streamMode = stream ? (hasTools ? 'hold' : 'probe') : 'off';
  let probeBuf = '';

  const sendDelta = (delta) => {
    if (!delta) return;
    const d = firstDelta ? { role: 'assistant', content: delta } : { content: delta };
    firstDelta = false;
    streamedAny = true;
    streamedText += delta;
    send({ ...base, choices: [{ index: 0, delta: d, finish_reason: null }] });
  };

  const onDelta = stream
    ? (delta) => {
        if (!delta) return;
        if (streamMode === 'pass') return sendDelta(delta);
        if (streamMode === 'hold') return;
        probeBuf += delta;
        const t = probeBuf.replace(/^\s+/, '');
        if (!t) return;
        if (t[0] === '{' || t[0] === '[' || t[0] === '`') { streamMode = 'hold'; return; }
        streamMode = 'pass';
        const out = probeBuf;
        probeBuf = '';
        sendDelta(out);
      }
    : null;

  let result;
  const lane = laneFor(model);
  const engine = engineFor(model);
  try {
    result = await engine.ask(prompt, sessionId, ENGINE_TIMEOUT, onDelta, imageFiles);

    // ---- 续跑纠偏(anti-false-finish) ----
    // 网页端模型最典型的退化:读几个文件就回"主要信息如下 / 请告诉我下一步",把调研当成交付。
    // 宿主只看到一段自然语言,就认为这一轮结束了,任务从此断在半路。
    // 提示词层已经写了禁止伪收尾,但实测它仍会复发,所以协议层必须兜一道。
    if (hasTools) {
      let nudges = 0;
      while (shouldNudge({
        hasTools, text: result.text, rounds: nudges,
        maxRounds: NUDGE_MAX, elapsedMs: Date.now() - t0, budgetMs: NUDGE_BUDGET_MS,
      })) {
        nudges++;
        let r2 = null;
        try {
          // 第二轮不再重复上传图片:附件已随首轮进过页面,重传既慢又可能卡处理
          r2 = await engine.ask(buildNudgePrompt(prompt), sessionId, ENGINE_TIMEOUT, onDelta, []);
        } catch (e2) {
          try {
            fs.appendFileSync(path.join(__dirname, 'data', 'requests.log'),
              JSON.stringify({ time: new Date().toISOString(), phase: 'nudge_error', n: nudges, error: e2.message }) + '\n');
          } catch (_) {}
          break;
        }
        if (!r2 || !r2.text) break;
        const delivered = isDeliveredReply(r2.text);
        try {
          fs.appendFileSync(path.join(__dirname, 'data', 'requests.log'), JSON.stringify({
            time: new Date().toISOString(),
            phase: 'nudge', n: nudges, delivered,
            prevReplyHead: String(result.text || '').replace(/\s+/g, ' ').slice(0, 80),
            nextReplyHead: String(r2.text || '').replace(/\s+/g, ' ').slice(0, 80),
          }) + '\n');
        } catch (_) {}
        if (delivered) break;   // 模型翻案:上一轮确实已交付,保留原文
        result = r2;            // 否则用续跑结果覆盖(它应该带着函数调用)
      }
      if (nudges) {
        try {
          fs.appendFileSync(path.join(__dirname, 'data', 'requests.log'),
            JSON.stringify({ time: new Date().toISOString(), phase: 'nudge_done', rounds: nudges, elapsedMs: Date.now() - t0 }) + '\n');
        } catch (_) {}
      }
    }
  } catch (e) {
    quota.record(sessionId, null, false, model);
    if (heartbeat) clearInterval(heartbeat);
    try {
      fs.appendFileSync(path.join(__dirname, 'data', 'requests.log'),
        JSON.stringify({ time: new Date().toISOString(), error: e.message, code: e.code || '', promptLen: prompt.length, elapsedMs: Date.now() - t0 }) + '\n');
    } catch (_) {}
    if (stream) {
      // 这些情况直接降级成一条正常的助手文本。
      // 抛错会让部分 harness(如 WorkBuddy)保持"正在响应"状态不结束,用户只看到转圈。
      const soft = e.code === 'TIMEOUT' || e.code === 'NEED_LOGIN' || e.code === 'UPLOAD_STUCK' || e.code === 'CDP_DOWN';
      if (soft) {
        const fallback = e.code === 'TIMEOUT'
          ? '（Gemini 网页端本次响应超时。网页端单轮通常需要 10-40 秒，'
            + '当前提示词约 ' + prompt.length + ' 字符。可以稍后重试，或把问题拆小一些。）'
          : '（' + e.message + '）';
        try {
          res.write(`data: ${JSON.stringify({
            id: chatId(),
            object: 'chat.completion.chunk',
            created: Math.floor(Date.now() / 1000),
            model: model || 'gemini-web',
            choices: [{ index: 0, delta: { role: 'assistant', content: fallback }, finish_reason: null }],
          })}\n\n`);
          res.write(`data: ${JSON.stringify({
            id: chatId(),
            object: 'chat.completion.chunk',
            created: Math.floor(Date.now() / 1000),
            model: model || 'gemini-web',
            choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
          })}\n\n`);
          res.end('data: [DONE]\n\n');
        } catch (_) {}
        return;
      }
      try {
        res.write(`data: ${JSON.stringify({ error: { message: e.message, type: e.code === 'NEED_LOGIN' ? 'need_login' : 'upstream_error' } })}\n\n`);
        res.end('data: [DONE]\n\n');
      } catch (_) {}
      return;
    }
    // 非流式:登录/上传/通道未启动 属于配置问题,返回 400 更贴近调用方的心智
    const code = (e.code === 'NEED_LOGIN' || e.code === 'UPLOAD_STUCK' || e.code === 'CDP_DOWN') ? 400 : 502;
    return json(res, code, {
      error: {
        message: e.message,
        type: e.code === 'NEED_LOGIN' ? 'need_login' : (e.code === 'CDP_DOWN' ? 'lane_down' : 'upstream_error'),
        lane,
      },
    });
  }
  if (heartbeat) clearInterval(heartbeat);
  try {
    fs.appendFileSync(path.join(__dirname, 'data', 'requests.log'),
      JSON.stringify({ time: new Date().toISOString(), ok: true, promptLen: prompt.length, replyLen: (result.text || '').length, elapsedMs: Date.now() - t0, timing: result.timing || null }) + '\n');
  } catch (_) {}

  quota.record(sessionId, result.usage, true, model);

  // 生成的图片落盘,再把本地路径追加到回答末尾(harness 可直接读取)
  let savedImages = [];
  if (IMG_CFG.enabled && Array.isArray(result.imageUrls) && result.imageUrls.length) {
    try {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const outDir = path.join(__dirname, IMG_CFG.outputDir, stamp);
      savedImages = await saveGeneratedImages(result.imageUrls, outDir, IMG_CFG.maxImages, IMG_CFG.maxBytes || 20971520);
    } catch (_) { savedImages = []; }
  }
  const finalText = savedImages.length
    ? (result.text ? result.text + '\n\n' : '') + '[已生成图片]\n' + savedImages.map((p) => '- ' + p).join('\n')
    : (result.text || '');

  const parsed = parseResponse(finalText, tools);

  // 解析结果留痕:以后再出现"乱码",看这两行就能判断是模型编了函数名,还是解析器没认出来
  try {
    fs.appendFileSync(path.join(__dirname, 'data', 'requests.log'), JSON.stringify({
      time: new Date().toISOString(),
      phase: 'parsed',
      type: parsed.type,
      streamMode,
      calls: (parsed.tool_calls || []).map((c) => c.function.name),
      ...(parsed.bridged ? { bridged: parsed.bridged } : {}),
      textLen: (parsed.text || '').length,
    }) + '\n');
  } catch (_) {}

  if (stream) {
    const includeUsage = !!(body.stream_options && body.stream_options.include_usage);

    if (parsed.type === 'tool_calls') {
      const calls = parsed.tool_calls.map((tc, i) => ({ ...tc, index: i }));
      send({
        ...base,
        choices: [{ index: 0, delta: { role: 'assistant', tool_calls: calls }, finish_reason: null }],
      });
      send({ ...base, choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] });
    } else {
      const text = parsed.text || '';
      // 已增量推送过就不重复发送;只有没推过(或最终文本更长)时才补齐
      if (streamedAny && text.length <= streamedText.length) {
        send({ ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] });
      } else if (streamedAny && text.startsWith(streamedText)) {
        const rest = text.slice(streamedText.length);
        if (rest) send({ ...base, choices: [{ index: 0, delta: { content: rest }, finish_reason: null }] });
        send({ ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] });
      } else {
        const chunkSize = 24;
        for (let i = 0; i < text.length; i += chunkSize) {
          send({
            ...base,
            choices: [{ index: 0, delta: { role: i === 0 ? 'assistant' : undefined, content: text.slice(i, i + chunkSize) }, finish_reason: null }],
          });
        }
        send({ ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] });
      }
    }
    if (includeUsage) send({ ...base, choices: [], usage: result.usage });
    res.end('data: [DONE]\n\n');
    return;
  }

  // 非流式
  const message = parsed.type === 'tool_calls'
    ? { role: 'assistant', content: null, tool_calls: parsed.tool_calls }
    : { role: 'assistant', content: parsed.text, ...(savedImages.length ? { images: savedImages } : {}) };

  json(res, 200, {
    ...base,
    choices: [{
      index: 0,
      message,
      finish_reason: parsed.type === 'tool_calls' ? 'tool_calls' : 'stop',
    }],
    ...(savedImages.length ? { gemini_images: savedImages } : {}),
    usage: result.usage,
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);

  // 全量访问日志
  try {
    require('fs').appendFileSync(require('path').join(__dirname, 'data', 'access.log'),
      `${new Date().toISOString()} ${req.method} ${url.pathname} ua=${(req.headers['user-agent']||'').slice(0,60)}\n`);
  } catch (_) {}

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    });
    return res.end();
  }

  // 健康检查:逐条通道报告状态(含是否已登录),方便判断游客档到底是不是匿名
  if (req.method === 'GET' && url.pathname === '/health') {
    const lanes = {};
    for (const [id, eng] of Object.entries(engines)) lanes[id] = await eng.status();
    return json(res, 200, {
      status: 'ok',
      engine: lanes['gemini-web'],   // 兼容旧字段
      lanes,
      models: Object.keys(engines),
      selfsetup: selfSetup.inspect({
        cwd: __dirname,
        allowedPackages: SELF_CFG.allowedPackages,
        allowAnyPackage: SELF_CFG.allowAnyPackage,
      }),
      lastSelfSetup: selfSetupState,
    });
  }

  // 能力清单:一眼看清这个代理自己能把什么补齐
  if (req.method === 'GET' && (url.pathname === '/v1/capabilities' || url.pathname === '/capabilities')) {
    return json(res, 200, {
      object: 'capabilities',
      host: 'gemini-web',
      lanes: Object.keys(engines).map((id) => ({ id, cdp: engines[id].cdpUrl, label: engines[id].label })),
      selfsetup: selfSetup.inspect({
        cwd: __dirname,
        allowedPackages: SELF_CFG.allowedPackages,
        allowAnyPackage: SELF_CFG.allowAnyPackage,
      }),
      lastRun: selfSetupState,
    });
  }

  // 自举端点:让"自己装工具"真正可被触发,而不是只写在文档里。
  // 请求体: {"install":["playwright-core"], "startChrome":true, "ensureAll":true, "cdp":"http://127.0.0.1:9222"}
  if (req.method === 'POST' && (url.pathname === '/v1/selfsetup' || url.pathname === '/selfsetup')) {
    let body = {};
    try { body = await readBody(req); } catch (_) {}
    const out = { time: new Date().toISOString(), actions: [] };
    try {
      if (Array.isArray(body.install) && body.install.length) {
        const r = await selfSetup.installPackages(body.install, {
          cwd: __dirname,
          allowed: SELF_CFG.allowedPackages,
          allowAny: SELF_CFG.allowAnyPackage,
        });
        out.install = r;
        out.actions.push({ action: r.command || 'npm install', ok: r.ok });
        if (r.ok) out.note = '新装或升级的包,当前 Node 进程不一定能热加载,必要时重启服务。';
      }
      if (body.startChrome) {
        const target = body.cdp || engines['gemini-web'].cdpUrl;
        const r = await selfSetup.ensureChrome({
          cdp: target,
          cwd: __dirname,
          profile: body.profile || (LANE_CFG['gemini-web'] || {}).profile,
          startUrl: body.url || undefined,
        });
        out.chrome = r;
        out.actions.push({ action: `start chrome ${target}`, ok: r.ok });
      }
      if (body.ensureAll) {
        out.report = await selfSetup.ensureAll({
          cwd: __dirname,
          auto: body.auto !== false,
          allowedPackages: SELF_CFG.allowedPackages,
          allowAnyPackage: SELF_CFG.allowAnyPackage,
          lanes: Object.entries(engines).map(([id, e]) => ({ id, cdp: e.cdpUrl, profile: e.profile, label: e.label })),
        });
        selfSetupState = out.report;
      }
      out.ok = out.actions.every((a) => a.ok);
      return json(res, out.ok ? 200 : 207, out);
    } catch (e) {
      return json(res, 500, { ok: false, error: e.message, actions: out.actions });
    }
  }

  // 探测端点:WorkBuddy 会把模型 origin 当本地 host 探测(自定义 RPC 信封)
  if (url.pathname === '/api/host.describe') {
    let raw = '';
    try {
      req.on('data', (c) => { raw += c; });
      await new Promise((r) => req.on('end', r));
      require('fs').appendFileSync(
        require('path').join(__dirname, 'data', 'host-describe.log'),
        JSON.stringify({ time: new Date().toISOString(), headers: req.headers, body: raw.slice(0, 4000) }) + '\n'
      );
    } catch (_) {}

    // 按 RPC 信封格式响应
    let rpcId = '';
    let method = 'host.describe';
    try {
      const parsed = JSON.parse(raw);
      rpcId = parsed.rpcId || '';
      method = parsed.method || method;
    } catch (_) {}

    return json(res, 200, {
      type: 'client-response',
      rpcId,
      method,
      payload: {
        ok: true,
        host: {
          name: 'gemini-web',
          version: '1.0.0',
          capabilities: { chat: true, streaming: true, toolCall: true, images: false },
          models: Object.keys(engines).map((id) => ({ id, name: 'Gemini (' + (engines[id].label || id) + ')' })),
        },
      },
    });
  }

  // 其它 /api/host.* RPC 统一按信封格式兜底
  if (url.pathname.startsWith('/api/host.')) {
    let raw = '';
    try {
      req.on('data', (c) => { raw += c; });
      await new Promise((r) => req.on('end', r));
    } catch (_) {}
    let rpcId = '';
    let method = '';
    try { const p = JSON.parse(raw); rpcId = p.rpcId || ''; method = p.method || ''; } catch (_) {}
    return json(res, 200, { type: 'client-response', rpcId, method, payload: { ok: true } });
  }

  // 额度查询
  if (req.method === 'GET' && (url.pathname === '/quota' || url.pathname === '/v1/quota')) {
    return json(res, 200, quota.status());
  }

  // 额度历史
  if (req.method === 'GET' && url.pathname === '/quota/history') {
    return json(res, 200, { days: quota.history() });
  }

  // 模型列表(OpenAI 兼容)
  // 每个 model id 对应一条独立通道:gemini-web = 已登录主号,gemini-guest = 匿名游客。
  if (req.method === 'GET' && url.pathname === '/v1/models') {
    const now = Math.floor(Date.now() / 1000);
    return json(res, 200, {
      object: 'list',
      data: Object.keys(engines).map((id) => ({
        id, object: 'model', created: now, owned_by: 'google-web',
        description: engines[id].label || undefined,
      })).concat([
        { id: 'gemini-web-pro', object: 'model', created: now, owned_by: 'google-web', description: 'gemini-web 的别名(同源)' },
      ]),
    });
  }

  // Chat completions
  if (req.method === 'POST' && (url.pathname === '/v1/chat/completions' || url.pathname === '/chat/completions')) {
    try {
      const body = await readBody(req);
      return await handleChat(body, res);
    } catch (e) {
      return json(res, 400, { error: { message: e.message, type: 'invalid_request' } });
    }
  }

  // 简单的额度展示页
  if (req.method === 'GET' && url.pathname === '/') {
    const q = quota.status();
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>Gemini Web API</title>
<style>body{font-family:system-ui;max-width:640px;margin:60px auto;padding:0 20px;color:#222}
h1{font-size:22px}.card{border:1px solid #e0e0e0;border-radius:12px;padding:20px;margin:16px 0}
.bar{height:8px;background:#eee;border-radius:4px;overflow:hidden;margin:12px 0}.bar>i{display:block;height:100%;background:#4285f4}
code{background:#f5f5f5;padding:2px 6px;border-radius:4px;font-size:13px}</style></head><body>
<h1>Gemini Web API</h1><p>OpenAI 兼容代理 · 通过网页端 Gemini 驱动</p>
<div class="card"><h2 style="font-size:16px;margin-top:0">今日额度 (${q.date})</h2>
<p>已用 <b>${q.used}</b> / ${q.limit} 次 · 剩余 <b>${q.remaining}</b> 次</p>
<div class="bar"><i style="width:${q.percent_used}%"></i></div>
<p style="color:#888;font-size:12px">${q.note}</p></div>
<div class="card"><h2 style="font-size:16px;margin-top:0">接入方式</h2>
<p>将 harness 的 base_url 设为 <code>http://127.0.0.1:${PORT}/v1</code></p>
<p>api key 任意填写(如 <code>sk-gemini-web</code>)</p>
<p>模型名: <code>gemini-web</code>(已登录主号) 或 <code>gemini-guest</code>(匿名游客,不绑账号)</p></div>
<p><a href="/health">/health</a> · <a href="/quota">/quota</a> · <a href="/quota/history">历史</a></p>
</body></html>`);
  }

  json(res, 404, { error: { message: 'Not found', type: 'not_found' } });
});

server.listen(PORT, '0.0.0.0', async () => {
  console.log(`Gemini Web API 已启动: http://127.0.0.1:${PORT}`);
  console.log(`健康检查: http://127.0.0.1:${PORT}/health`);
  console.log(`额度查询: http://127.0.0.1:${PORT}/quota`);
  console.log(`通道: ${Object.keys(engines).join(', ')}`);

  // 先自举,再探活。顺序反了会同时拉起两个浏览器实例(engine.connect 自己也会补)。
  if (AUTO_START_BROWSER) {
    try {
      selfSetupState = await selfSetup.ensureAll({
        cwd: __dirname,
        auto: true,
        allowedPackages: SELF_CFG.allowedPackages,
        allowAnyPackage: SELF_CFG.allowAnyPackage,
        lanes: Object.entries(engines).map(([id, e]) => ({ id, cdp: e.cdpUrl, profile: e.profile, label: e.label })),
      });
      console.log('[selfsetup] ok=' + selfSetupState.ok + ' ' + JSON.stringify(selfSetupState.checks));
      for (const a of selfSetupState.actions || []) console.log('  [selfsetup] ' + a.action + ' -> ' + (a.ok ? 'ok' : 'fail ' + (a.detail || '')));
    } catch (e) {
      console.log('[selfsetup] 自检异常: ' + e.message);
    }
  }

  for (const [id, eng] of Object.entries(engines)) {
    eng.status().then((s) => console.log(`  [${id}] ` + JSON.stringify(s)));
  }
});
