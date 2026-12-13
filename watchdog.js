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
const NODE = process.execPath;
const API_PORT = 8317;
const CDP_PORT = 9222;
const INTERVAL = 45000;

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

async function ensureChrome() {
  if ((await probe(CDP_PORT, '/json/version')).ok) return true;
  log('Chrome 调试端口未响应 -> 启动 Chrome');
  try {
    const child = spawn(CHROME, [
      `--remote-debugging-port=${CDP_PORT}`,
      `--user-data-dir=${PROFILE}`,
      '--no-first-run',
      '--no-default-browser-check',
      'https://gemini.google.com/app',
    ], { detached: true, stdio: 'ignore' });
    child.unref();
  } catch (e) {
    log('启动 Chrome 失败: ' + e.message);
    return false;
  }
  for (let i = 0; i < 25; i++) {
    await sleep(1000);
    if ((await probe(CDP_PORT, '/json/version')).ok) { log('Chrome 已就绪'); return true; }
  }
  log('Chrome 启动后仍无响应');
  return false;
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
  const apiOk = await ensureApi();
  if (!chromeOk || !apiOk) log(`巡检结果: Chrome=${chromeOk} API=${apiOk}`);
  return chromeOk && apiOk;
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
