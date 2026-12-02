// 大模型解释层 —— 只做解释，绝不做计算
//
// 这是整个系统最重要的一条分界线：
//   数字全部由 src/metrics/ 算好，模型拿到的是一堆已成型的结论性数字；
//   模型的工作只有一个：把这些数字翻译成人话。
//
// 三条防幻觉规则：
//   1. 提示词里明确写"不许做任何算术"，并给模型已经算好的对比值
//   2. 缺失数据必须如实说"没采到"，不许猜、不许用 0 补
//   3. 只允许描述观察到的现象，不许下因果结论（"因为…所以…"要拦住）
//
// 成本控制：maxContextChars 限制喂进去的字符数，超了先丢细节保汇总。
// 失败降级：模型挂了不影响看板，只是没有那段解读文字。

import { config } from './config.mjs';
import { llmConfig, normalizeBaseURL } from './chat.mjs';

/** 组装给模型的上下文。所有数字都已是算好的结果 */
export function buildContext({ overview, trend, topPosts, platformStatus }) {
  const lines = [];

  lines.push(`【统计日期】${overview.day}`);

  // 三卡
  const c = overview.cards;
  lines.push('');
  lines.push('【核心指标】（以下数字已由程序算好，不要重新计算）');
  lines.push(`播放/阅读总量：${c.views.value == null ? '未采到' : c.views.value}`);
  if (c.views.gain != null) {
    lines.push(`较昨日变化：${c.views.gain > 0 ? '+' : ''}${c.views.gain}`);
  } else {
    lines.push('较昨日变化：无法计算（昨日没有数据）');
  }
  lines.push(`粉丝总数：${c.followers.value == null ? '未采到' : c.followers.value}`);
  if (c.followers.gain != null) {
    lines.push(`粉丝较昨日变化：${c.followers.gain > 0 ? '+' : ''}${c.followers.gain}`);
  }
  lines.push(`互动率：${c.rate.formatted}（互动量 ${overview.interactions ?? '未采到'}）`);

  // 平台占比
  if (overview.platforms.length) {
    lines.push('');
    lines.push('【各平台播放占比】');
    for (const p of overview.platforms) {
      lines.push(`- ${p.name}：${p.views ?? '未采到'} 播放，占比 ${p.shareText}`);
    }
  }

  // 缺失平台
  if (overview.missing.length) {
    lines.push('');
    lines.push('【本次没有采到数据的平台】');
    for (const m of overview.missing) {
      lines.push(`- ${m.name}${m.lastError ? `（${m.lastError}）` : ''}`);
    }
    lines.push('注意：以上平台的数据缺失，不是"零播放"。描述时不要把它们当成 0。');
  }

  // 趋势概览：只给首尾和峰值，不把 30 天全塞进去
  if (trend && trend.length >= 2) {
    const vals = trend.filter((d) => d.total != null);
    if (vals.length >= 2) {
      const first = vals[0];
      const last = vals[vals.length - 1];
      const peak = vals.reduce((a, b) => (b.total > a.total ? b : a));
      lines.push('');
      lines.push('【趋势概况】');
      lines.push(`统计区间：${first.day} 至 ${last.day}，共 ${vals.length} 天有数据`);
      lines.push(`区间首日总播放：${first.total}`);
      lines.push(`区间末日总播放：${last.total}`);
      lines.push(`区间峰值：${peak.total}（${peak.day}）`);
      lines.push('（区间内每日明细见下方作品排行，不要自行推算增长率）');
    }
  }

  // 作品排行：只给前 5，避免上下文过长
  if (topPosts && topPosts.length) {
    lines.push('');
    lines.push('【播放最高的作品】');
    for (const p of topPosts.slice(0, 5)) {
      lines.push(
        `- ${p.platform}《${p.title}》：播放 ${p.views ?? '未采到'}，赞 ${p.likes ?? '未采到'}，` +
          `评 ${p.comments ?? '未采到'}，互动率 ${p.rateText}`
      );
    }
  }

  // 平台健康度：这是运维信息，模型可以提但要克制
  if (platformStatus && platformStatus.length) {
    const bad = platformStatus.filter((p) => p.last_error);
    if (bad.length) {
      lines.push('');
      lines.push('【采集异常的平台】');
      for (const p of bad) lines.push(`- ${p.name}：${p.last_error}`);
    }
  }

  // 截断保护：优先保住前面的汇总，砍掉后面细节
  const max = config.llm?.maxContextChars || 3000;
  let text = lines.join('\n');
  if (text.length > max) {
    text = text.slice(0, max) + '\n（上下文已截断）';
  }
  return text;
}

/** 系统提示词。写死在这里，避免被上层随便改出幻觉 */
export const SYSTEM_PROMPT = `你是一个数据分析助手，帮内容创作者读懂自己的多平台数据。

严格的规则，必须遵守：

1. 你拿到的所有数字都是程序已经算好的最终结果。你不允许做任何加减乘除，不允许计算增长率、占比、平均值。需要对比时，直接引用我给你的对比值。

2. 如果没有某项数据，就说"没有采到"，绝不允许假设它是 0，也不允许推测大概是多少。

3. 只描述你看到的数字，不要编造原因。可以说"播放量比昨日高"，不可以说"因为内容质量提升所以播放量高"。你没有作品的完整内容，不知道平台推荐机制，任何因果解释都是编的。

4. 不要给建议清单。用户要的是"我的数据现在什么情况"，不是"你应该怎么做"。如果确实有明显异常（比如某平台连续没数据），可以指出事实，但不要展开成一二三四条建议。

5. 用大白话，不要用"赋能""抓手""闭环""底层逻辑"这类词。不要写"综上所述""总而言之"。

6. 长度控制在 150 字以内。宁可少说，不要说废话。

输出格式：直接给一段连贯的话，不要分点，不要加标题，不要用 Markdown。`;

/**
 * 调大模型。OpenAI 兼容格式，云端和本地 Ollama 都能用。
 *
 * @param {string} context buildContext 的结果
 * @param {object} [opts]
 * @returns {Promise<{ ok: true, text: string, usage?: object } | { ok: false, error: string }>}
 */
export async function explain(context, opts = {}) {
  const cfg = llmConfig();
  const apiKey = cfg.apiKey;

  // 本地 Ollama 不需要 key；云端没配 key 就直接告诉用户
  const isLocal = /127\.0\.0\.1|localhost/.test(cfg.baseURL || '');
  if (!isLocal && !apiKey && !cfg.profile.noKey) {
    return { ok: false, error: '还没配置大模型 API Key，去「设置」里填' };
  }
  if (!cfg.baseURL) {
    return { ok: false, error: '还没配置大模型接口地址，去「设置」里填' };
  }

  const baseURL = normalizeBaseURL(cfg.baseURL, cfg.profile);
  const model = opts.model || cfg.model;
  if (!model) return { ok: false, error: '还没选模型，去「设置」里选一个' };
  const timeout = opts.timeout || 30000;

  const body = {
    model,
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: context },
    ],
    temperature: 0.3,   // 低温度，减少自由发挥
    max_tokens: 400,
    stream: false,
  };

  const headers = { 'content-type': 'application/json' };
  if (apiKey) headers.authorization = `Bearer ${apiKey}`;

  try {
    const res = await fetch(`${baseURL}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeout),
    });

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      // 常见错误翻译成人话
      if (res.status === 401) return { ok: false, error: 'API Key 不对或已过期' };
      if (res.status === 402) return { ok: false, error: '账户余额不足' };
      if (res.status === 429) return { ok: false, error: '请求太频繁，稍后再试' };
      if (res.status === 404) return { ok: false, error: '接口地址或模型名不对（404）。地址一般要带 /v1，模型名要一字不差' };
      return { ok: false, error: `模型接口返回 ${res.status}：${text.slice(0, 120)}` };
    }

    const json = await res.json();
    const text = json.choices?.[0]?.message?.content?.trim();
    if (!text) return { ok: false, error: '模型返回了空内容' };

    return { ok: true, text, usage: json.usage };
  } catch (e) {
    if (e.name === 'TimeoutError' || e.name === 'AbortError') {
      return { ok: false, error: `模型响应超时（${timeout / 1000} 秒）` };
    }
    return { ok: false, error: `连不上模型服务：${e.message}` };
  }
}

/**
 * 校验模型输出是否守规矩。
 * 大模型偶尔会违反提示词自己算数或编原因，这里做最后一道拦截。
 * 不完美，但能挡住最明显的越界。
 *
 * @returns {{ ok: boolean, issues: string[] }}
 */
export function auditOutput(text) {
  const issues = [];
  if (!text || !text.trim()) {
    return { ok: false, issues: ['输出为空'] };
  }
  // 模型自己算了增长率
  if (/\d+(\.\d+)?\s*%/.test(text) && /增长|提升|下降|减少/.test(text)) {
    issues.push('疑似自行计算了百分比');
  }
  // 编造因果
  if (/因为.{0,20}所以|由于.{0,20}导致|说明.{0,15}起到了|证明/.test(text)) {
    issues.push('疑似编造因果关系');
  }
  // 建议清单
  if (/建议(你|您)?[:：]|第一[，,].{0,10}第二[，,]|^[1-9][.、]/m.test(text)) {
    issues.push('出现了建议清单');
  }
  // 超长
  if (text.length > 400) {
    issues.push('输出过长');
  }
  return { ok: issues.length === 0, issues };
}

/** 一次性：组装上下文 + 调模型 + 审计 */
export async function analyze({ overview, trend, topPosts, platformStatus }) {
  const context = buildContext({ overview, trend, topPosts, platformStatus });
  const r = await explain(context);
  if (!r.ok) return { ok: false, error: r.error, context };

  const audit = auditOutput(r.text);
  return {
    ok: true,
    text: r.text,
    context,
    audit,
    usage: r.usage,
    // 审计不过时也返回文本，但带上警告，由界面决定怎么显示
    warning: audit.ok ? null : `模型输出可能有偏差：${audit.issues.join('、')}`,
  };
}
