// 对话层 —— 用户用大白话问，助手拿"算好的数"答
//
// 和 llm.mjs（一键解读）的分工：
//   llm.mjs  是"给我讲讲这周"，一次性、无历史、150 字
//   chat.mjs 是"这周哪期最好？和上期比呢？"，多轮、流式、能指定平台和思考强度
//
// 铁律不变：**数字归代码，解释归模型**。
//   每一轮对话，程序先把当前统计快照拼成文本喂给模型；
//   模型只负责从这份快照里"找数、对比、解释"，不负责算。
//
// 思考强度怎么落到各供应商（这是各家差异最大的地方）：
//   OpenAI 兼容格式没有统一的"思考强度"参数，主流做法有三种：
//     1. reasoning_effort: "low" | "medium" | "high"   （OpenAI o 系列 / 兼容厂商）
//     2. thinking: { type: "enabled", budget_tokens }  （Anthropic 风格，部分网关支持）
//     3. 什么都不传，由模型自己决定（DeepSeek-R1 这类"思考型"模型没有强度开关）
//   这里统一对外暴露 low / medium / high / off 四档，内部按供应商配置翻译。
//   翻译规则写在 PROFILES 里，配置页可以改，不写死在请求逻辑里。

import { config, readSecret } from './config.mjs';
import { getSetting, setSetting, log } from './db/index.mjs';

// ---------------------------------------------------------------- 供应商画像

/**
 * 预置供应商。用户只需要选一个、填 key；高级用户可以自定义全部字段。
 *
 * effortParam 用哪种方式表达思考强度：
 *   'reasoning_effort'  → body.reasoning_effort = 'low'|'medium'|'high'
 *   'thinking'          → body.thinking = { type: 'enabled', budget_tokens }
 *   'none'              → 不传，模型自己决定
 */
export const PROFILES = {
  deepseek: {
    id: 'deepseek',
    name: 'DeepSeek',
    baseURL: 'https://api.deepseek.com/v1',
    models: ['deepseek-chat', 'deepseek-reasoner'],
    effortParam: 'none',
    note: 'deepseek-reasoner 是思考型模型，没有强度开关',
  },
  qwen: {
    id: 'qwen',
    name: '通义千问（阿里云百炼）',
    baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    models: ['qwen-plus', 'qwen-max', 'qwen3-235b-a22b', 'qwen-turbo'],
    effortParam: 'thinking',
    note: 'qwen3 系列支持开关思考模式',
  },
  doubao: {
    id: 'doubao',
    name: '豆包（火山方舟）',
    baseURL: 'https://ark.cn-beijing.volces.com/api/v3',
    models: ['doubao-seed-1-6-250615', 'doubao-1-5-pro-32k-250115', 'doubao-seed-1-6-thinking-250715'],
    effortParam: 'thinking',
    note: 'thinking 系列是思考型模型',
  },
  kimi: {
    id: 'kimi',
    name: 'Kimi（月之暗面）',
    baseURL: 'https://api.moonshot.cn/v1',
    models: ['kimi-k2-0905-preview', 'moonshot-v1-32k', 'kimi-thinking-preview'],
    effortParam: 'none',
    note: 'kimi-thinking-preview 是思考型模型',
  },
  zhipu: {
    id: 'zhipu',
    name: '智谱 GLM',
    baseURL: 'https://open.bigmodel.cn/api/paas/v4',
    models: ['glm-4.6', 'glm-4-plus', 'glm-4.5-air'],
    effortParam: 'thinking',
    note: 'GLM-4.5 及以上支持开关思考模式',
  },
  ollama: {
    id: 'ollama',
    name: '本地 Ollama',
    baseURL: 'http://127.0.0.1:11434/v1',
    models: ['qwen3:8b', 'qwen2.5:7b', 'deepseek-r1:8b', 'llama3.1:8b'],
    effortParam: 'none',
    note: '本地跑，不要 key，不出网；模型名以本地 ollama list 为准',
    noKey: true,
  },
  custom: {
    id: 'custom',
    name: '自定义（OpenAI 兼容）',
    baseURL: '',
    models: [],
    effortParam: 'reasoning_effort',
    note: '任何 OpenAI 兼容接口都能接',
  },
};

// ---------------------------------------------------------------- 当前配置

const KEY_PROVIDER = 'llmProvider';
const KEY_BASE_URL = 'llmBaseURL';
const KEY_MODEL = 'llmModel';
const KEY_EFFORT = 'llmEffort';
const KEY_EFFORT_PARAM = 'llmEffortParam';

/**
 * 接口地址归一化（2026-12-02 修）。
 *
 * 用户粘进来的地址五花八门，之前直接拼 `/chat/completions`，于是：
 *   · `https://api.deepseek.com`            → 少了 /v1，404
 *   · `https://api.deepseek.com/v1/`        → 多一个斜杠，双斜杠
 *   · `https://api.deepseek.com/v1/chat/completions` → 拼成 .../chat/completions/chat/completions
 * 这里统一处理：去掉尾部斜杠和误粘的端点，只给域名时按供应商预置补上版本路径。
 */
export function normalizeBaseURL(raw, profile = null) {
  let s = String(raw || '').trim();
  if (!s) return '';
  s = s.replace(/\/+$/, '');
  s = s.replace(/\/(chat\/completions|completions|models)$/i, '');
  s = s.replace(/\/+$/, '');
  try {
    const u = new URL(s);
    if (profile?.baseURL) {
      const p = new URL(profile.baseURL);
      const bare = u.pathname === '' || u.pathname === '/';
      if (u.host === p.host && bare && p.pathname && p.pathname !== '/') {
        s = s + p.pathname.replace(/\/+$/, '');
      }
    }
  } catch {
    // 不是完整 URL 就原样返回，让 fetch 去报错，错误提示里会带原始地址
  }
  return s.replace(/\/+$/, '');
}

/**
 * 校验 baseURL 能不能安全地把 API Key 发过去。
 *
 * 为什么必须校验：本地服务无鉴权，恶意页面可以先用 DNS rebinding 打进来，
 * POST /api/settings 把 baseURL 改成自己的服务器，再点测试 —— Key 就外带了。
 * 规则刻意宽松到不挡合法用法：https 任意域名都行（各家 API + 自建网关），
 * http 只放行本机（Ollama / 本地代理），其余一律拒。
 */
export function validateBaseURL(raw) {
  const s = String(raw || '').trim();
  if (!s) return { ok: true, url: '' }; // 空地址由后面的"没配置"分支处理
  let u;
  try {
    u = new URL(s);
  } catch {
    return { ok: false, error: '接口地址必须是完整 URL，比如 https://api.deepseek.com/v1' };
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    return { ok: false, error: '接口地址只支持 http / https' };
  }
  if (u.protocol === 'http:') {
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
    if (!local) return { ok: false, error: '明文 http 只允许本机地址（如 Ollama）；外部接口必须用 https，否则 API Key 会被明文传输' };
  }
  if (u.username || u.password) {
    return { ok: false, error: '接口地址里不能带用户名/密码' };
  }
  return { ok: true, url: s };
}

/** 当前生效的大模型配置（优先数据库设置，其次 default.json，最后内置默认） */
export function llmConfig() {
  const def = config.llm || {};
  const providerId = getSetting(KEY_PROVIDER, null) || guessProvider(def.baseURL);
  const profile = PROFILES[providerId] || PROFILES.custom;
  // 自定义供应商不能悄悄回落到 default.json 里的 DeepSeek 地址 / 模型，
  // 否则界面显示"自定义"，实际打的是 api.deepseek.com，报错根本对不上。
  const savedBase = getSetting(KEY_BASE_URL, null);
  const baseURL = normalizeBaseURL(
    savedBase || (providerId === 'custom' ? '' : profile.baseURL || def.baseURL || ''),
    profile
  );
  const apiKey = readSecret('llmApiKey');
  return {
    provider: providerId,
    profile,
    baseURL,
    model:
      getSetting(KEY_MODEL, null) ||
      (providerId === 'custom' ? '' : def.model || profile.models?.[0] || ''),
    effort: getSetting(KEY_EFFORT, 'medium'),
    effortParam: getSetting(KEY_EFFORT_PARAM, null) || profile.effortParam || 'none',
    maxContextChars: def.maxContextChars || 3000,
    apiKey,
    configured: !!(baseURL && (apiKey || profile.noKey)),
  };
}

/** 根据地址猜供应商，让老配置（只有 baseURL）也能自动归到画像里 */
function guessProvider(baseURL) {
  if (!baseURL) return 'deepseek';
  const s = String(baseURL);
  if (/deepseek/.test(s)) return 'deepseek';
  if (/dashscope|aliyun/.test(s)) return 'qwen';
  if (/volces|ark\.cn-/.test(s)) return 'doubao';
  if (/moonshot/.test(s)) return 'kimi';
  if (/bigmodel/.test(s)) return 'zhipu';
  if (/127\.0\.0\.1|localhost/.test(s)) return 'ollama';
  return 'custom';
}

/** 保存大模型配置。apiKey 单独走 secret，不进 settings */
export function saveLlmConfig(patch) {
  // 切供应商时把地址 / 模型 / 强度传法一起带过去。
  // 之前只改 provider，地址还是上一家的，模型名也留着上一家的 —— 保存完看着"已配置"，
  // 一说话就 404 / 400。这里在服务端兜住，前端漏传也不会串味。
  if (patch.provider != null) {
    const pid = String(patch.provider);
    setSetting(KEY_PROVIDER, pid);
    const prof = PROFILES[pid];
    if (prof) {
      if (!patch.baseURL || !String(patch.baseURL).trim()) {
        // 新供应商没有预置地址（自定义）就把旧地址清掉，别让它偷偷沿用上一家
        setSetting(KEY_BASE_URL, prof.baseURL || '');
      }
      if (!patch.model || !String(patch.model).trim()) {
        setSetting(KEY_MODEL, prof.models?.[0] || '');
      }
      if (patch.effortParam == null) {
        setSetting(KEY_EFFORT_PARAM, prof.effortParam || 'none');
      }
    }
  }
  if (patch.baseURL != null) {
    const v = String(patch.baseURL).trim();
    if (v) {
      const checked = validateBaseURL(v);
      if (!checked.ok) throw new Error(checked.error);
      const prof = PROFILES[patch.provider] || PROFILES[getSetting(KEY_PROVIDER, '')] || null;
      setSetting(KEY_BASE_URL, normalizeBaseURL(checked.url, prof));
    }
  }
  if (patch.model != null) setSetting(KEY_MODEL, String(patch.model).trim());
  if (patch.effort != null && ['off', 'low', 'medium', 'high'].includes(patch.effort)) {
    setSetting(KEY_EFFORT, patch.effort);
  }
  if (patch.effortParam != null && ['none', 'reasoning_effort', 'thinking'].includes(patch.effortParam)) {
    setSetting(KEY_EFFORT_PARAM, patch.effortParam);
  }
  return llmConfig();
}

// ---------------------------------------------------------------- 模型列表

/**
 * 拉供应商的模型列表（GET /models）。
 * 拉不到就退回画像里的预置列表，不能让下拉框空着。
 */
export async function listModels(override = {}) {
  const cfg = llmConfig();
  const provider = override.provider || cfg.provider;
  const profile = PROFILES[provider] || cfg.profile;
  const rawBase = override.baseURL || cfg.baseURL || '';
  const checked = validateBaseURL(rawBase);
  if (!checked.ok) return { ok: false, models: profile.models || [], source: 'preset', error: checked.error };
  const baseURL = normalizeBaseURL(checked.url, profile);
  const apiKey = override.apiKey ?? cfg.apiKey;
  const fallback = profile.models || [];
  if (!baseURL) return { ok: true, models: fallback, source: 'preset' };
  try {
    const headers = {};
    if (apiKey) headers.authorization = `Bearer ${apiKey}`;
    const r = await fetch(`${baseURL}/models`, {
      headers,
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) {
      const detail = await r.text().catch(() => '');
      return {
        ok: false,
        models: fallback,
        source: 'preset',
        error: translateListError(r.status, detail, baseURL),
      };
    }
    const j = await r.json();
    const ids = (j.data || j.models || []).map((m) => m.id || m.name).filter(Boolean);
    return { ok: true, models: ids.length ? ids : fallback, source: ids.length ? 'remote' : 'preset', baseURL };
  } catch (e) {
    const hint = /ENOTFOUND|EAI_AGAIN|fetch failed/i.test(e.message)
      ? `连不上 ${baseURL}，检查网络 / 地址 / 代理`
      : e.message;
    return { ok: false, models: fallback, source: 'preset', error: hint, baseURL };
  }
}

function translateListError(status, text, baseURL) {
  if (status === 401 || status === 403) return 'API Key 不对或没有权限';
  if (status === 404) return `接口地址不对（${baseURL}），一般要带 /v1，比如 https://api.deepseek.com/v1`;
  if (status === 429) return '请求太频繁，稍后再试';
  return `模型列表接口返回 ${status}：${String(text || '').slice(0, 120)}`;
}

// ---------------------------------------------------------------- 提示词

export const CHAT_SYSTEM_PROMPT = `你是「数据账房」里的分析助手，帮内容创作者读懂自己在抖音、小红书、公众号、视频号上的数据。

铁律（比什么都重要）：
1. 你拿到的所有数字都是程序算好的。你不许做任何加减乘除，不许算增长率、占比、平均值、差值。需要对比时，只能引用快照里已经给出的对比值。
2. 快照里没有的数字，就说"没采到"或"数据不够"，绝不许猜，绝不许当成 0。
3. 只描述现象，不编因果。可以说"公众号这周阅读比上周高"，不可以说"因为内容质量提升了"。你不知道作品的完整内容和平台的推荐机制。
4. 用户问具体某篇作品、某个平台、某一天，先在快照里找；找不到就明说"这次快照里没有这条"。
5. 用大白话，像跟朋友聊天。不用"赋能、抓手、闭环、底层逻辑"。不写"综上所述"。
6. 回答要有信息量但不啰嗦。用户问一句，答一段；问得复杂，可以分点，但不超过 5 点。

回答里引用数字时，紧挨着写清楚是哪个平台、哪段时间，比如"抖音近 30 天播放 4.6 万"。`;

/**
 * 把思考强度翻译成请求体里的参数。
 *
 * 2026-12-02 修：以前不管哪家都发 Anthropic 风格的
 * `thinking: { type: 'enabled', budget_tokens }`，通义 / 豆包 / 智谱根本不认，
 * 一开思考就 400。现在按供应商分开：
 *   · 通义千问：qwen3 系列用 enable_thinking + thinking_budget
 *   · 豆包 / 智谱：thinking: { type: 'enabled' | 'disabled' }
 *   · OpenAI 兼容：reasoning_effort
 *   · 思考型模型（DeepSeek R1 / Kimi thinking）：不传
 * 不认识的组合一律不传 —— 宁可少一个参数，也不要因为参数被 400。
 */
export function effortParams(effort, param, { provider = '', model = '' } = {}) {
  const off = !effort || effort === 'off';
  const m = String(model || '').toLowerCase();
  const budget = { low: 1024, medium: 4096, high: 16384 }[effort] || 4096;

  // 通义千问的 qwen3 / qwq 才有思考开关，qwen-plus 这类没有
  if (provider === 'qwen') {
    if (!/^qwen3|^qwq/.test(m)) return {};
    return off ? { enable_thinking: false } : { enable_thinking: true, thinking_budget: budget };
  }
  if (provider === 'doubao' || provider === 'zhipu') {
    return off ? { thinking: { type: 'disabled' } } : { thinking: { type: 'enabled' } };
  }

  if (off || param === 'none') return {};
  if (param === 'reasoning_effort') {
    return { reasoning_effort: effort };
  }
  if (param === 'thinking') {
    return { thinking: { type: 'enabled', budget_tokens: budget } };
  }
  return {};
}

// ---------------------------------------------------------------- 快照

/**
 * 组装某一轮对话用的数据快照。
 *
 * @param {object} deps
 * @param {Function} deps.overview   q.overview
 * @param {Function} deps.breakdown  q.platformBreakdown
 * @param {Function} deps.platforms  listPlatforms
 * @param {object} opts
 * @param {number} opts.days         统计窗口（没给 from/to 时用）
 * @param {string} [opts.from] [opts.to] 日期区间
 * @param {string|null} opts.platform 只带某个平台的数据；null 带全部
 * @param {string|null} opts.account  只带某个账号的数据；null = 该平台全部账号汇总
 */
/** 带符号的数字：null/undefined 显示破折号且不加 +（避免 `+–` 这种怪串喂给模型） */
function signed(v) {
  if (v == null || !Number.isFinite(v)) return '–';
  return `${v >= 0 ? '+' : ''}${v}`;
}

export function buildChatContext({ overview, breakdown, platforms }, { days = 30, from = null, to = null, platform = null, account = null } = {}) {
  const lines = [];
  const ov = overview({});
  const pb = breakdown({ days, from, to, only: platform ? [platform] : null, account });
  const ps = platforms();

  lines.push(`【今天】${ov.day}`);
  lines.push(`【数据截止】${ov.dataUntil || '还没采到'}`);
  lines.push(from && to ? `【统计区间】${pb.from} 到 ${pb.to}（含两端）` : `【统计窗口】近 ${days} 天`);

  // 当前在看哪个平台：告诉模型，回答时以它为主
  if (platform) {
    const meta = pb.blocks.find((b) => b.platform === platform);
    const label = account && account !== 'default' ? `，账号 ${account}` : '';
    lines.push(`【用户正在看的平台】${meta?.name || platform}${label}`);
  }

  lines.push('');
  lines.push('【各平台概况】（数字已算好，不要重新计算）');
  for (const b of pb.blocks) {
    if (!b.hasData) {
      lines.push(`- ${b.name}：没采到数据${b.lastCollected ? `（上次成功 ${b.lastCollected.slice(0, 10)}）` : ''}`);
      continue;
    }
    const parts = [`${b.viewsLabel} ${b.totals.views ?? '未采到'}`];
    for (const m of b.metrics) {
      if (m.key === 'views') continue;
      const v = m.fromExtra ? b.posts?.[0]?.extra?.[m.key] : b.totals[m.key];
      if (v != null) parts.push(`${m.label} ${v}`);
    }
    parts.push(`互动率 ${b.rateText}`);
    lines.push(`- ${b.name}：${parts.join('，')}`);
    lines.push(
      `  周环比：本周 ${b.wow.thisWeek ?? '–'} / 上周 ${b.wow.lastWeek ?? '–'}，变化 ${b.wow.text}` +
        (b.fans.current != null ? `；粉丝 ${b.fans.current}（${signed(b.fans.gainInPeriod)}）` : '')
    );
    const span = pb.from && pb.to ? `${pb.from.slice(5)}~${pb.to.slice(5)}` : `近 ${days} 天`;
    lines.push(`  发布：${span} ${b.cadence.count} 篇${b.cadence.avgGapDays != null ? `，平均 ${b.cadence.avgGapDays} 天一篇` : ''}`);
    if (b.accounts && b.accounts.length > 1) {
      lines.push(`  账号：${b.accounts.map((x) => `${x.label || x.accountId}${x.hasData ? '' : '（无数据）'}`).join('、')}`);
    }
  }

  // 作品榜：每个平台前 8 篇
  lines.push('');
  lines.push('【作品榜】（按播放/阅读降序，每个平台最多 8 篇）');
  for (const b of pb.blocks) {
    if (!b.hasData || !b.posts.length) continue;
    lines.push(`${b.name}：`);
    for (const p of b.posts.slice(0, 8)) {
      const cols = b.metrics
        .filter((m) => m.key !== 'views')
        .map((m) => `${m.short} ${m.fromExtra ? (p.extra?.[m.key] ?? '–') : (p[m.key] ?? '–')}`)
        .join(' ');
      const pub = p.published_at ? p.published_at.slice(0, 10) : '–';
      lines.push(`  - 《${(p.title || '无标题').slice(0, 40)}》${b.viewsLabel} ${p.views ?? '–'} ${cols} 互动率 ${p.rateText} 发布 ${pub}`);
    }
  }

  // 趋势：只给首尾、峰值，不塞全表
  lines.push('');
  lines.push('【趋势概况】');
  for (const b of pb.blocks) {
    const s = b.series.filter((d) => d.total != null);
    if (s.length < 2) continue;
    const peak = s.reduce((a, x) => (x.total > a.total ? x : a));
    const avg = Math.round(s.reduce((t, x) => t + x.total, 0) / s.length);
    lines.push(`- ${b.name}：${s[0].day} 到 ${s[s.length - 1].day} 共 ${s.length} 天；首日 ${s[0].total}，末日 ${s[s.length - 1].total}，峰值 ${peak.total}（${peak.day}），日均 ${avg}`);
  }

  // 粉丝趋势
  const fanLines = pb.blocks
    .filter((b) => b.fans.current != null)
    .map((b) => `${b.name} ${b.fans.current}（${signed(b.fans.gainInPeriod)}）`);
  if (fanLines.length) {
    lines.push('');
    lines.push(`【粉丝】（${days} 天内变化）`);
    lines.push(fanLines.join('；'));
  }

  // 采集健康度
  const bad = ps.filter((p) => p.enabled && p.last_error);
  if (bad.length) {
    lines.push('');
    lines.push('【采集异常】');
    for (const p of bad) lines.push(`- ${p.name}：${p.last_error}`);
  }

  let text = lines.join('\n');
  const max = llmConfig().maxContextChars;
  if (text.length > max) text = text.slice(0, max) + '\n（快照过长已截断，后面的作品没列出来）';
  return text;
}

// ---------------------------------------------------------------- 流式请求

/**
 * 切 SSE 事件（2026-12-02 修）。
 *
 * 以前直接 `buf.split('\n\n')`，只认 LF。很多网关（尤其企业代理 / 部分厂商）
 * 吐的是 CRLF，`\r\n\r\n` 里没有连续两个 `\n`，于是事件永远切不开，
 * 前端表现就是"一直转圈 / 模型返回空内容"。
 *
 * 只把 CRLF 归一成 LF，不动落单的 `\r`：
 * 如果 `\r` 正好被切在两个 chunk 之间，留着它，下一块补上 `\n` 再一起归一，
 * 否则会把半个事件误判成结束。
 */
export function sseSplit(buf) {
  const norm = String(buf || '').replace(/\r\n/g, '\n');
  const parts = norm.split('\n\n');
  const rest = parts.pop() ?? '';
  return { events: parts, rest };
}

/**
 * 发起一轮流式对话。
 *
 * @param {object} p
 * @param {Array}  p.messages   历史 [{role:'user'|'assistant', content}]
 * @param {string} p.context    本轮数据快照
 * @param {object} [p.override] 临时覆盖 { model, effort }
 * @param {(chunk:{type:'text'|'reasoning'|'usage'|'done'|'error', ...}) => void} p.onChunk
 * @returns {Promise<{ ok: boolean, text: string, reasoning: string, usage?: object, error?: string }>}
 */
export async function chatStream({ messages = [], context, override = {}, onChunk = () => {}, signal = null }) {
  const cfg = llmConfig();
  const model = override.model || cfg.model;
  const effort = override.effort || cfg.effort;

  if (!cfg.baseURL) return fail('还没配置大模型接口地址，去「设置 → 大模型」里填', onChunk);
  if (!model) return fail('还没选模型，去「设置 → 大模型」里选一个', onChunk);
  if (!cfg.apiKey && !cfg.profile.noKey) {
    return fail('还没填 API Key，去「设置 → 大模型」里填', onChunk);
  }

  const body = {
    model,
    messages: [
      { role: 'system', content: CHAT_SYSTEM_PROMPT },
      { role: 'system', content: `以下是当前的数据快照，回答时只能引用这里面的数字：\n\n${context}` },
      ...messages
        .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
        .slice(-12) // 只带最近 12 轮，防上下文膨胀
        .map((m) => ({ role: m.role, content: m.content })),
    ],
    temperature: 0.3,
    stream: true,
    // 思考型模型会把"思考过程"和"回答"分开吐，需要显式声明才给。
    // 有些网关不认这个字段（400），下面会去掉它重试一次。
    stream_options: { include_usage: true },
    ...effortParams(effort, cfg.effortParam, { provider: cfg.provider, model }),
  };

  const headers = { 'content-type': 'application/json' };
  if (cfg.apiKey) headers.authorization = `Bearer ${cfg.apiKey}`;

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 120000);
  // 客户端断开（关页面 / 切标签 / 刷新）时立即中止上游请求，别继续烧 token 到 120 秒超时
  const onExternalAbort = () => ctrl.abort();
  if (signal) {
    if (signal.aborted) ctrl.abort();
    else signal.addEventListener('abort', onExternalAbort, { once: true });
  }
  let text = '';
  let reasoning = '';
  let usage = null;

  const send = (payload) =>
    fetch(`${cfg.baseURL}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: ctrl.signal,
    });

  try {
    let res = await send(body);

    // 400 多半是某个"可选参数"供应商不认（stream_options / thinking / reasoning_effort）。
    // 去掉它们再试一次；只重试一次，不无限循环。
    if (res.status === 400) {
      const first = await res.text().catch(() => '');
      const retryBody = { ...body };
      delete retryBody.stream_options;
      for (const k of ['thinking', 'reasoning_effort', 'enable_thinking', 'thinking_budget']) delete retryBody[k];
      res = await send(retryBody);
      if (!res.ok) {
        const second = await res.text().catch(() => '');
        return fail(translateError(res.status, `${first} ${second}`.trim()), onChunk);
      }
    } else if (!res.ok) {
      const t = await res.text().catch(() => '');
      return fail(translateError(res.status, t), onChunk);
    }

    // 按 SSE 解析：一行一行读，遇到空行算一条事件结束。
    // CRLF / 半个事件跨 chunk 都交给 sseSplit()，不要在这里自己 split。
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    let apiError = '';

    const handleEvent = (ev) => {
      for (const line of ev.split('\n')) {
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (!data || data === '[DONE]') continue;
        let j;
        try {
          j = JSON.parse(data);
        } catch {
          continue;
        }
        if (j.error) {
          apiError =
            typeof j.error === 'string'
              ? j.error
              : j.error.message || JSON.stringify(j.error).slice(0, 200);
          return;
        }
        if (j.usage) {
          usage = j.usage;
          onChunk({ type: 'usage', usage });
        }
        const delta = j.choices?.[0]?.delta || {};
        // 思考过程：不同厂商字段名不一样，两个都认
        const think = delta.reasoning_content ?? delta.reasoning ?? null;
        if (typeof think === 'string' && think) {
          reasoning += think;
          onChunk({ type: 'reasoning', text: think });
        }
        const piece = delta.content;
        if (typeof piece === 'string' && piece) {
          text += piece;
          onChunk({ type: 'text', text: piece });
        }
      }
    };

    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const { events, rest } = sseSplit(buf);
      buf = rest;
      for (const ev of events) handleEvent(ev);
      if (apiError) {
        await reader.cancel().catch(() => {});
        break;
      }
    }
    if (!apiError && buf.trim()) handleEvent(buf);
    if (apiError) return fail(`模型返回错误：${apiError}`, onChunk, { reasoning, usage });

    if (!text.trim()) {
      return fail(reasoning.trim() ? '模型只输出了思考过程，没有给出回答，换个模型或把思考强度调低试试' : '模型返回了空内容', onChunk, { reasoning, usage });
    }
    onChunk({ type: 'done', usage });
    return { ok: true, text: text.trim(), reasoning: reasoning.trim(), usage };
  } catch (e) {
    if (signal?.aborted) return fail('请求已取消', onChunk, { reasoning, usage, cancelled: true });
    if (e.name === 'AbortError') return fail('模型响应超时（120 秒）', onChunk, { reasoning, usage });
    return fail(`连不上模型服务：${e.message}`, onChunk, { reasoning, usage });
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onExternalAbort);
  }
}

function fail(error, onChunk, extra = {}) {
  onChunk({ type: 'error', error });
  return { ok: false, error, ...extra };
}

function translateError(status, text) {
  if (status === 401) return 'API Key 不对或已过期';
  if (status === 402) return '账户余额不足';
  if (status === 429) return '请求太频繁或额度用完了，稍后再试';
  if (status === 404) return '接口地址或模型名不对（404）。地址一般要带 /v1，模型名要一字不差';
  if (status === 400) {
    // 常见的 400：模型不支持 thinking 参数
    if (/think|reason/i.test(text)) return '这个模型不支持当前思考强度设置，去设置里换一档或改成"不传"';
    return `请求被拒绝（400）：${text.slice(0, 160)}`;
  }
  return `模型接口返回 ${status}：${text.slice(0, 160)}`;
}

// ---------------------------------------------------------------- 连接测试

/**
 * 「测试连接」：发一条最小请求，只验证地址 / Key / 模型名能不能通。
 *
 * 为什么不复用 chatStream：流式 + 快照 + 审计任何一步出问题，
 * 都会让人分不清是网络、Key 还是模型名。这里只发 8 个 token 的固定问题，
 * 通了就说明基础链路没问题，报错也能精确落到 401 / 404 / 400。
 */
export async function testConnection(override = {}) {
  const cfg = llmConfig();
  const profile = PROFILES[override.provider] || cfg.profile;
  const rawBase = override.baseURL || cfg.baseURL || '';
  const checked = validateBaseURL(rawBase);
  if (!checked.ok) return { ok: false, error: checked.error };
  const baseURL = normalizeBaseURL(checked.url, profile);
  // 前端传了临时 Key 才算"用户主动填的"；没传就用已存 Key。
  const tempKey = typeof override.apiKey === 'string' && override.apiKey.trim() ? override.apiKey.trim() : null;
  const apiKey = tempKey ?? cfg.apiKey;
  const model = override.model || cfg.model;

  if (!baseURL) return { ok: false, error: '还没填接口地址' };
  if (!model) return { ok: false, error: '还没填模型名' };
  if (!apiKey && !profile.noKey) return { ok: false, error: '还没填 API Key' };
  // 用已存 Key 打一个和保存地址不同的地方 = 外带攻击。只允许临时 Key 试探新地址。
  if (!tempKey && normalizeBaseURL(cfg.baseURL, profile) !== baseURL) {
    return { ok: false, error: '接口地址与已保存地址不一致，请填写新的 API Key 再测试，或先保存配置' };
  }

  const headers = { 'content-type': 'application/json' };
  if (apiKey) headers.authorization = `Bearer ${apiKey}`;
  const started = Date.now();
  try {
    const res = await fetch(`${baseURL}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content: '只回复两个字：通了' }],
        max_tokens: 16,
        temperature: 0,
        stream: false,
      }),
      signal: AbortSignal.timeout(20000),
    });
    const ms = Date.now() - started;
    const raw = await res.text().catch(() => '');
    if (!res.ok) {
      return { ok: false, error: translateError(res.status, raw), status: res.status, baseURL, model, ms };
    }
    let reply = '';
    try {
      reply = JSON.parse(raw).choices?.[0]?.message?.content?.trim() || '';
    } catch {
      /* 有些网关返回非 JSON，能 200 就算通 */
    }
    return { ok: true, baseURL, model, ms, reply: reply.slice(0, 60) };
  } catch (e) {
    if (e.name === 'TimeoutError' || e.name === 'AbortError') {
      return { ok: false, error: '20 秒没响应，检查网络 / 代理 / 接口地址', baseURL, model };
    }
    return { ok: false, error: `连不上 ${baseURL}：${e.message}`, baseURL, model };
  }
}
