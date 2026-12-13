// 看门狗:定时检查 Chrome 调试端口与 API 服务,任一不可用就自动拉起
// 用法:
//   node watchdog.js          常驻守护(每 45 秒巡检)
//   node watchdog.js --once   只巡检一次(适合手动/外部调度)
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const path = require('path');

const DIR = __dirname;
const DATA = path.join(DIR, 'data');
const LOG = path.join(DIR, 'data', 'watchdog.log');
const CHROME = 'C:\\Users\\86180\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe';
const PROFILE = 'C:\\gemini-chrome-profile';
const GUEST_PROFILE = 'C:\\gemini-guest-profile';
const NODE = process.execPath;
const API_PORT = 8317;
const CDP_PORT = 9222;
const GUEST_CDP_PORT = 9223;
const INTERVAL = 45000;
// 游客通道默认不自动拉起 —— 有些时候你就是想把它关掉。
// 一旦它曾经被手动启动过一次(看到端口在线),这里落个标记,之后掉了才由看门狗接管续命。
const GUEST_MARK = path.join(DATA, '.guest-supervised');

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
      res.on('end', () => resolve({ ok: true, body: d }));
    });
    req.on('timeout', () => { req.destroy(); resolve({ ok: false }); });
    req.on('error', () => resolve({ ok: false }));
  });
}

async function ensureChrome(port = CDP_PORT, profile = PROFILE, label = 'Chrome') {
  if ((await probe(port, '/json/version')).ok) return true;
  log(`${label} 调试端口 ${port} 未响应 -> 启动`);
  try {
    const child = spawn(CHROME, [
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--no-default-browser-check',
      'https://gemini.google.com/app',
    ], { detached: true, stdio: 'ignore' });
    child.unref();
  } catch (e) {
    log(`启动 ${label} 失败: ` + e.message);
    return false;
  }
  for (let i = 0; i < 25; i++) {
    await sleep(1000);
    if ((await probe(port, '/json/version')).ok) { log(`${label} 已就绪`); return true; }
  }
  log(`${label} 启动后仍无响应`);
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
  log('API 启动后仍无响应，请查看 data/server.out.log');
  apiStarting = false;
  return false;
}

async function tick() {
  const chromeOk = await ensureChrome();
  const guestOk = await ensureGuestChrome();
  const apiOk = await ensureApi();
  if (!chromeOk || !apiOk) log(`巡检结果: Chrome=${chromeOk} 游客=${guestOk} API=${apiOk}`);
  return chromeOk && guestOk && apiOk;
}

(async () => {
  if (process.argv.includes('--once')) {
    const ok = await tick();
    process.exit(ok ? 0 : 1);
  }
  log('看门狗启动，巡检间隔 ' + INTERVAL / 1000 + ' 秒');
  await tick();
  setInterval(tick, INTERVAL);
})();
