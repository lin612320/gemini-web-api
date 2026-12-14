// GeminiEngine - 通过 CDP 接管 Chrome,向网页版 Gemini 发送提示词并取回回复
// 复用 ask_gemini.js 中已实测验证的选择器与等待策略
const { chromium } = require('playwright-core');
const path = require('path');

const DEFAULT_CDP = process.env.GEMINI_CDP || 'http://127.0.0.1:9222';
const GEMINI_URL = 'https://gemini.google.com';
const GEMINI_APP_URL = 'https://gemini.google.com/app';

const INPUT_SELECTORS = [
  'div.ql-editor[contenteditable="true"][role="textbox"]',
  'div[aria-label*="Gemini" i][contenteditable="true"]',
  'div[role="textbox"][contenteditable="true"]',
  'textarea',
];
const SEND_SELECTORS = [
  'button[aria-label*="Send" i]',
  'button[aria-label*="发送" i]',
  'button[data-testid*="send" i]',
];
const STOP_SELECTORS = [
  'button[aria-label*="Stop" i]',
  'button[aria-label*="停止" i]',
];
const RESPONSE_SELECTORS = [
  '.model-response-text',
  'message-content',
  'div.markdown',
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 回复区里会混入纯 UI 按钮文字(生图回复的 innerText 常常只有"修改")。
// 只在整段极短时才清理,避免误删正常回答里的同名行。
const UI_LABELS = /^(修改|重新生成|分享|复制|复制链接|赞|踩|朗读|导出到云端硬盘|在新窗口中打开|查看来源|查看其他草稿|显示草稿|收起|展开|更多)$/;
function cleanReplyText(text) {
  if (!text) return text;
  const compact = text.replace(/\s/g, '');
  if (compact.length > 24) return text;
  const kept = text.split('\n').map((l) => l.trim()).filter((l) => l && !UI_LABELS.test(l));
  return kept.join('\n');
}

class GeminiEngine {
  // opts.cdpUrl: 该实例接管的 Chrome 调试地址。
  // 多通道(已登录主号 / 匿名游客)靠这个参数区分,每个通道一份独立的浏览器实例,
  // 各自持有自己的串行队列 —— 互不阻塞,也不会把两个账号的上下文搅在一起。
  constructor(opts = {}) {
    this.cdpUrl = opts.cdpUrl || DEFAULT_CDP;
    this.label = opts.label || '';
    // profile:自举拉起浏览器时必须复用同一个用户数据目录。
    // 换 profile 等于换了一份没有登录态的浏览器 —— 端口是通了,但账号没登录,
    // 属于"看起来修好了其实更坏"的失败。没配置就为 null,交给 selfsetup 用默认目录。
    this.profile = opts.profile || null;
    this.startUrl = opts.startUrl || GEMINI_APP_URL;
    this.autoStartBrowser = opts.autoStartBrowser !== false;
    this.browser = null;
    this.page = null;
    // 会话 -> 是否已在对话中(用于上下文复用)
    this.sessions = new Map();
    // 串行队列,避免并发请求操作同一页面
    this.queue = Promise.resolve();
  }

  // 端口没开时自己拉一次浏览器再连。
  // 这一步存在的意义:自举能力如果不落到"连接失败"这个真实入口上,就只是一段漂亮的检查代码。
  // 注意必须复用 this.profile,否则拉起的是空白 profile,登录态全丢。
  async _recoverBrowser() {
    if (!this.autoStartBrowser) return null;
    try {
      const { ensureChrome } = require('./selfsetup');
      const r = await ensureChrome({
        cdp: this.cdpUrl,
        cwd: path.join(__dirname, '..'),
        profile: this.profile || undefined,
        label: this.label,
        startUrl: this.startUrl,
      });
      if (!r.ok) {
        this.lastRecoverError = r.error || '浏览器拉起失败';
        return null;
      }
      // 刚起来的浏览器要几百毫秒才能接受 CDP 连接
      await sleep(500);
      const b = await chromium.connectOverCDP(this.cdpUrl);
      this.lastRecoverError = null;
      return b;
    } catch (e) {
      this.lastRecoverError = e.message;
      return null;
    }
  }

  async connect() {
    if (this.page && !this.page.isClosed()) return this.page;
    try {
      this.browser = await chromium.connectOverCDP(this.cdpUrl);
    } catch (e) {
      const b = await this._recoverBrowser();
      if (!b) {
        // 原始报错是 playwright 的 ECONNREFUSED 加一串 ANSI 着色的调用日志,
        // 直接透给 harness 只会变成一坨乱码。换成一句能照着做的中文。
        const err = new Error(
          (this.label ? `【${this.label}】` : '') +
          `无法连接到 Chrome 调试端口 ${this.cdpUrl}。` +
          `自动拉起浏览器也没成功${this.lastRecoverError ? '(' + this.lastRecoverError + ')' : ''}。` +
          `请手动运行 start-all.bat,确认 Chrome 已用 --remote-debugging-port 启动并保持窗口开着。`
        );
        err.code = 'CDP_DOWN';
        throw err;
      }
      this.browser = b;
    }
    const ctx = this.browser.contexts()[0] || (await this.browser.newContext());
    let page = ctx.pages().find((p) => p.url().includes('gemini.google.com'));
    if (!page) {
      page = await ctx.newPage();
      await page.goto(GEMINI_APP_URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await sleep(3000);
    }
    this.page = page;
    return page;
  }

  async ensureFreshChat(sessionId) {
    // 关键:始终开新对话。
    // harness 是无状态调用(每次带完整历史),若复用同一对话,网页端上下文会无限增长,越用越慢直至卡死。
    const page = await this.connect();
    try {
      await page.goto(GEMINI_APP_URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
    } catch (_) {}
    // 等输入框真正可用再继续
    for (const sel of INPUT_SELECTORS) {
      try {
        await page.waitForSelector(sel, { state: 'visible', timeout: 8000 });
        break;
      } catch (_) {}
    }
    await sleep(400);
    if (!this.sessions.has(sessionId)) this.sessions.set(sessionId, { started: Date.now(), turns: 0 });
    this.sessions.get(sessionId).turns++;
    return page;
  }

  async firstVisible(page, selectors) {
    for (const sel of selectors) {
      try {
        const loc = page.locator(sel).last();
        if ((await loc.count()) && (await loc.isVisible())) return loc;
      } catch (_) {}
    }
    return null;
  }

  async getResponses(page) {
    for (const sel of RESPONSE_SELECTORS) {
      try {
        const locs = page.locator(sel);
        const n = await locs.count();
        if (n) {
          const texts = [];
          for (let i = 0; i < n; i++) {
            const t = (await locs.nth(i).innerText().catch(() => '')).trim();
            if (t) texts.push(t);
          }
          if (texts.length) return texts;
        }
      } catch (_) {}
    }
    return [];
  }

  // 查询发送按钮是否真实存在且可点击(上传处理中时按钮会变成转圈图标,此时"查不到按钮")
  async sendButtonReady(page) {
    for (const sel of SEND_SELECTORS) {
      try {
        const b = page.locator(sel).first();
        if (!(await b.count())) continue;
        const enabled = await b.evaluate((el) => !(el.disabled || el.getAttribute('aria-disabled') === 'true'));
        return !!enabled;
      } catch (_) {}
    }
    return false;
  }

  // 是否已登录 Google 账号(未登录时匿名可用纯文本,但不能上传附件)
  async isLoggedIn(page) {
    try {
      return await page.evaluate(() => {
        const texts = Array.from(document.querySelectorAll('a,button'))
          .map((e) => (e.textContent || '').trim());
        // 出现"登录"入口说明未登录
        if (texts.some((t) => t === '登录' || /^sign in$/i.test(t))) return false;
        return true;
      });
    } catch (_) { return false; }
  }

  // 附件是否处理完毕
  // 注意:不能用"页面无进度条"判断 —— Gemini 页面上常驻无关的 mat-progress-spinner
  // (模式选择器等动画),会导致条件永远不成立而白等 30 秒。
  // 可靠信号:附件 chip 已出现("移除附件"按钮) 且 发送按钮存在且可点击。
  async attachmentReady(page) {
    try {
      return await page.evaluate(() => {
        const hasChip = Array.from(document.querySelectorAll('button'))
          .some((b) => /移除附件|移除文件|remove file|remove attachment/i.test(b.getAttribute('aria-label') || ''));
        if (!hasChip) return false;
        const send = document.querySelector('button[aria-label*="发送" i], button[aria-label*="Send" i]');
        if (!send) return false;
        const disabled = send.disabled || send.getAttribute('aria-disabled') === 'true';
        const visible = send.getBoundingClientRect().width > 0;
        return !disabled && visible;
      });
    } catch (_) { return false; }
  }

  // 上传本地图片到 Gemini 的隐藏文件输入框
  async uploadImages(page, files) {
    if (!files || !files.length) return 0;

    if (!(await this.isLoggedIn(page))) {
      const err = new Error('图片上传需要先在调试版 Chrome 中登录 Google 账号(匿名状态只能纯文本对话)');
      err.code = 'NEED_LOGIN';
      throw err;
    }

    const sel = 'input[type="file"][accept*="image"]';
    let target = null;
    for (let i = 0; i < 12; i++) {
      const loc = page.locator(sel).first();
      if (await loc.count()) { target = loc; break; }
      await sleep(250);
    }
    if (!target) {
      const any = page.locator('input[type="file"]').first();
      if (!(await any.count())) throw new Error('页面上找不到图片上传输入框');
      target = any;
    }
    await target.setInputFiles(files);

    // 关键:附件处理期间输入框是锁死的,回车和点击都无效,必须等它处理完
    for (let i = 0; i < 60; i++) {
      await sleep(500);
      if (await this.attachmentReady(page)) return files.length;
    }
    const err = new Error('图片上传后一直未处理完成(附件卡在处理中)');
    err.code = 'UPLOAD_STUCK';
    throw err;
  }

  // 回复区媒体状态:count=产物元素数, pending=是否还有图片没加载完
  async mediaState(page) {
    try {
      return await page.evaluate(() => {
        const roots = Array.from(document.querySelectorAll('model-response'));
        const imgs = [];
        const canvases = [];
        for (const r of roots) {
          r.querySelectorAll('img[src^="blob:"]').forEach((el) => imgs.push(el));
          r.querySelectorAll('canvas').forEach((c) => canvases.push(c));
        }
        const pending = imgs.some((el) => !el.complete || el.naturalWidth < 80);
        return { count: imgs.length + canvases.length, pending };
      });
    } catch (_) { return { count: 0, pending: false }; }
  }

  // 找出回复里生成的图片
  async captureImages(page) {
    try {
      const { findGeneratedImageUrls } = require('./images');
      return await findGeneratedImageUrls(page);
    } catch (_) { return []; }
  }

  // 核心:发送提示词,返回 { text, usage }
  // onDelta: 可选,收到网页端新增文本时回调(用于流式转发)
  // imagePaths: 可选,本地图片路径数组,发送前先上传
  async ask(prompt, sessionId = 'default', timeoutMs = 180000, onDelta = null, imagePaths = null) {
    // 串行执行
    const task = this.queue.then(() => this._ask(prompt, sessionId, timeoutMs, onDelta, imagePaths));
    this.queue = task.catch(() => {});
    return task;
  }

  // 关闭可能拦截点击的弹窗/遮罩(登录提示、升级弹窗等)
  async dismissOverlays(page) {
    try {
      await page.evaluate(() => {
        // 点击遮罩层本身通常会关闭弹窗
        const backdrops = document.querySelectorAll('.cdk-overlay-backdrop');
        backdrops.forEach((b) => b.click());
        // 按 Escape 关闭对话框
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
      await sleep(300);
    } catch (_) {}
  }

  async _ask(prompt, sessionId, timeoutMs, onDelta = null, imagePaths = null) {
    const tStart = Date.now();
    const page = await this.ensureFreshChat(sessionId);
    const tReady = Date.now() - tStart;
    await this.dismissOverlays(page);

    // 先传图再写提示词(与人工操作顺序一致)
    let uploaded = 0;
    if (imagePaths && imagePaths.length) {
      uploaded = await this.uploadImages(page, imagePaths);
    }
    const before = (await this.getResponses(page)).length;
    const tUploaded = Date.now();

    const input = await this.firstVisible(page, INPUT_SELECTORS);
    const tFound = Date.now();
    if (!input) throw new Error('找不到 Gemini 输入框,页面结构可能已改版');

    // 直接用 JS 聚焦。Playwright 的 click() 会等元素"稳定"(连续两帧不动),
    // 在 Gemini 这种带过渡动画的页面上实测要 2.2 秒,而这里只需要焦点
    let focused = false;
    try {
      await input.evaluate((el) => el.focus());
      focused = true;
    } catch (_) { focused = false; }
    if (!focused) await input.click({ timeout: 10000 }).catch(() => {});
    await sleep(150);
    const tClicked = Date.now();
    // 写入提示词:三级策略,前面快、后面稳
    const promptLen = prompt.length;

    // 校验:文本真的进去了,且发送按钮可用(否则说明编辑器没认这次写入)
    const verifyFilled = async () => {
      try {
        const got = await input.evaluate((el) => (el.innerText || el.textContent || '').length);
        if (got < promptLen * 0.9) return false;
      } catch (_) { return false; }
      for (const sel of SEND_SELECTORS) {
        try {
          const b = page.locator(sel).first();
          if (!(await b.count())) continue;
          const disabled = await b.evaluate((el) => el.disabled || el.getAttribute('aria-disabled') === 'true');
          return !disabled;
        } catch (_) {}
      }
      return true; // 找不到发送按钮时交给 Enter 兜底
    };

    let filled = false;
    let fillPath = 'none';
    // 快速路径:直接写 DOM 再派发 input/change 事件(借鉴 gemini-web-mcp)
    // 实测最快,但 Quill/Angular 不一定认,所以必须校验,不通过就往下回退
    if (promptLen > 200) {
      try {
        await input.evaluate((el, text) => {
          el.focus();
          el.textContent = text;
          el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        }, prompt);
        await sleep(250);
        filled = await verifyFilled();
        if (filled) fillPath = 'fast';
      } catch (_) { filled = false; }
    }
    // 次选:insertText(单次 CDP 调用,比 fill 快很多)
    if (!filled) {
      try {
        await page.keyboard.insertText(prompt);
        await sleep(200);
        filled = await verifyFilled();
        if (filled) fillPath = 'insertText';
      } catch (_) { filled = false; }
    }
    // 兜底:fill / 逐字输入
    if (!filled) {
      await input.fill(prompt).catch(async () => { await input.type(prompt, { delay: 2 }); });
      fillPath = 'fill';
    }
    await sleep(300);
    const tFilled = Date.now();

    const tSendFound = Date.now();
    const hasStarted = async () => {
      for (const sel of STOP_SELECTORS) {
        try {
          const b = page.locator(sel);
          if ((await b.count()) && (await b.first().isVisible().catch(() => false))) return true;
        } catch (_) {}
      }
      return (await this.getResponses(page)).length > before;
    };

    // 发送:最多试 3 轮(附件刚处理完时按钮可能刚恢复,第一次点击偶发不生效)
    let started = false;
    for (let attempt = 0; attempt < 3 && !started; attempt++) {
      const sendBtn = await this.firstVisible(page, SEND_SELECTORS);
      if (sendBtn) {
        try { await sendBtn.evaluate((el) => el.click()); }
        catch (_) { await sendBtn.click().catch(() => {}); }
      }
      await sleep(800);
      started = await hasStarted();
      if (!started) {
        await page.keyboard.press('Enter').catch(() => {});
        await sleep(800);
        started = await hasStarted();
      }
    }

    const tSent = Date.now();
    this.lastTiming = {
      pageReadyMs: tReady,
      inputFindMs: tFound - tUploaded,
      uploadMs: tUploaded - tStart - tReady,
      clickMs: tClicked - tFound,
      fillMs: tFilled - tClicked,
      fillPath,
      sendBtnFindMs: tSendFound - tFilled,
      sendClickMs: tSent - tSendFound,
      genMs: 0,
      totalMs: 0,
    };

    let lastText = '';
    let stable = 0;
    // 增量推送:网页端是逐字生成的,把新增文本实时转给上游,
    // 避免 harness 端"空白等待几十秒后突然出现整段回答"
    let lastEmitted = '';
    let jsonMode = false;
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await sleep(700);
      const replies = await this.getResponses(page);
      if (replies.length <= before) continue;
      const cur = replies[replies.length - 1];

      if (onDelta && !jsonMode) {
        const head = cur.trimStart();
        // 工具调用必须是 JSON,一旦开头像 JSON 就转为缓冲模式,避免把半截 JSON 推给客户端
        if (head.startsWith('{') || head.startsWith('```')) {
          jsonMode = true;
        } else if (cur.length > lastEmitted.length && cur.startsWith(lastEmitted)) {
          try { onDelta(cur.slice(lastEmitted.length)); } catch (_) {}
          lastEmitted = cur;
        }
      }

      let stopping = false;
      for (const sel of STOP_SELECTORS) {
        const b = page.locator(sel);
        if ((await b.count()) && (await b.first().isVisible().catch(() => false))) {
          stopping = true;
          break;
        }
      }
      if (cur === lastText && !stopping) stable++;
      else { stable = 0; lastText = cur; }
      if (stable >= 3) {
        // 生图场景:文字早就稳定了,但图片还在加载。此时必须继续等,
        // 否则会抓到空图/0 尺寸的 img,导致产物丢失。
        const media = await this.mediaState(page);
        if (media.count === 0 || !media.pending) break;
        stable = 2;
      }
    }

    // 收尾:若回复区有 blob 图但尚未解码完,等它加载(最多 15 秒)
    {
      const tWait = Date.now();
      while (Date.now() - tWait < 15000) {
        const media = await this.mediaState(page);
        if (media.count === 0 || !media.pending) break;
        await sleep(400);
      }
    }

    const replies = await this.getResponses(page);
    let text = replies.length > before ? replies[replies.length - 1] : '';
    text = cleanReplyText(text);
    // 生图场景下回复可能只有图片没有文字,这种情况不算超时
    let imageUrls = [];
    if (!text) {
      imageUrls = await this.captureImages(page);
      if (!imageUrls.length) {
        const err = new Error('Gemini 网页端未在 ' + Math.round(timeoutMs / 1000) + ' 秒内返回内容(超时)');
        err.code = 'TIMEOUT';
        throw err;
      }
    } else {
      imageUrls = await this.captureImages(page);
    }

    // 识别网页端的限流/故障提示,给出可读错误(仅在回复很短时判断,避免误伤正常回答)
    if (text.length < 260) {
      const low = text.toLowerCase();
      if (/达到.{0,6}上限|已达.{0,6}限制|请求过于频繁|too many requests|try again later|出了点问题|something went wrong|暂时无法/.test(low)) {
        throw new Error('Gemini 网页端提示限制: ' + text.slice(0, 140).replace(/\s+/g, ' '));
      }
    }

    // 粗略 token 估算:中文约 1.5 字符/token,英文约 4 字符/token
    const promptTokens = Math.ceil(prompt.length / 2);
    const completionTokens = Math.ceil(text.length / 2);
    this.lastTiming.genMs = Date.now() - tSent;
    this.lastTiming.totalMs = Date.now() - tStart;
    this.lastTiming.imagesIn = uploaded;
    this.lastTiming.imagesOut = imageUrls.length;
    return {
      text,
      imageUrls,
      timing: { ...this.lastTiming },
      usage: {
        prompt_tokens: promptTokens,
        completion_tokens: completionTokens,
        total_tokens: promptTokens + completionTokens,
      },
    };
  }

  async resetSession(sessionId) {
    this.sessions.delete(sessionId);
  }

  async status() {
    try {
      const page = await this.connect();
      return {
        connected: true,
        url: page.url(),
        sessions: this.sessions.size,
        cdp: this.cdpUrl,
        label: this.label || undefined,
        loggedIn: await this.isLoggedIn(page),
      };
    } catch (e) {
      return { connected: false, error: e.message, cdp: this.cdpUrl, label: this.label || undefined };
    }
  }
}

module.exports = { GeminiEngine };
