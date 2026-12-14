// 看门狗:定时检查 Chrome 调试端口与 API 服务,任一不可用就自动拉起
// 用法:
//   node watchdog.js            常驻守护(每 45 秒巡检)
//   node watchdog.js --once     只巡检一次(适合手动/外部调度)
//   node watchdog.js --restart  重启 API 服务(改完代码后让新代码生效)
const { spawn, execSync } = require('child_process');
const http = require('http');
const fs = require('fs');
const path = require('path');
const selfSetup = require('./lib/selfsetup');

const DIR = __dirname;
const DATA = path.join(DIR, 'data');
const LOG = path.join(DIR, 'data', 'watchdog.log');
const NODE = process.execPath;
const API_PORT = Number(process.env.PORT || 8317);
const INTERVAL = 45000;
// 游客通道默认不自动拉起 —— 有些时候你就是想把它关掉。
// 一旦它曾经被手动启动过一次(看到端口在线),这里落个标记,之后掉了才由看门狗接管续命。
const GUEST_MARK = path.join(DATA, '.guest-supervised');

// 浏览器路径与 profile 不再硬编码:换台机器、换个浏览器(Egde/Chromium)就废。
// 统一从 config.json + selfsetup.findChrome() 取。
let CFG = {};
try { CFG = JSON.parse(fs.readFileSync(path.join(DIR, 'config.json'), 'utf8')); } catch (_) {}
const LANES = CFG.lanes || {};
const CDP_URL = (LANES['gemini-web'] || {}).cdp || process.env.GEMINI_CDP || 'http://127.0.0.1:9222';
const GUEST_CDP_URL = (LANES['gemini-guest'] || {}).cdp || process.env.GEMINI_GUEST_CDP || 'http://127.0.0.1:9223';
const PROFILE = (LANES['gemini-web'] || {}).profile || path.join(DATA, 'chrome-profile-9222');
const GUEST_PROFILE = (LANES['gemini-guest'] || {}).profile || path.join(DATA, 'chrome-profile-9223');

const portOf = (cdp) => Number((String(cdp).match(/:(\d+)/) || [])[1]) || 9222;
const CDP_PORT = portOf(CDP_URL);
const GUEST_CDP_PORT = portOf(GUEST_CDP_URL);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}`;
  console.log(line);
  try {
    fs.mkdirSync(DATA, { recursive: true });
    fs.appendFileSync(LOG, line + '\n');
  } catch (_) {}
}

function probe(port, urlPath, timeout = 3000) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: urlPath, timeout }, (res) => {
      let d = '';
      res.on('data', (c) => { d += c; });
      res.on('end', () => resolve({ ok: true, body: d, status: res.statusCode }));
    });
    req.on('timeout', () => { req.destroy(); resolve({ ok: false }); });
    req.on('error', () => resolve({ ok: false }));
  });
}

async function ensureChrome(port = CDP_PORT, profile = PROFILE, label = 'Chrome') {
  if ((await probe(port, '/json/version')).ok) return true;
  log(`${label} 调试端口 ${port} 未响应 -> 交给 selfsetup 拉起`);
  const r = await selfSetup.ensureChrome({
    cdp: `http://127.0.0.1:${port}`,
    port,
    profile,
    label,
    startUrl: 'https://gemini.google.com/app',
  });
  if (r.ok) { log(`${label} 已就绪`); return true; }
  log(`${label} 仍不可用: ${r.error || '未知原因'}`);
  return false;
}

// 游客通道:没见过它上线就完全不碰;见过一次才接管续命
async function ensureGuestChrome() {
  const alive = (await probe(GUEST_CDP_PORT, '/json/version')).ok;
  if (alive) {
    if (!fs.existsSync(GUEST_MARK)) {
      try { fs.writeFileSync(GUEST_MARK, String(Date.now())); } catch (_) {}
      log('检测到游客通道在线 -> 从此纳入看门狗监护');
    }
    return true;
  }
  if (!fs.existsSync(GUEST_MARK)) return true; // 未启用,不算失败
  return ensureChrome(GUEST_CDP_PORT, GUEST_PROFILE, '游客 Chrome');
}

// 按端口找监听进程(exe 自己起的 node)。Windows 用 netstat,POSIX 用 lsof。
function pidOnPort(port) {
  try {
    if (process.platform === 'win32') {
      const out = execSync(`netstat -ano | findstr :${port}`, { encoding: 'utf8', timeout: 5000 });
      for (const line of out.split(/\r?\n/)) {
        if (!/LISTENING/i.test(line)) continue;
        const pid = Number(line.trim().split(/\s+/).pop());
        if (pid) return pid;
      }
    } else {
      const out = execSync(`lsof -ti tcp:${port} -sTCP:LISTEN`, { encoding: 'utf8', timeout: 5000 });
      const pid = Number(out.trim().split(/\s+/)[0]);
      if (pid) return pid;
    }
  } catch (_) {}
  return null;
}

let apiStarting = false;

async function ensureApi() {
  if ((await probe(API_PORT, '/health')).ok) return true;
  if (apiStarting) return false;
  apiStarting = true;
  log('API 服务未响应 -> 启动 server.js');
  try {
    const out = fs.openSync(path.join(DATA, 'server.out.log'), 'a');
    const child = spawn(NODE, ['server.js'], {
      cwd: DIR,
      detached: true,
      stdio: ['ignore', out, out],
    });
    child.unref();
  } catch (e) {
    log('启动 API 失败: ' + e.message);
    apiStarting = false;
    return false;
  }
  for (let i = 0; i < 20; i++) {
    await sleep(1000);
    if ((await probe(API_PORT, '/health')).ok) { log('API 已就绪'); apiStarting = false; return true; }
  }
  log('API 启动后仍无响应,请查看 data/server.out.log');
  apiStarting = false;
  return false;
}

// 重启:先停旧的,再启新的。
// 存在的意义是"改完代码怎么生效"——不重启,node 永远跑着内存里的旧模块。
async function restartApi() {
  const pid = pidOnPort(API_PORT);
  if (pid && pid !== process.pid) {
    log(`结束旧 API 进程 PID=${pid}`);
    try { process.kill(pid); } catch (_) {}
    for (let i = 0; i < 30; i++) {
      await sleep(300);
      if (!(await probe(API_PORT, '/health', 1000)).ok) break;
    }
  } else {
    log('没有找到监听中的 API 进程,直接启动');
  }
  return ensureApi();
}

// ---- 兄弟复活:顺带监护 chatgpt-web(8318) ----
// 本看门狗由启动目录 VBS 拉起,不在 WorkBuddy 进程树内,
// 由它派生的子进程同样免疫 WorkBuddy 重启。chatgpt 看门狗挂了就代为拉起。
const SIBLING_VBS = 'C:\\Users\\86180\\WorkBuddy\\2026-12-13-20-29-51\\chatgpt-web\\watchdog-hidden.vbs';
let lastSiblingRevive = 0;
async function ensureSibling() {
  try {
    const r = await fetch('http://127.0.0.1:8318/health', { signal: AbortSignal.timeout(4000) });
    if (r.ok) return true;
  } catch (_) {}
  if (Date.now() - lastSiblingRevive < 60000) return false; // 冷却 60s,避免狂拉
  lastSiblingRevive = Date.now();
  try {
    const { spawn } = require('child_process');
    const p = spawn('wscript.exe', [SIBLING_VBS], { detached: true, stdio: 'ignore' });
    p.unref();
    log('chatgpt-web API(8318)无响应 -> 已代为拉起其看门狗');
  } catch (e) {
    log('代拉 chatgpt 看门狗失败: ' + e.message);
  }
  return false;
}

async function tick() {
  const chromeOk = await ensureChrome();
  const guestOk = await ensureGuestChrome();
  const apiOk = await ensureApi();
  await ensureSibling();
  if (!chromeOk || !apiOk) log(`巡检结果: Chrome=${chromeOk} 游客=${guestOk} API=${apiOk}`);
  return chromeOk && guestOk && apiOk;
}

(async () => {
  if (process.argv.includes('--restart')) {
    const ok = await restartApi();
    process.exit(ok ? 0 : 1);
  }
  if (process.argv.includes('--once')) {
    const ok = await tick();
    process.exit(ok ? 0 : 1);
  }
  log('看门狗启动,巡检间隔 ' + INTERVAL / 1000 + ' 秒');
  await tick();
  setInterval(tick, INTERVAL);
})();
