// selfsetup - 自举层:让服务自己把跑起来需要的东西补齐
//
// 这个项目依赖三样外部条件:Node、playwright-core、一个开着调试端口的 Chrome。
// 任何一样缺失,engine 都只会抛一句"连不上",对使用者毫无信息量。
// 这里把这些检查集中起来,并且允许自动修复:
//   - 缺 npm 包 -> 自己 npm install(受白名单约束)
//   - 缺 Chrome / 端口没开 -> 自己拉起浏览器
//   - 端口在线但没登录 -> 报告出来,由人去点登录(账号密码不可能自动化)
//
// 安全边界:安装只接受白名单里的包名。这个接口会被模型通过 prompt 间接驱动,
// 如果放任"任意包名",等于给了一段远程代码执行。要放宽就在 config.json 的
// selfsetup.allowedPackages 里显式加名字。

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');

const DEFAULT_ALLOWED = ['playwright-core', 'playwright'];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function probeHttp(url, timeout = 3000) {
  return new Promise((resolve) => {
    let req;
    try {
      const mod = url.startsWith('https:') ? https : http;
      req = mod.get(url, { timeout }, (res) => {
        let d = '';
        res.on('data', (c) => { d += c; });
        res.on('end', () => resolve({ ok: res.statusCode >= 200 && res.statusCode < 500, status: res.statusCode, body: d }));
      });
      req.on('timeout', () => { req.destroy(); resolve({ ok: false, status: 0, body: '', error: 'timeout' }); });
      req.on('error', (e) => resolve({ ok: false, status: 0, body: '', error: e.code || e.message }));
    } catch (e) {
      if (req) try { req.destroy(); } catch (_) {}
      resolve({ ok: false, status: 0, body: '', error: e.message });
    }
  });
}

// Chrome 可执行文件:先看环境变量,再按平台列常见安装路径,最后查 PATH。
// 用户装了 Edge 也能顶(ChatGPT/Gemini 网页在 Edge 里一样跑,CDP 协议通用)。
function chromeCandidates() {
  const list = [];
  if (process.env.CHROME_PATH) list.push(process.env.CHROME_PATH);
  const pf = process.env.ProgramFiles || 'C:\\Program Files';
  const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const local = process.env.LOCALAPPDATA || '';
  list.push(
    path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/snap/bin/chromium',
  );
  return list.filter(Boolean);
}

function findChrome() {
  for (const p of chromeCandidates()) {
    try { if (p && fs.existsSync(p)) return p; } catch (_) {}
  }
  // PATH 里找
  const names = process.platform === 'win32'
    ? ['chrome.exe', 'msedge.exe']
    : ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'];
  const dirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const d of dirs) {
    for (const n of names) {
      const p = path.join(d, n);
      try { if (fs.existsSync(p)) return p; } catch (_) {}
    }
  }
  return null;
}

function hasPackage(cwd, name) {
  try {
    require.resolve(name, { paths: [cwd] });
    return true;
  } catch (_) { return false; }
}

function run(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(cmd, args, {
        cwd: opts.cwd,
        shell: process.platform === 'win32',
        windowsHide: true,
        env: process.env,
      });
    } catch (e) {
      return resolve({ ok: false, code: -1, stdout: '', stderr: e.message });
    }
    let out = '';
    let err = '';
    const cap = (s) => (s.length > 8000 ? s.slice(-8000) : s);
    child.stdout.on('data', (c) => { out = cap(out + c); });
    child.stderr.on('data', (c) => { err = cap(err + c); });
    child.on('error', (e) => resolve({ ok: false, code: -1, stdout: out, stderr: e.message, error: e.message }));
    child.on('close', (code) => resolve({ ok: code === 0, code, stdout: out.trim(), stderr: err.trim() }));
    if (opts.timeoutMs) {
      setTimeout(() => { try { child.kill(); } catch (_) {} }, opts.timeoutMs);
    }
  });
}

// 安装 npm 包:只放行白名单。
// 包名做严格校验(允许 @scope/name@version 这种),防止通过 "a && curl ..." 注入命令。
const PKG_RE = /^(@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*(@[\w.^~<>=|*-]+)?$/i;

async function installPackages(names, opts = {}) {
  const cwd = opts.cwd || __dirname;
  const allowed = opts.allowed || DEFAULT_ALLOWED;
  const allowAny = !!opts.allowAny;
  const want = (Array.isArray(names) ? names : [names]).filter(Boolean).map((s) => String(s).trim());

  const rejected = [];
  const accepted = [];
  for (const n of want) {
    if (!PKG_RE.test(n)) { rejected.push({ name: n, reason: '包名不合法' }); continue; }
    const bare = n.replace(/@[\w.^~<>=|*-]+$/, '');
    if (!allowAny && !allowed.includes(bare)) {
      rejected.push({ name: n, reason: '不在白名单内(可在 config.json 的 selfsetup.allowedPackages 添加)' });
      continue;
    }
    accepted.push(n);
  }

  if (!accepted.length) {
    return { ok: false, installed: [], rejected, stdout: '', stderr: '没有可安装的包' };
  }

  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const r = await run(npm, ['install', '--no-audit', '--no-fund', '--save', ...accepted], {
    cwd, timeoutMs: opts.timeoutMs || 180000,
  });
  return {
    ok: r.ok,
    installed: r.ok ? accepted : [],
    rejected,
    command: `npm install ${accepted.join(' ')}`,
    code: r.code,
    error: r.error,
    stdout: r.stdout,
    stderr: r.stderr,
  };
}

// 启动一个带调试端口的 Chrome,并等端口就绪
async function ensureChrome(opts = {}) {
  const cdp = (opts.cdp || 'http://127.0.0.1:9222').replace(/\/+$/, '');
  const port = opts.port || Number((cdp.match(/:(\d+)/) || [])[1]) || 9222;
  const profile = opts.profile || path.join(opts.cwd || __dirname, 'data', `chrome-profile-${port}`);
  const startUrl = opts.startUrl || 'https://gemini.google.com/app';
  const label = opts.label || `Chrome(${port})`;

  const before = await probeHttp(cdp + '/json/version', 2000);
  if (before.ok) {
    let browser = '';
    try { browser = JSON.parse(before.body).Browser || ''; } catch (_) {}
    return { ok: true, already: true, cdp, port, browser };
  }

  const bin = opts.bin || findChrome();
  if (!bin) {
    return {
      ok: false, cdp, port,
      error: '系统里找不到 Chrome/Edge。请安装 Chrome,或用 CHROME_PATH 指定浏览器路径;'
        + '也可以在项目目录执行 npx playwright-core install chromium 下载一份专用浏览器。',
    };
  }

  try { fs.mkdirSync(profile, { recursive: true }); } catch (_) {}
  const args = [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-features=ChromeWhatsNewUI',
    startUrl,
  ];
  try {
    const child = spawn(bin, args, { detached: true, stdio: 'ignore', windowsHide: false });
    child.unref();
  } catch (e) {
    return { ok: false, cdp, port, error: '启动浏览器失败: ' + e.message, bin };
  }

  // 等端口就绪:Chrome 冷启动 3~8 秒,留足 25 秒
  for (let i = 0; i < 50; i++) {
    await sleep(500);
    const r = await probeHttp(cdp + '/json/version', 1500);
    if (r.ok) {
      let browser = '';
      try { browser = JSON.parse(r.body).Browser || ''; } catch (_) {}
      return { ok: true, started: true, cdp, port, bin, browser, profile, waitedMs: (i + 1) * 500 };
    }
  }
  return { ok: false, cdp, port, bin, error: `浏览器已拉起,但 ${cdp} 在 25 秒内未就绪(可能被安全软件拦了调试端口)`, profile };
}

// 默认要守护的通道。跟 server.js 的 lanes 对应,但这里不 import,避免循环依赖。
function defaultLanes(cwd) {
  return [
    { id: 'gemini-web', cdp: process.env.GEMINI_CDP || 'http://127.0.0.1:9222', profile: path.join(cwd, 'data', 'chrome-profile-9222'), label: '已登录主通道' },
    { id: 'gemini-guest', cdp: process.env.GEMINI_GUEST_CDP || 'http://127.0.0.1:9223', profile: path.join(cwd, 'data', 'chrome-profile-9223'), label: '匿名游客通道', optional: true },
  ];
}

// 全量自检 + 自动修复
async function ensureAll(opts = {}) {
  const cwd = opts.cwd || __dirname;
  const auto = opts.auto !== false;
  const log = opts.log || (() => {});
  const lanes = opts.lanes || defaultLanes(cwd);
  const report = {
    time: new Date().toISOString(),
    platform: process.platform,
    arch: process.arch,
    node: process.version,
    cwd,
    auto,
    checks: {},
    actions: [],
    ok: true,
  };

  // 1) playwright-core
  let pw = hasPackage(cwd, 'playwright-core');
  report.checks.playwrightCore = pw;
  if (!pw && auto) {
    log('[selfsetup] 缺 playwright-core,开始安装…');
    const r = await installPackages(['playwright-core'], { cwd, allowed: opts.allowedPackages, allowAny: opts.allowAnyPackage });
    report.actions.push({ action: 'npm install playwright-core', ok: r.ok, detail: r.ok ? '' : (r.stderr || '').slice(0, 300) });
    pw = hasPackage(cwd, 'playwright-core');
    report.checks.playwrightCore = pw;
    log(`[selfsetup] playwright-core ${pw ? '已就绪' : '安装失败'}`);
  }
  if (!pw) report.ok = false;

  // 2) 浏览器
  const bin = findChrome();
  report.checks.chrome = bin || null;
  if (!bin) {
    report.ok = false;
    log('[selfsetup] 未找到 Chrome/Edge');
  }

  // 3) 各通道 CDP
  report.checks.lanes = {};
  for (const lane of lanes) {
    const cdp = lane.cdp || 'http://127.0.0.1:9222';
    const probe = await probeHttp(cdp + '/json/version', 2000);
    let item = { cdp, ok: probe.ok };
    if (probe.ok) {
      try { item.browser = JSON.parse(probe.body).Browser; } catch (_) {}
    } else if (auto && bin) {
      log(`[selfsetup] ${lane.id} 端口未就绪,拉起浏览器 ${cdp}`);
      const r = await ensureChrome({ cdp, cwd, profile: lane.profile, label: lane.label, startUrl: opts.startUrl });
      item = { ...item, ok: r.ok, started: !!r.started, error: r.error };
      report.actions.push({ action: `start chrome ${cdp}`, ok: r.ok, detail: r.error || '' });
    } else {
      item.error = probe.error || '端口未就绪';
      if (!lane.optional) report.ok = false;
    }
    report.checks.lanes[lane.id] = item;
  }

  // 4) 提示:账号登录只能人工
  report.hint = 'CDP 端口通了不代表已登录。首次使用请在弹出的浏览器窗口里登录一次,登录态会留在 data/chrome-profile-* 里。';
  return report;
}

// 轻量状态:只读,不装东西不起浏览器。/health 用这个,避免每次健康检查都去拉 Chrome。
function inspect(opts = {}) {
  const cwd = opts.cwd || __dirname;
  const lanes = opts.lanes || defaultLanes(cwd);
  const bin = findChrome();
  return {
    platform: process.platform,
    node: process.version,
    playwrightCore: hasPackage(cwd, 'playwright-core'),
    chrome: bin || null,
    lanes: lanes.map((l) => ({ id: l.id, cdp: l.cdp })),
    allowedPackages: opts.allowedPackages || DEFAULT_ALLOWED,
    allowAnyPackage: !!opts.allowAnyPackage,
  };
}

if (require.main === module) {
  const auto = !process.argv.includes('--check-only');
  const cwd = path.join(__dirname, '..');
  ensureAll({ cwd, auto })
    .then((r) => {
      console.log(JSON.stringify(r, null, 2));
      process.exit(r.ok ? 0 : 1);
    })
    .catch((e) => {
      console.error('自检失败: ' + e.message);
      process.exit(1);
    });
}

module.exports = {
  DEFAULT_ALLOWED,
  probeHttp,
  findChrome,
  hasPackage,
  run,
  installPackages,
  ensureChrome,
  ensureAll,
  inspect,
  defaultLanes,
};
