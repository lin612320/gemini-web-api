# Gemini Web API

把**网页版 Gemini** 包装成 OpenAI 兼容的本地 API,让任何支持自定义 endpoint 的 harness / agent 都能用它作为主脑。**无需 API key、无需订阅**,通过 CDP 接管本地已打开的 Chrome 实现。

## 工作原理

```
harness/agent  ──OpenAI 协议──>  本地 API(8317)  ──CDP──>  Chrome 里的 Gemini 网页
                                      │
                                      ├─ 额度计数
                                      └─ 工具调用解析(Gemini 主体性闭环)
```

- Gemini 作为主脑决策,本地模型/harness 只提供接口与工具(呼应最初的架构目标)
- 网页端没有原生 function calling,通过 JSON schema 提示词 + 解析层模拟

## 界面截图

以下都是接入真实 harness 后的实测画面,不是示意图。

**dsh** —— 在 `/model` 里选 `Gemini (Web 代理)` 即生效,状态栏的 `上下文注入 · model-selection` 会显示从本地模型切到 `gemini-web/gemini-web`:

<img src="docs/screenshots/dsh-model-switch.png" alt="dsh 里切换到 Gemini (Web 代理)">

**dsh 里问它"能调用哪些工具"**,它按当前注入的清单如实复述(44 个,含 research 套件)。这份清单是 dsh 每轮塞进提示词的,不是模型编的:

<p align="center">
  <img src="docs/screenshots/dsh-tool-list.png" width="66%" alt="dsh 里读取到的工具清单">
</p>

**qoder** —— 添加自定义模型只要四个字段:供应商 `OpenAI Compatible`、API 类型 `Chat Completions API`、Base URL `http://127.0.0.1:8317/v1`、Model ID 填 `gemini-web`(或 `gemini-guest`)。API Key 随意填,服务端不校验。

<p align="center">
  <img src="docs/screenshots/qoder-add-model.png" width="44%" alt="qoder 添加模型配置">
  <img src="docs/screenshots/qoder-chat.png" width="52%" alt="qoder 里与 Gemini 对话">
</p>

**qoder 的工具清单**是它自己那一套(`Read`/`Write`/`Edit`/`WebSearch`/`ImageGen`/MCP 扩展……),和 dsh 完全不同 —— 正好说明代理只做协议桥接,工具清单由宿主注入、模型照单转述:

<p align="center">
  <img src="docs/screenshots/qoder-tool-list.png" width="86%" alt="qoder 里读取到的工具清单">
</p>

> 同一个模型名喂给两个 harness,拿到的工具清单各自不同,说明"工具调用"来自宿主而不是模型本身。

## 前置条件

- Node.js 18+
- Google Chrome(本项目实测 Chrome 141)
- 能访问 `gemini.google.com`(实测**未登录也能用**;登录可获得稳定上下文和更高额度)

## 启动

### 1. 启动带调试端口的 Chrome(只需一次,保持窗口开着)

```bash
chrome.exe --remote-debugging-port=9222 --user-data-dir="C:\gemini-chrome-profile" https://gemini.google.com
```

> 用独立的 `--user-data-dir`,不影响你日常使用的 Chrome。首次可在窗口里手动登录 Google。

### 2. 启动 API 服务

```bash
cd gemini-api
npm install
npm start
```

看到 `Gemini Web API 已启动: http://127.0.0.1:8317` 即可。

## 接入 harness

所有端点都遵循 OpenAI 兼容协议,三个关键参数:

| 参数 | 值 |
|------|-----|
| Base URL | `http://127.0.0.1:8317/v1` |
| API Key | 任意填写,如 `sk-gemini-web`(服务端不校验) |
| Model | `gemini-web`(已登录主通道) / `gemini-guest`(匿名游客通道) |

一个 Base URL 下挂两条通道,靠 model 名区分。`gemini-web-pro` 是老别名,和 `gemini-web` 同源。

### 两条通道怎么选

| 通道 | 模型名 | 身份 | 适用 |
|------|--------|------|------|
| 主通道 | `gemini-web` | 你在调试版 Chrome 里登录的 Google 账号 | 功能全(可传图、可多轮),但请求记在账号上 |
| 游客通道 | `gemini-guest` | 一份从不登录的独立 profile,匿名 | 高频、可随时弃用的请求;降低主账号被风控的概率 |

游客通道的代价要说清楚:匿名状态**不能上传附件**,所以图片输入不可用;Google 对匿名访客的限制通常也更紧(可能弹验证、限制轮次)。它适合承载"问一句、拿个答案"的短请求,不适合当主力。

启用游客通道(只需一次):

```bash
start-guest-chrome.bat
```

它会用 `C:\gemini-guest-profile` 这个全新 profile 在 **9223** 端口开一个 Chrome。**不要在这个窗口里登录任何 Google 账号**,否则就失去意义了。之后看门狗会接管续命(以首次见到 9223 在线为准)。

主通道和游客通道各有一份浏览器实例与串行队列,互不阻塞,请求也不会串到对方会话里。

### OpenAI 兼容客户端(通用)

```python
from openai import OpenAI
client = OpenAI(base_url="http://127.0.0.1:8317/v1", api_key="sk-gemini-web")
resp = client.chat.completions.create(
    model="gemini-web",
    messages=[{"role": "user", "content": "你好"}],
)
print(resp.choices[0].message.content)
```

### OpenCode(V2 配置,`~/.config/opencode/opencode.jsonc`)

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "model": "gemini-web/gemini-web",
  "providers": {
    "gemini-web": {
      "name": "Gemini Web",
      "env": ["GEMINI_WEB_KEY"],
      "package": "@opencode/ai/providers/openai-compatible",
      "settings": { "baseURL": "http://127.0.0.1:8317/v1" },
      "models": { "gemini-web": { "name": "Gemini (Web)" } }
    }
  }
}
```

环境变量 `GEMINI_WEB_KEY` 填任意值即可。

### 其它工具

Claude Code / Cursor / Cline / Continue 等只要支持 "OpenAI Compatible" 或自定义 Base URL,按上表三个参数填写即可。

## API 端点

| 方法 | 路径 | 说明 |
|------|------|------|
| POST | `/v1/chat/completions` | 对话补全,支持 `stream: true` 和 `tools` |
| GET | `/v1/models` | 模型列表 |
| GET | `/quota` | 今日额度状态 |
| GET | `/quota/history` | 历史用量日期 |
| GET | `/health` | 健康检查(含 Chrome 连接状态、环境自检结果) |
| GET | `/v1/capabilities` | 能力清单(依赖/浏览器/通道/可安装包白名单) |
| POST | `/v1/selfsetup` | 环境自举:按需装包、拉起浏览器、全量自检 |
| GET | `/` | 额度可视化面板 |

## 额度说明

网页端**不公开真实剩余额度**,所以 `/quota` 是**本地请求计数估算**:

- `dailyLimit` 在 `config.json` 配置(默认 200)
- 达到上限后 API 返回 429,防止无限调用触发风控
- 记录保存在 `data/YYYY-MM-DD.json`,含时间、会话、模型、token 估算
- 建议根据自己实际使用情况调整上限,并配合网页端的验证码提示

## 工具调用(主体性闭环)

传入 OpenAI 格式的 `tools`,Gemini 会以 `tool_calls` 响应(已处理网页端 JSON 引号转义问题):

```json
{
  "tools": [{
    "type": "function",
    "function": {
      "name": "run_command",
      "description": "在本地执行命令",
      "parameters": {"type":"object","properties":{"cmd":{"type":"string"}},"required":["cmd"]}
    }
  }]
}
```

响应示例:

```json
{
  "choices": [{
    "message": {
      "role": "assistant",
      "content": null,
      "tool_calls": [{
        "id": "call_xxx", "type": "function",
        "function": {"name": "run_command", "arguments": "{\"cmd\":\"ls\"}"}
      }]
    },
    "finish_reason": "tool_calls"
  }]
}
```

harness 执行工具后,把结果作为 `{"role":"tool","tool_call_id":"...","content":"..."}` 放回 messages 再请求,即完成一轮主脑闭环。

## 已知限制

- **单页面串行**:所有请求排队处理,避免多请求操作同一页面冲突;高并发场景需要多开 Chrome 实例
- **上下文**:靠每轮携带完整 messages 历史(标准 harness 行为);或用 `user` 字段指定会话 ID 复用页面对话
- **额度为估算**:真实额度只有 Google 知道,本地计数仅作参考
- **稳定性**:依赖网页 DOM 结构,Gemini 改版可能导致选择器失效;选择器集中在 `lib/engine.js` 顶部,便于更新
- **验证码**:高频调用可能触发 Google 风控,需在 Chrome 窗口手动处理
- **合规**:网页自动化可能违反 Google 服务条款,请自行评估使用风险

## 文件结构

```
gemini-api/
├── server.js          # HTTP 服务与端点
├── config.json        # 额度、提示词预算、通道、自举配置
├── lib/
│   ├── engine.js      # CDP 引擎(已实测选择器)
│   ├── prompt.js      # messages 转换 + 工具调用解析
│   ├── selfsetup.js   # 环境自举:查依赖/找浏览器/拉端口/白名单装包
│   └── quota.js       # 额度统计与持久化
├── setup.bat / setup.sh   # 一键装依赖 + 自检
├── start-all.bat      # 自检 + 启动服务
├── restart.bat        # 改完代码后重启,让新代码生效
├── watchdog.js        # 巡检;--once 单次,--restart 重启服务
├── docs/screenshots/  # README 用的接入实拍图
├── data/              # 每日用量记录(运行时生成)
└── README.md
```

---

## 六、工具调用（Agent 闭环）实现要点

WorkBuddy / Claude Code 这类 harness 会带 `tools` 调用。网页版 Gemini 没有原生 function calling，靠提示词层模拟，这里有三个**实测得出、必须遵守**的约束：

1. **口吻必须是"格式转换"，不能是"你有执行权限"**
   写成"你能读写本地文件、别说没权限"会触发模型拒绝（回答"我无法访问你的文件系统"）。
   正确写法：`这是一个格式转换任务：判断下一步该用哪个函数，把结论转换成函数调用 JSON。`

2. **格式说明必须放在提示词最前面**
   对照实验（同一请求，只改顺序）：
   - 系统说明在前 → 模型拒绝调用工具
   - 格式说明在前、系统说明作为"背景"放在历史里 → 正确输出 JSON
   所以 `lib/prompt.js` 里，有 tools 时格式块排第一，system 内容降级为历史中的【系统说明】。

3. **提示词总长必须压缩**
   WorkBuddy 一次可能发来 90+ 条消息、40k 字符 system、24 个工具。全量灌给网页端会卡死。
   现在按 `config.json` 的 `promptBudget` 压缩（默认总量 11000 字符），并把每次请求都开新对话，
   避免网页端上下文无限膨胀。

4. **工具清单不能按字符截断**
   早期版本用 `JSON.stringify(tools)` 再截断到 8000 字符，结果是**半截 JSON**：既占预算又让网页端读不懂。
   现在 `compactTools()` 把每个工具压成一行 `- Read(file_path:string*, limit:number)`，
   24 个工具从 8279 字符压到约 2500 字符且结构完整；超预算时退化为纯函数名列表，绝不截断成残缺结构。

5. **耗时构成（实测，12k 提示词 / 24 工具）**

   | 阶段 | 优化前 | 优化后 | 说明 |
   |---|---|---|---|
   | 页面加载 | 3.5s | 2.4s | 每次开新对话，必须重新导航 |
   | 填入文本 | 7.6s | 3.5s | `fill()` 逐字符 → `insertText()` 单次 CDP |
   | 点击输入框/发送 | 4.4s | 0.9s | Playwright 等"元素稳定" → JS 直接 click |
   | **Gemini 生成** | 33s | 33-40s | 网页端本身的下限，无法优化 |
   | **合计** | **76s** | **41-47s** |

   结论：40 秒左右是物理下限。harness 侧若超时时间短于 60 秒，会判定失败。
   因此超时不再抛错，而是降级成一条正常助手文本，避免客户端一直转圈。

验证过的闭环：
```
第1轮: 请求 → {"tool_calls":[{"function":{"name":"Read","arguments":"{\"file_path\":\"...\"}"}}]}  finish_reason=tool_calls
第2轮: 回灌工具结果 → 自然语言回答「databaseLimit 为 200」                          finish_reason=stop
```

6. **提示词填入的三级策略**
   - 快速路径：直接 `el.textContent = prompt` 再派发 `InputEvent`，实测 12k 字符仅 0.65 秒（原 `insertText` 要 3.5 秒）
   - 次选：`keyboard.insertText`（单次 CDP 调用）
   - 兜底：`fill()` / 逐字输入
   每一级都要校验"文本长度达到 90% 且发送按钮可用"，不通过自动降级，避免 Quill/Angular 不认快速写入时静默失败。

7. **图片功能需要登录**
   匿名状态的 Gemini 网页端**可以纯文本对话，但上传附件会永远卡在"处理中"**（输入框被锁死，回车和点击都无效）。
   因此 `uploadImages()` 会先检查登录态，未登录直接返回 `need_login` 错误（2 秒内失败），而不是干等 90 秒。
   要启用图片：在调试版 Chrome 里登录 Google 账号一次（profile 会持久保存）。

   > 登录后若停在 `gds.google.com/web/recoveryoptions`（"确保您始终都能登录"），点**取消**即可跳过，
   > 或直接执行 `node fix_login_state.js`，它会点掉该页并跳到 Gemini，然后打印登录态。

## 七、图片能力

**输入**（`image_url`，支持 `data:` base64 和 `http(s)` 链接）：

```json
{"role":"user","content":[
  {"type":"text","text":"这张图是什么颜色？"},
  {"type":"image_url","image_url":{"url":"data:image/png;base64,..."}}
]}
```

流程：解析 → 落盘到 `data/uploads/` → `setInputFiles` 上传到隐藏文件输入框 → **等附件处理完** → 填字 → 发送。

> **踩坑记录（重要）**：判断"附件处理完"不能用"页面上没有进度条"——Gemini 页面常驻一个无关的
> `mat-progress-spinner`（模式选择器动画），该条件永远不成立，会白等 30 秒后报"附件卡在处理中"。
> 现在的判据是：**出现"移除附件"按钮 且 发送按钮存在、可见、可点击**。

**输出**（生图）：回复区内的图片会被抓取并保存到 `data/output/<时间戳>/`，本地路径追加在回答末尾。

> **踩坑记录（重要）**：Gemini 生成的图是 `blob:` URL，且页面 CSP 会拦掉 `fetch(blob:)`（实测报
> "Failed to fetch"），Node 侧更拿不到。当前实现是把 `img` 画到 `<canvas>` 再 `toDataURL()` 取回 base64，
> 再在 Node 侧落盘。另外生图回复的文字部分往往只有一个"修改"按钮文字，需要过滤掉（`cleanReplyText`），
> 并且在文本"稳定"后还要额外等图片 `naturalWidth > 0`（`mediaState`），否则会抓到 0 尺寸的空图。

配置见 `config.json` 的 `images`：`maxImages`（最多几张）、`maxBytes`（单张上限）。

实测（已登录状态）：

| 场景 | 耗时 | 结果 |
|---|---|---|
| 图片识别（红色 PNG → "红色"） | 9.2s | 正确 |
| 生图（"橘猫窗台卡通图"） | 15.1s | 自动落盘 864×1152 PNG |

## 八、守护进程与开机自启

`watchdog.js` 每 45 秒巡检一次：

- `127.0.0.1:9222` 不通 → 用独立 profile 拉起 Chrome
- `127.0.0.1:8317/health` 不通 → 拉起 `server.js`

```bash
node watchdog.js          # 常驻守护
node watchdog.js --once   # 只巡检一次
```

自启已注册到 Windows 启动目录（隐藏窗口，无控制台）：

```
%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\GeminiWebAPI-Watchdog.vbs
```

登录 Windows 后看门狗自动运行，因此**切换到该模型时服务基本已经在线**；即使中途被杀，45 秒内会被拉回。日志在 `data/watchdog.log`。

## 九、一键启动

双击 `start-all.bat` 即可：自动检查/启动调试版 Chrome 与 API 服务，并打印健康状态。
关闭命令行窗口不影响服务运行。

> 注意：API 服务和调试版 Chrome 必须同时在运行。电脑重启后需要重新执行一次。

## 十、环境自举(自己装工具)

换一台机器,最容易死在三件事上:`playwright-core` 没装、系统里没有 Chrome、调试端口没开。
以前这三件事都会以同一句"连不上 9222"呈现,看不出到底缺哪一样。现在把它们收进 `lib/selfsetup.js`,
并且**允许自动补齐**:

| 缺什么 | 自动动作 |
|--------|----------|
| `playwright-core` | `npm install playwright-core`(受白名单约束) |
| 找不到 Chrome | 按 `CHROME_PATH` → 常见安装目录 → PATH 的顺序找,Edge / Chromium 也能顶 |
| 调试端口没开 | 用**该通道自己的 profile** 拉起浏览器,等端口就绪(最多 25 秒) |
| 账号没登录 | 不自动处理(密码不可能自动化),在报告里明确提示需要人工登录一次 |

**自动发生的时机**(不需要你手动做):

1. `server.js` 启动后,先跑一遍 `ensureAll`,再探活通道 —— 顺序反了会同时拉起两个浏览器实例。
2. `engine.connect()` 连不上 CDP 时,先自举拉起浏览器、再重连一次;仍失败才抛出可读错误。
   这一步是关键:自举如果不挂在"连接失败"这个真实入口上,就只是一段好看的检查代码。

**主动触发**:

```bash
npm run doctor        # 只体检,不动手
npm run setup         # 体检 + 自动补齐
node watchdog.js --restart   # 让改过的代码生效

# 或者走 HTTP
curl -X POST http://127.0.0.1:8317/v1/selfsetup \
  -H "Content-Type: application/json" \
  -d '{"install":["playwright-core"],"startChrome":true,"ensureAll":true}'
```

**安全边界**:`install` 只接受白名单内的包名(`config.json` 的 `selfsetup.allowedPackages`,默认 `playwright-core` / `playwright`),
包名还要过正则校验。因为这个端点可以被模型通过提示词间接驱动,不设白名单等于开放远程装包;
要装别的就往白名单里加名字,不要图省事开 `allowAnyPackage`。

**profile 必须复用**。自举拉起浏览器时用的是 `config.json` 里每个通道的 `profile`。
换一个目录 = 开了一份全新未登录的浏览器,端口通了但账号没登录,属于"看起来修好了其实更坏"的失败。

**提示词层也开了口子**。当宿主挂载了命令执行类工具(Bash / PowerShell / execute_command 等)时,
`lib/prompt.js` 会加一条规则:缺命令或依赖就自己装,装完继续原任务,不要把"需要安装某某"当结论抛回给用户。
只有安装本身失败(无网络、要管理员权限、要账号密码)才说明具体原因。
这条规则解决的是实测中最常见的退化:模型一遇到 `command not found` 就停下来问人,把一个可自动完成的活拖成一轮问答。

## 十一、端到端任务为什么会中途收尾(已修)

**症状**:让它做一个多步任务(读代码 → 写文件 → 跑命令 → 推送),它读了几个文件,
回一段"目前已经查看了…主要信息如下…如果你有想进一步查看的文件,请告诉我",就停了。
宿主只看到一段自然语言,以为这一轮结束,任务断在半路。反复重试都是同一个断点。

**根因有三层,不是模型"能力不行"**:

1. **原始目标被压缩掉了。** 提示词预算只装得下最近几条消息。跑到第 6~8 轮时,
   用户最初那句需求已经被摘要压成"用户要求做 X"一句话,网页端手里只剩
   "读过哪些文件"的清单,自然把"调研完"当成"任务完"。

2. **提示词里留了两个软出口。** 原文写着
   "如果对话里已经有函数返回的结果,且信息足够得出结论,就直接用自然语言作答"、
   "如果任务已完成或无需函数,直接用自然语言回答"。
   模型判断"信息足够"的门槛极低——读完 9 个文件它就认为够了。

3. **协议层不管断没断。** 模型回自然语言,代理就返回 `finish_reason: stop`,
   没有任何"任务未交付"的检查。

**修法(三层同时下手)**:

| 层 | 改动 | 位置 |
|---|---|---|
| 上下文 | 新增**任务锚点**:用户最初那条需求原文单独拎出来,固定放进提示词、不参与任何压缩 | `lib/prompt.js` `extractTaskAnchor()` |
| 提示词 | 删掉两个软出口,换成完成判据;新增"禁止伪收尾"和"只有三种情况允许停"两条硬规则 | `lib/prompt.js` 规则 9、10 |
| 协议 | **续跑纠偏**:识别到伪收尾就追加续跑指令重问,模型可选"继续调工具"或回 `__DELIVERED__` 翻案 | `lib/nudge.js` + `server.js` |

伪收尾的判据刻意收窄成两类信号,避免误伤正常问答(每次误判多等约 40 秒):

- 征询类:把决定权推回用户——"请告诉我下一步""需要我继续吗""如需进一步"
- 纯调研类:只说"已查看/已了解",且全文没有任何交付动作动词(已写入/已创建/已推送…)

**实测**:

| 场景 | 结果 |
|---|---|
| 修前:读 9 个文件后要求继续 | 回一段总结 + "请告诉我",`finish_reason=stop`,任务断掉 |
| 修后同一处境(只给 Read 结果 + 一句"继续") | 20.3s 直接输出 `Write` 调用,`finish_reason=tool_calls` |
| 修后模糊指令("还差什么?你看着办") | 一次给两个 `Write`(.gitignore + README) |
| 强制开关验证兜底链路(`NUDGE_FORCE=1`) | 日志出现 `nudge n:1`,第二轮正常返回并覆盖结果,总 44.6s |

`node test_anti_finish.js` 覆盖判定正反例与锚点在 122 条历史 / 40k system 下仍存活(15/15)。

> **代价**:续跑会把单轮耗时从约 20 秒拉到约 45 秒,所以 `config.json` 的
> `nudge.maxRounds` 默认只给 1,`budgetMs` 150000 封顶,超了就不再重问,
> 避免宿主先超时。带 `tools` 的请求不再边生成边推送(全程 hold),
> 否则续跑前推出去的文本收不回来,前后会矛盾。
