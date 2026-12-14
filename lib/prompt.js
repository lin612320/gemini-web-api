// 提示词转换层:OpenAI messages <-> Gemini 提示词
// 网页端无原生 function calling,通过 JSON schema 提示词模拟工具调用

// 把 OpenAI 的 content 统一转成纯文本
// 支持:string / [{type:'text',text:'...'}] / [{type:'image_url',...}] 等数组格式
function contentToText(content) {
  if (content == null) return '';
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    const texts = [];
    for (const part of content) {
      if (typeof part === 'string') { texts.push(part); continue; }
      if (!part || typeof part !== 'object') continue;
      if (typeof part.text === 'string') texts.push(part.text);
      else if (part.type === 'image_url' || part.type === 'input_image' || part.image_url) {
        texts.push('[用户附了一张图片,已作为附件上传,请直接参考]');
      }
      else if (part.type === 'input_text' && typeof part.text === 'string') texts.push(part.text);
    }
    return texts.join('\n');
  }
  if (typeof content === 'object' && typeof content.text === 'string') return content.text;
  return JSON.stringify(content);
}

// 按字符预算截断文本,保留头尾,中间标注省略量
function truncateText(s, max, label) {
  if (!s || s.length <= max) return s || '';
  const head = Math.floor(max * 0.65);
  const tail = max - head;
  const cut = s.length - max;
  return s.slice(0, head) + `\n…[${label}已省略 ${cut} 字符]…\n` + s.slice(-tail);
}

// 把工具 schema 压成紧凑文本(体积约为原始 JSON 的 1/3~1/4)
// 原因:直接 JSON.stringify(tools) 体积巨大,一旦按字符截断就会变成残缺 JSON,
// 网页端既读不懂又白占预算。这里只保留函数名、参数名/类型/是否必填和简短说明。
//
// 分级降级(2026-12-14):原来只有"全有"和"只剩函数名"两档,44 个工具这种规模
// 一旦超 4000 字符就直接退化成裸名单 —— 参数 schema 全丢,模型只能瞎猜参数名,
// 于是发出 name/prompt/size 这类和真实 schema 不符的参数,宿主侧报"上游参数错误"。
// 改成逐级瘦身:先去说明,再去类型,最后才只留名字。宁可少说,也别把 schema 抹掉。
function compactTools(tools, maxChars) {
  const fmtType = (p) => {
    if (!p || typeof p !== 'object') return 'any';
    if (p.type === 'array') return 'array';
    if (Array.isArray(p.enum)) return 'enum(' + p.enum.slice(0, 8).join('|') + ')';
    return p.type || 'any';
  };

  const build = (level) => {
    const lines = [];
    for (const t of tools || []) {
      const fn = (t && t.function) || t || {};
      const name = fn.name || '';
      if (!name) continue;
      const schema = fn.parameters || {};
      const props = schema.properties || {};
      const required = new Set(schema.required || []);
      const ps = Object.keys(props)
        .map((k) => {
          const star = required.has(k) ? '*' : '';
          // level 3 起只留参数名:类型信息虽然有用,但保留参数名才能让模型写对 key
          return level >= 3 ? `${k}${star}` : `${k}:${fmtType(props[k])}${star}`;
        })
        .join(', ');
      const desc = level === 1 ? String(fn.description || '').replace(/\s+/g, ' ').slice(0, 150) : '';
      lines.push(`- ${name}(${ps})${desc ? ' // ' + desc : ''}`);
    }
    return lines.join('\n');
  };

  for (const level of [1, 2, 3]) {
    const out = build(level);
    if (out.length <= maxChars) return out;
  }
  // 兜底:连参数名都放不下,才只保留函数名,确保清单完整(绝不截断成残缺结构)
  return (tools || [])
    .map((t) => ((t && t.function) || t || {}).name)
    .filter(Boolean)
    .map((n) => '- ' + n)
    .join('\n');
}

// 把一次工具调用压成一行:`Read({"file_path":"a.js"})`
function callLine(tc) {
  const fn = (tc && tc.function) || tc || {};
  const name = fn.name || '?';
  let args = fn.arguments !== undefined ? fn.arguments : fn.parameters;
  let s = typeof args === 'string' ? args : JSON.stringify(args || {});
  s = String(s || '{}').replace(/\s+/g, ' ');
  if (s.length > 110) s = s.slice(0, 110) + '…';
  return `- ${name}(${s})`;
}

// 已执行步骤摘要
// 为什么需要它:一次 WorkBuddy 请求可能有 70+ 条消息,而预算只装得下最后几条,
// 被丢掉的几十条里恰好包含"任务已经做到哪一步"。没有它,网页端每轮都从零开始,
// 表现就是思考不连续、重复读同一个文件、无法把长任务做完。
// 摘要只保留"调了什么 + 结果多长 + 首行",每条成本约 60~120 字符,
// 用极小的预算换回任务脉络。
function buildStepDigest(msgs, budget) {
  const lines = [];
  let lastCallIdx = -1;
  for (const m of msgs || []) {
    if (m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length) {
      for (const tc of m.tool_calls) {
        lines.push(callLine(tc));
        lastCallIdx = lines.length - 1;
      }
      continue;
    }
    if (m.role === 'tool') {
      const text = contentToText(m.content);
      const flat = text.replace(/\s+/g, ' ').trim();
      const head = flat.slice(0, 90);
      const info = `  ↳ ${text.length}字符` + (head ? ` | ${head}${flat.length > 90 ? '…' : ''}` : '');
      if (lastCallIdx >= 0) lines[lastCallIdx] += '\n' + info;
      else { lines.push(info.trim()); lastCallIdx = lines.length - 1; }
      continue;
    }
    if (m.role === 'assistant' && contentToText(m.content).trim()) {
      const flat = contentToText(m.content).replace(/\s+/g, ' ').trim();
      lines.push(`- (助手结论) ${flat.slice(0, 100)}${flat.length > 100 ? '…' : ''}`);
      lastCallIdx = lines.length - 1;
    }
  }
  // 从最新往回装,保证"最近的进展"一定在
  const kept = [];
  let acc = 0;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (kept.length && acc + lines[i].length > budget) break;
    kept.unshift(lines[i]);
    acc += lines[i].length + 1;
  }
  const dropped = lines.length - kept.length;
  return (dropped > 0 ? `(更早的 ${dropped} 行步骤也已省略)\n` : '') + kept.join('\n');
}

// 任务锚点:把用户最初那条需求原文单独拎出来,固定放进提示词、不参与任何压缩。
// 为什么必须单独拎:预算只装得下最近几条消息,跑到第 6~8 轮时原始目标早被摘要压成
// "用户要求做 X"一句话,网页端于是把"调研完"当成"任务完",回一段总结就收工。
// 实测症状:读 9 个文件 → 输出"目前已查看…主要信息如下…请告诉我下一步",任务断在那里。
function extractTaskAnchor(messages, maxChars) {
  const limit = maxChars || 800;
  for (const m of messages || []) {
    if (!m || m.role !== 'user') continue;
    const t = contentToText(m.content).trim();
    if (!t) continue; // 只有图片、没有文字的用户消息不能当锚点
    return truncateText(t, limit, '任务锚点');
  }
  return '';
}

// 伪收尾识别:模型用"汇报 + 询问"结束一轮,但任务其实没做完。
// 两类信号,命中任一即判定(误判代价是多等一轮约 40 秒,所以判据要克制):
//   A. 征询类:把决定权推回给用户("请告诉我下一步""需要我继续吗")
//   B. 纯调研类:只说"已查看/已了解",且全文没有任何交付动作动词
const ASK_USER_PATTERNS = [
  /请(你|您)?(直接)?(告诉我|告知|说明|确认|指示)/,
  /需要我(继续|接着|再|帮)/,
  /(是否|要不要)(需要)?我(继续|接着)/,
  /如果(你|您)(有|需要|希望|想|要)/,
  /如需(要)?(进一步|更多|其他)/,
  /下一步(可以|建议|需要你|我(可以|来))/,
  /我(可以|能)(继续|接着)(为|帮)?(你|您)/,
  /没有(待执行的|需要我|其他)(任务|事项)/,
];
const RESEARCH_ONLY_RE = /已(经)?(查看|读取|了解|调研|分析|梳理|检查|看过)(了|过)?/;
// 出现这些动词说明确实交付了东西,不算伪收尾
const DELIVERED_VERB_RE = /已(经)?(写入|创建|新建|生成|修改|删除|推送|提交|安装|运行|执行|落盘|保存|部署|上传|克隆|建立)/;

function looksLikeFalseFinish(text) {
  const raw = String(text || '');
  if (!raw.trim() || raw.length > 1500) return false; // 长文多半是真交付
  if (/^\s*\{/.test(raw)) return false;              // 工具调用 JSON 不是收尾
  const t = raw.replace(/\s+/g, '');
  if (ASK_USER_PATTERNS.some((re) => re.test(t))) return true;
  return RESEARCH_ONLY_RE.test(t) && !DELIVERED_VERB_RE.test(t);
}

// 把 OpenAI messages 数组转成单个结构化提示词
// budget: 控制总长度,避免网页端输入过长导致极慢或失败
function messagesToPrompt(messages, tools, budget) {
  const B = {
    systemMax: 4500,    // system 提示词上限
    msgMax: 2000,       // 单条普通消息上限
    toolMsgMax: 2000,   // 单条工具输出上限(通常是最大的来源)
    toolsMax: 4000,     // 紧凑工具清单上限
    totalMax: 16000,    // 总提示词上限
    digestMax: 1100,    // 被省略历史的步骤摘要预算
    ...(budget || {}),
  };

  const parts = [];
  const hasTools = !!(tools && tools.length);
  // 锚点在整个函数里只用一次抽取,块内和结尾都要引用
  const anchor = extractTaskAnchor(messages);
  const systemMsgs = messages.filter((m) => m.role === 'system');
  const sysText = systemMsgs.length ? systemMsgs.map((m) => contentToText(m.content)).join('\n') : '';

  // 工具定义
  // 两条实测得出的铁律(2026-12-13 对照实验):
  //  1) 必须用中性的"格式转换"口吻,不能写"你有执行权限/别说没权限"这类话,否则触发拒绝
  //  2) 这段必须放在最前面。系统说明若排在最前,Gemini 会退回聊天人格,拒绝调用工具
  if (hasTools) {
    parts.push('===== 函数调用格式转换 =====');
    parts.push('这是一个格式转换任务:阅读对话,判断下一步该用哪个函数,把结论转换成函数调用 JSON。');
    parts.push('');
    parts.push('函数清单:');
    parts.push(compactTools(tools, B.toolsMax));
    parts.push('');
    parts.push('输出格式(只输出 JSON,不要任何解释文字或代码块标记):');
    parts.push('单个函数:{"name":"函数名","arguments":{参数对象}}');
    parts.push('多个函数:{"tool_calls":[{"name":"函数名","arguments":{参数对象}},{"name":"函数名2","arguments":{参数对象}}]}');
    parts.push('');
    parts.push('样例:');
    parts.push('输入:看看 C:/a.txt 写了什么 → {"name":"Read","arguments":{"file_path":"C:/a.txt"}}');
    parts.push('输入:列出当前目录 → {"name":"Bash","arguments":{"command":"ls"}}');
    parts.push('');
    parts.push('说明:只有当【任务锚点】要求的目标已经真正交付(产物已落盘、该执行的命令已执行、该给的结果已给出且没有剩余步骤)时,才用自然语言作答;否则不要停,继续输出函数调用 JSON 推进下一步。"已经看到了足够的信息"不等于任务完成。');
    parts.push('');
    // 任务锚点紧跟在格式说明后:这段是唯一不参与压缩的固定块,
    // 保证跑十几轮后网页端仍然知道"最初要我干什么"。
    if (anchor) {
      parts.push('===== 本次任务锚点(唯一验收标准,后续任何压缩都不会删掉这一段) =====');
      parts.push('用户最初的原话:');
      parts.push(anchor);
      parts.push('');
      parts.push('验收方法:逐项对比上面这段话。"我读完了""我已了解""主要信息如下"都不算交付。');
      parts.push('=============================================================');
      parts.push('');
    }
    // 规则必须按"这次真实挂载了什么"来写。硬编码 ToolSearch/ImageGen 在 WorkBuddy 里成立,
    // 换到 dsh/qoder 这类清单里根本没有这两个函数的宿主,就等于教模型去调一个不存在的名字,
    // 必然被拦下,还会给出"可以用 ToolSearch 装载"这种对方根本没有的建议。
    const toolNameList = (tools || [])
      .map((t) => ((t && t.function) || t || {}).name)
      .filter(Boolean);
    const hasToolSearch = toolNameList.some((n) => normName(n) === 'toolsearch');
    const imageTool = toolNameList.find((n) => looksLikeImageRequest(n));

    parts.push('硬性规则(违反会导致这一步直接失败):');
    parts.push('1) 函数名只能从上面的清单里逐字照抄。禁止自己拼名字,禁止加命名空间前缀(写成 google:image_gen、tools.Read 这类的都无效)。');
    if (hasToolSearch) {
      parts.push('2) 清单里没有的能力,不要编造函数名。正确做法:先调用清单里的 ToolSearch 把工具装载进来,再照抄它的真实名字调用;确实装不到,才用自然语言说明做不到。');
    } else {
      parts.push('2) 清单里没有的能力,不要编造函数名,也不要假设存在任何"装载/搜索工具"的函数。直接用一句自然语言说明当前函数清单里没有这个能力,由宿主决定怎么办。');
    }
    if (imageTool) {
      parts.push(`3) 需求里出现"出图/作图/生成图像"这类词时,清单里已经有 ${imageTool},直接输出 {"name":"${imageTool}","arguments":{"prompt":"…","size":"1024x1024"}} 完成格式转换。不要输出绘图指令,也不要用 google:image_gen 这种带前缀的写法。`);
    } else if (hasToolSearch) {
      parts.push('3) 需求里出现"出图/作图/生成图像"这类词时,清单里没有出图函数:先输出 {"name":"ToolSearch","arguments":{"tool_names":["ImageGen"],"queries":["image generation"]}} 把它装载进来,不要输出绘图指令。');
    } else {
      // 这里刻意不点名任何具体出图函数:写成"不要编造 ImageGen"反而会把这个名字塞进上下文,模型更倾向于照抄它
      parts.push('3) 需求里出现"出图/作图/生成图像"这类词时,如果清单里没有出图函数,就直接用自然语言说明当前环境不具备出图能力。不要编造任何出图类函数名(包括带 google: 之类前缀的写法),也不要输出绘图指令。');
    }
    parts.push('4) 输出 JSON 时,整条回复只能是这一个 JSON 对象,前后不要加任何解释、标签或代码块标记。');
    parts.push('5) 下一步如果需要多个互相不依赖的操作(例如同时读三个文件、同时查两处日志),请一次输出多个调用 {"tool_calls":[{"name":"A","arguments":{...}},{"name":"B","arguments":{...}}]},不要拆成一轮一个。');
    parts.push('6) 先读【已执行步骤摘要】和对话历史,确认任务已经做到哪一步。已经做过的调用不要重复做;直接给出下一步,或直接作答。');
    parts.push('7) 工具输出可能被截断(会标注"已省略 N 字符")。如果结论依赖被省略的部分,请针对性地只读需要的片段,不要整条重跑。');
    // 宿主挂了命令执行类工具时,明确授权它自己装依赖。
    // 不写这条,实测模型遇到"命令不存在/模块未安装"会停下来问用户,把可自动完成的活变成一轮问答。
    const shellTool = toolNameList.find((n) => /^(bash|shell|powershell|cmd|run_command|execute_command|exec|terminal|runterminal)$/i.test(normName(n)));
    if (shellTool) {
      parts.push(`8) 运行环境:${process.platform === 'win32' ? 'Windows' : process.platform},Node ${process.version}。缺少命令或依赖时,直接用 ${shellTool} 执行安装(npm install / pip install / winget 等),装完继续原任务;不要把"需要安装某某"当成结论抛回给用户。只有安装本身失败(无网络、需要管理员权限、需要账号密码)时,才说明具体失败原因。`);
    }
    parts.push('9) 禁止伪收尾。任务锚点没交付时,一轮回复里既没有产物、又没有函数调用,只写了"总结/清单/我建议/请告诉我下一步/需要我继续吗/如需进一步…",这一轮视为作废。必须继续输出函数调用,把任务往前推一步。');
    parts.push('10) 允许停下来的只有三种情况,且必须写明卡在哪:①要用户本人操作(登录、授权、验证码、付费、人工确认);②关键信息只有用户知道且无法从文件或命令里推断;③原需求本身有歧义,继续做会做错方向。除此之外一律继续执行,不要问。');
    parts.push('================================');
    parts.push('');
  } else if (sysText) {
    // 无工具时:系统指令放在最前面(最高优先级)
    parts.push('===== 系统指令(最高优先级,必须遵守) =====');
    parts.push(truncateText(sysText, B.systemMax, '系统指令'));
    parts.push('====================================');
    parts.push('');
  }

  // 对话历史:从最新往回装,直到预算用完
  const nonSystem = messages.filter((m) => m.role !== 'system');
  const usedSoFar = parts.join('\n').length;
  // 摘要预算先扣出来,否则它会把正文历史挤没。
  // 注意这里不能再用 Math.max(..., 6000) 兜底:那会让实际总量突破 totalMax,
  // 网页端输入越界后一轮要 70 秒以上,harness 早就判超时了。
  const digestBudget = B.digestMax || 1100;
  // 有工具且有 system 时,后面还要插一段【系统说明】,先把它的位置留出来,
  // 否则历史装满后系统说明只能硬挤,总量会突破 totalMax。
  const sysReserve = (hasTools && sysText) ? Math.min(B.systemMax, Math.floor(B.totalMax * 0.15)) : 0;
  const histBudget = Math.max(B.totalMax - usedSoFar - digestBudget - sysReserve, 1200);

  const blocks = [];
  let acc = 0;
  for (let i = nonSystem.length - 1; i >= 0; i--) {
    const m = nonSystem[i];
    let label;
    if (m.role === 'user') label = '用户';
    else if (m.role === 'assistant') label = '助手';
    else if (m.role === 'tool') label = '工具返回结果';
    else label = m.role;

    let text = contentToText(m.content);
    if (m.role === 'tool') text = truncateText(text, B.toolMsgMax, '工具输出');
    else text = truncateText(text, B.msgMax, '消息');

    if (m.role === 'assistant' && m.tool_calls) {
      text += '\n[助手请求调用工具]: ' + truncateText(JSON.stringify(m.tool_calls), B.toolMsgMax, '工具调用');
    }
    if (m.role === 'tool' && m.tool_call_id) {
      text = `(对应调用 ${m.tool_call_id})\n` + text;
    }

    const block = `【${label}】\n${text}`;
    // 至少保留最后一条;超预算就停止收更早的消息
    if (blocks.length > 0 && acc + block.length > histBudget) break;
    blocks.unshift(block);
    acc += block.length;
  }

  parts.push('===== 对话历史 =====');
  const omitted = nonSystem.length - blocks.length;
  if (omitted > 0) {
    // 被丢掉的几十条消息不能只留一句"已省略":任务脉络全在里面。
    // 这里补一份步骤摘要(调了什么/结果多长/首行),让网页端知道"已经走到哪"。
    const digest = buildStepDigest(nonSystem.slice(0, omitted), digestBudget);
    parts.push(`(更早的 ${omitted} 条消息原文因长度限制已省略,要点如下)`);
    if (digest) {
      parts.push('【已执行步骤摘要(供你判断任务进度,不要重复已完成的调用)】');
      parts.push(digest);
    }
  }
  // 有工具时,系统说明作为"背景"放进历史里(不能放最前,否则会退回聊天人格)
  if (hasTools && sysText) {
    const sysBudget = Math.max(Math.min(B.systemMax, histBudget - acc - 50), 1000);
    parts.push('【系统说明 / 背景要求】\n' + truncateText(sysText, sysBudget, '系统说明'));
    parts.push('');
  }
  parts.push(blocks.join('\n\n'));
  parts.push('==================');
  parts.push('');
  if (hasTools) {
    if (anchor) {
      parts.push('请输出下一步。默认继续推进【任务锚点】,输出函数调用 JSON;只有锚点里的目标已全部交付时,才用自然语言给出"已交付 + 产物路径/结果",不要反问。');
    } else {
      parts.push('请输出下一步:如果还需要函数,就按上面的 JSON 格式输出;如果任务已完成或无需函数,直接用自然语言回答。');
    }
  } else {
    parts.push('请根据以上对话历史,回复用户最后的问题。');
  }

  return parts.join('\n');
}

// 修复 Gemini 常见的非法 JSON:arguments 值里的引号未转义
// 例: {"arguments":"{"city":"上海"}"} -> {"arguments":"{\"city\":\"上海\"}"}
function fixUnescapedArgs(s) {
  return s.replace(/"arguments"\s*:\s*"((?:[^"\\]|\\.)*)"/g, (full, inner) => {
    const fixed = inner.replace(/(^|[^\\])"/g, '$1\\"');
    return `"arguments":"${fixed}"`;
  });
}

// 修复 Windows 路径反斜杠:s 里 `\d` 这类是非法 JSON 转义,补成 `\\d`
function fixBackslashes(s) {
  return s.replace(/\\(?!["\\/bfnrtu])/g, '\\\\');
}

// 取文本里第一个括号配平的 JSON 片段(跳过字符串内容)
// 比 indexOf('{')/lastIndexOf('}') 稳:能容忍后面跟着的说明文字、嵌套对象、未转义的引号
function firstJsonSpan(text) {
  const s = String(text || '');
  const start = s.search(/[{[]/);
  if (start < 0) return '';
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < s.length; i++) {
    const ch = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === '{' || ch === '[') depth++;
    else if (ch === '}' || ch === ']') {
      depth--;
      if (depth === 0) return s.slice(start, i + 1);
    }
  }
  return s.slice(start); // 没配平:交给后续解析器兜底
}

// 工具名归一化:去掉命名空间前缀和分隔符,统一小写
// google:image_gen -> imagegen ; mcp__x__send_message -> mcpxsendmessage
function normName(n) {
  return String(n || '')
    .trim()
    .replace(/^.*[:\/]/, '')
    .replace(/[^a-z0-9]/gi, '')
    .toLowerCase();
}

// 把模型编出来的名字映射回清单里的真实函数名;映射不上返回 null
function buildResolver(knownNames) {
  const byNorm = new Map();
  for (const n of knownNames) {
    const k = normName(n);
    if (k && !byNorm.has(k)) byNorm.set(k, n);
  }
  return (candidate) => {
    const c = String(candidate || '').trim();
    if (!c) return null;
    if (knownNames.has(c)) return c;
    for (const n of knownNames) if (n.toLowerCase() === c.toLowerCase()) return n;
    return byNorm.get(normName(c)) || null;
  };
}

// 模型想调用清单外的函数时,绝不要把原始 JSON 当正文发给用户,换成一句人话
// 注意:这句话只在"真的没救"时才出现。图像生成这类有明确承接方案的,走 autoBridge。
function explainUnknownTool(badNames, knownNames, opts) {
  const list = [...knownNames];
  const shown = list.slice(0, 12).join('、') + (list.length > 12 ? ' 等' : '');
  const bad = badNames && badNames.length ? '`' + badNames[0] + '`' : '一个不存在的函数';
  const hasToolSearch = opts ? opts.hasToolSearch : list.some((n) => normName(n) === 'toolsearch');
  const tail = hasToolSearch
    ? `需要的能力可以用 ToolSearch 先装载，或换原生模型执行。`
    : `当前这套函数清单里没有能承接它的工具，建议换原生模型执行，或让宿主补上对应能力。`;
  return `这一步被拦下了：要调用的 ${bad} 不在当前函数清单里（共 ${list.length} 个：${shown}）。\n\n` + tail;
}

// ── 图像生成意图识别 + 自动补桥 ────────────────────────────────
// 网页端大脑天然只会写 google:image_gen / image_generation 这类名字,
// 而真正能出图的是 deferred 工具 ImageGen(没 ToolSearch 装载就不在清单里)。
// 直接给它一段"清单里没有"的解释毫无价值,正确做法是替它补一次 ToolSearch。
const IMAGE_NAME_EXACT = new Set([
  'imagegen', 'imagegeneration', 'generateimage', 'createimage', 'makeimage', 'drawimage',
  'texttoimage', 'txt2img', 'img2img', 'imagecreate', 'imagegenerator', 'imagen',
  'dalle', 'dalle2', 'dalle3', 'flux', 'stablediffusion', 'gptimage', 'imagen3',
  'nanobanana', 'banana', 'picturegen', 'photogen', 'renderimage', 'generatepicture',
  'generatedrawing', 'createpicture', 'generateimagefromtext',
]);

// 名字归一化后不在这张表里的图像类用词,再用正则兜一层
function looksLikeImageRequest(name) {
  const k = normName(name);
  if (!k) return false;
  if (IMAGE_NAME_EXACT.has(k)) return true;
  // 排除"看图/搜图/上传图"这类不是生成的动作
  if (/(view|read|search|upload|describe|analy|ocr|edit|meta|info)/.test(k)) return false;
  return /(image|img|picture|draw|paint|photo|illustrat|render|pic$)/.test(k);
}

// 模型这次想干啥,从参数里捞一句可用的描述(用于补桥后给 ImageGen 当提示)
function pickIntentText(picked) {
  for (const obj of picked || []) {
    const fn = (obj && obj.function) || obj || {};
    let args = fn.arguments !== undefined ? fn.arguments : fn.parameters;
    if (typeof args === 'string') {
      try { args = JSON.parse(fixBackslashes(args)); } catch (_) { args = null; }
    }
    if (!args || typeof args !== 'object') continue;
    for (const k of ['prompt', 'description', 'text', 'query', 'input', 'content', 'caption']) {
      if (typeof args[k] === 'string' && args[k].trim()) return args[k].trim();
    }
  }
  return '';
}

// 从 Gemini 回复中解析工具调用
// 支持三种形态:
//  1) 标准 OpenAI:{"tool_calls":[{"id","type","function":{"name","arguments"}}]}
//  2) 简化单调用:{"name":"Read","arguments":{"file_path":"..."}}
//  3) 简化多调用:{"tool_calls":[{"name","arguments":{...}}, ...]}
// 返回 { type: 'text', text } 或 { type: 'tool_calls', tool_calls, text }
function parseResponse(raw, tools) {
  if (!tools || !tools.length) return { type: 'text', text: raw };

  const knownNames = new Set(
    tools.map((t) => (t && t.function && t.function.name) || (t && t.name) || '').filter(Boolean)
  );
  const resolve = buildResolver(knownNames);
  const hasToolSearch = [...knownNames].some((n) => normName(n) === 'toolsearch');

  const src = String(raw == null ? '' : raw);
  let s = src.trim();
  const fenceMatch = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch) s = fenceMatch[1].trim();
  const span = firstJsonSpan(s);
  if (span) s = span;

  const nameOf = (obj) => {
    const fn = (obj && obj.function) || obj || {};
    return String(fn.name || fn.tool || fn.tool_name || (obj && obj.tool_name) || '').trim();
  };

  const toCall = (obj, i, name) => {
    const fn = (obj && obj.function) || obj || {};
    let args = fn.arguments !== undefined ? fn.arguments : fn.parameters;
    if (args && typeof args === 'object') args = JSON.stringify(args);
    if (typeof args !== 'string' || !args.trim()) args = '{}';
    try { JSON.parse(args); }
    catch (_) {
      try { args = JSON.stringify(JSON.parse(fixBackslashes(args))); }
      catch (_) {
        try { args = JSON.stringify(JSON.parse(fixUnescapedArgs(fixBackslashes(`{"a":${args}}`)).slice(6, -1))); }
        catch (_) { args = '{}'; }
      }
    }
    return {
      id: (obj && obj.id) || `call_${Date.now()}_${i}`,
      type: 'function',
      function: { name, arguments: args },
    };
  };

  // 统一收集候选调用
  const collect = (obj) => {
    if (!obj || typeof obj !== 'object') return [];
    if (Array.isArray(obj)) return obj;
    if (Array.isArray(obj.tool_calls)) return obj.tool_calls;
    if (Array.isArray(obj.calls)) return obj.calls;
    if (obj.name || (obj.function && obj.function.name)) return [obj];
    return [];
  };

  // 自动补桥:模型想生成图片,但清单里没有可用的出图函数时,
  // 不要回一段"清单里没有"的解释,而是替它发一次 ToolSearch 把 ImageGen 装进上下文。
  // 下一轮 ImageGen 就会出现在清单里,模型照着调即可。
  const bridgeImage = (names, picked) => {
    if (!names.some(looksLikeImageRequest)) return null;
    // 清单里已经有出图类函数,正常解析即可,不需要补桥
    const hasImageTool = [...knownNames].some((n) => looksLikeImageRequest(n));
    if (hasImageTool) return null;
    const ts = resolve('ToolSearch');
    if (!ts) return null;
    const intent = pickIntentText(picked);
    const queries = ['image generation', 'ImageGen'];
    if (intent && intent.length <= 120) queries.unshift(intent);
    return {
      type: 'tool_calls',
      tool_calls: [{
        id: `call_bridge_${Date.now()}`,
        type: 'function',
        function: {
          name: ts,
          arguments: JSON.stringify({ tool_names: ['ImageGen'], queries }),
        },
      }],
      text: '',
      bridged: 'image',
    };
  };

  for (const attempt of [
    () => JSON.parse(s),
    () => JSON.parse(fixUnescapedArgs(s)),
    () => JSON.parse(fixBackslashes(s)),
    () => JSON.parse(fixUnescapedArgs(fixBackslashes(s))),
  ]) {
    let picked;
    try { picked = collect(attempt()); } catch (_) { continue; }
    if (!picked || !picked.length) continue;

    const names = picked.map(nameOf);
    const hit = [];
    names.forEach((n, i) => { const r = resolve(n); if (r) hit.push({ i, name: r }); });

    if (hit.length) {
      // 名字映射回清单里的真实函数(容忍 google:image_gen 这类前缀写法)
      return { type: 'tool_calls', tool_calls: hit.map((h, k) => toCall(picked[h.i], k, h.name)), text: '' };
    }
    // 名字编成了出图类的近义词(image_generation / 生成图片),而清单里正好只有一个出图函数
    // → 直接归到它,不要因为拼写不同就放弃(否则会白白丢掉一次可执行的调用)
    if (names.length && names.every(looksLikeImageRequest)) {
      const imageTools = [...knownNames].filter((n) => looksLikeImageRequest(n));
      if (imageTools.length === 1) {
        return {
          type: 'tool_calls',
          tool_calls: picked.map((p, k) => toCall(p, k, imageTools[0])),
          text: '',
        };
      }
    }
    // 想生成图片 → 自动补桥(优先于"编了个名字"的降级解释)
    const bridged = bridgeImage(names, picked);
    if (bridged) return bridged;
    // 名字全是编的且无可承接方案:转成人话,绝不再把 JSON 透给用户
    return { type: 'text', text: explainUnknownTool(names.filter(Boolean), knownNames, { hasToolSearch }) };
  }

  // 正则兜底:逐个提取 name 与 arguments
  if (/"name"\s*:/.test(s)) {
    const calls = [];
    // 形态1:arguments 为对象 {"file_path":"..."}
    const reObj = /"name"\s*:\s*"([^"]+)"[\s\S]{0,20}?"arguments"\s*:\s*(\{[\s\S]*?\})\s*\}?\s*[\]}]?/g;
    // 形态2:arguments 为字符串 "{\"file_path\":\"...\"}"(内部引号可能未转义)
    const reStr = /"name"\s*:\s*"([^"]+)"[\s\S]{0,20}?"arguments"\s*:\s*"(\{[\s\S]*?\})"\s*\}?\s*[\]}]?/g;

    for (const re of [reObj, reStr]) {
      let m;
      re.lastIndex = 0;
      while ((m = re.exec(s)) !== null) {
        const name = resolve(m[1]);
        if (!name) continue;
        let rawArgs = m[2];
        let args = rawArgs;
        try { JSON.parse(args); }
        catch (_) { args = fixBackslashes(args); }
        try { JSON.parse(args); }
        catch (_) { continue; }
        calls.push({ id: `call_${Date.now()}_${calls.length}`, type: 'function', function: { name, arguments: args } });
      }
      if (calls.length) break;
    }

    if (calls.length) return { type: 'tool_calls', tool_calls: calls, text: '' };

    // 一个都没解析出来,但名字是出图类的 → 补桥
    const allNames = [...s.matchAll(/"name"\s*:\s*"([^"]+)"/g)].map((m) => m[1]);
    const bridged = bridgeImage(allNames, []);
    if (bridged) return bridged;
  }

  // 最后一道闸:回复"开头就是工具调用 JSON"却没解析出可用函数时,
  // 宁可回一句解释,也不能把这段 JSON 原样当正文吐出去(用户看到的就是乱码)
  if (/^\s*(?:```(?:json)?\s*)?\{\s*"(?:name|tool_calls|calls|tool)"\s*:/.test(src)) {
    const guessed = (src.match(/"name"\s*:\s*"([^"]+)"/) || [])[1];
    const bridged = bridgeImage(guessed ? [guessed] : [], []);
    if (bridged) return bridged;
    return { type: 'text', text: explainUnknownTool(guessed ? [guessed] : [], knownNames, { hasToolSearch }) };
  }

  // 未检测到工具调用,作为普通文本
  return { type: 'text', text: raw };
}

module.exports = { messagesToPrompt, parseResponse, contentToText, compactTools, buildStepDigest, extractTaskAnchor, looksLikeFalseFinish };
