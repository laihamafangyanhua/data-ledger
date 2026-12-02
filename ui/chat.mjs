// 对话面板 —— 类似豆包的聊天界面
//
// 职责：
//   · 渲染消息流（用户气泡 / 助手气泡 / 思考过程折叠块）
//   · 模型选择、思考强度选择（随时切，不用去设置页）
//   · 用 fetch + ReadableStream 读 SSE，边收边画
//   · 维护多轮历史，发给后端
//
// 铁律（和后端一致）：数字是后端算的，这里只负责把文字画出来。
// 这里不做任何"看起来像在算"的事，连百分比格式化都不做。

import { nameOf } from './shared.mjs';
import { refreshLineField } from './linefield.mjs';

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const EFFORT_LABEL = { off: '不思考', low: '低', medium: '中', high: '高' };
const EFFORT_ORDER = ['off', 'low', 'medium', 'high'];

/**
 * @param {object} deps
 * @param {Function} deps.esc
 * @param {Function} deps.getState   () => { platform, account, accountLabel, from, to, days, rangeText, chatMode, llm }
 * @param {Function} deps.ensureSettings  () => Promise<llmConfig | null>
 * @param {Function} deps.onNeedSettings  () => void
 * @param {Function} [deps.onError]       (message) => void
 * @param {Function} [deps.onChatMode]    (mode: 'docked' | 'wide' | 'hidden') => void
 */
export function createChat(deps) {
  const { getState, ensureSettings, onNeedSettings } = deps;

  /** @type {Array<{role:'user'|'assistant', content:string}>} */
  const history = [];
  /** @type {Array<{id:string, role:'user'|'assistant', content:string, reasoning?:string, pending?:boolean, error?:string}>} */
  const messages = [];
  let mounted = null;
  let streaming = false;
  let abort = null;
  let llmCfg = null;
  let model = '';
  let effort = 'medium';
  let models = [];
  let uid = 0;
  // 输入框草稿存在模块级：整页重绘时 #chat 容器是新建的，旧 textarea 已不在 DOM 里，
  // 只在 render 前从旧节点捞值会捞到空。输入时实时记下来，重绘后恢复。
  let draft = '';

  // ---------------------------------------------------------------- 快捷问题

  const SUGGESTIONS = [
    '这周哪个平台涨得最好？',
    '最近有没有哪篇作品数据异常？',
    '我在这个平台最近 30 天表现怎么样？',
    '粉丝和上期比变化大吗？',
  ];

  // ---------------------------------------------------------------- 渲染

  function bubble(m) {
    const id = `msg-${m.id}`;
    if (m.role === 'user') {
      return `<div class="msg user" id="${id}"><div class="bubble">${esc(m.content)}</div></div>`;
    }
    const think =
      m.reasoning
        ? `<details class="think" ${m.pending ? 'open' : ''}>
            <summary>思考过程${m.pending ? '…' : ''}</summary>
            <div class="think-body">${esc(m.reasoning)}</div>
          </details>`
        : '';
    const body = m.error
      ? `<div class="bubble error">${esc(m.error)}</div>`
      : `<div class="bubble">${esc(m.content)}${m.pending ? '<span class="caret"></span>' : ''}</div>`;
    const foot = !m.pending && !m.error && m.usage ? `<div class="msg-foot">${esc(`${m.usage.total_tokens ?? '–'} tokens`)}</div>` : '';
    return `<div class="msg assistant" id="${id}">
      <div class="avatar"><img src="/ui/assets/logo.jpg" alt="" width="28" height="28"></div>
      <div class="msg-body">${think}${body}${foot}</div>
    </div>`;
  }

  function render() {
    if (!mounted) return;
    const st = getState();
    // 范围提示：平台 · 账号 · 区间（有什么写什么）
    const parts = [];
    parts.push(st.platform ? `正在看：${nameOf(st.platform)}` : '范围：全部平台');
    if (st.accountLabel) parts.push(st.accountLabel);
    if (st.rangeText) parts.push(st.rangeText);
    else if (st.days) parts.push(`近 ${st.days} 天`);
    const scope = parts.join(' · ');
    const cfg = llmCfg;
    const wide = st.chatMode === 'wide';

    // 整页重绘（30 秒自动刷新 / 登录轮询 / 切标签）会重建 textarea。
    // 草稿存在模块级 draft 里，这里恢复；焦点只在同一容器内重绘时恢复。
    const prevText = mounted.querySelector('#chat-text');
    const wasFocused = !!prevText && document.activeElement === prevText;
    if (prevText && prevText.value) draft = prevText.value;

    const empty =
      messages.length === 0
        ? `<div class="chat-empty">
            <img class="chat-empty-logo" src="/ui/assets/logo.jpg" alt="" width="72" height="72">
            <div class="chat-empty-title">问问我你的数据</div>
            <p class="muted">我拿到的是程序算好的数字，负责解释、对比、找异常，不会自己算、不会编。</p>
            <div class="suggest">${SUGGESTIONS.map((s) => `<button class="suggest-btn" data-suggest="${esc(s)}">${esc(s)}</button>`).join('')}</div>
          </div>`
        : '';

    mounted.innerHTML = `
      <div class="chat-head">
        <img class="chat-logo" src="/ui/assets/logo.jpg" alt="" width="26" height="26">
        <div class="chat-title">分析助手</div>
        <div class="chat-scope" title="回答会以这个范围为主">${esc(scope)}</div>
        <button class="btn icon sm" id="chat-wide" title="${wide ? '缩回侧栏' : '放大对话'}" aria-label="${wide ? '缩回侧栏' : '放大对话'}">${wide ? '⤡' : '⤢'}</button>
        <button class="btn icon sm" id="chat-close" title="收起对话" aria-label="收起对话">×</button>
      </div>
      <div class="chat-tools">
        <label class="tool">
          <span>模型</span>
          <select id="chat-model">
            ${(models.length ? models : cfg?.profile?.models || [cfg?.model].filter(Boolean))
              .map((m) => `<option value="${esc(m)}" ${m === model ? 'selected' : ''}>${esc(shortModel(m))}</option>`)
              .join('')}
          </select>
        </label>
        <label class="tool">
          <span>思考</span>
          <select id="chat-effort">
            ${EFFORT_ORDER.map((e) => `<option value="${e}" ${e === effort ? 'selected' : ''}>${EFFORT_LABEL[e]}</option>`).join('')}
          </select>
        </label>
      </div>
      ${
        cfg && !cfg.configured
          ? `<div class="chat-warn">还没配好大模型。<button class="linkbtn" id="chat-go-settings">去设置</button></div>`
          : ''
      }
      <div class="chat-scroll" id="chat-scroll">
        ${empty}
        ${messages.map(bubble).join('')}
      </div>
      <form class="chat-input" id="chat-form">
        <textarea id="chat-text" rows="1" placeholder="${streaming ? '等它说完…' : '问问这周的数据，比如：哪篇最好？'}" ${streaming ? 'disabled' : ''}></textarea>
        <button class="send" type="submit" ${streaming ? 'disabled' : ''} title="发送" aria-label="发送">↑</button>
        ${
          streaming
            ? `<button class="btn sm ghost" type="button" id="chat-stop" title="停止生成">停止</button>`
            : ''
        }
      </form>
    `;

    bind();
    // 对话面板重绘会重建发送按钮，线场动效要重新挂一次
    refreshLineField();
    if (draft && !streaming) {
      const ta = $('#chat-text');
      if (ta) {
        ta.value = draft;
        if (wasFocused) {
          ta.focus();
          ta.setSelectionRange(draft.length, draft.length);
        }
      }
    }
    scrollBottom();
  }

  function shortModel(m) {
    // 把 "doubao-seed-1-6-thinking-250715" 这种截短一点，下拉框放不下
    return m.length > 28 ? m.slice(0, 26) + '…' : m;
  }

  function bind() {
    $('#chat-close')?.addEventListener('click', () => {
      deps.onChatMode?.('hidden');
    });
    $('#chat-wide')?.addEventListener('click', () => {
      const cur = getState().chatMode || 'docked';
      deps.onChatMode?.(cur === 'wide' ? 'docked' : 'wide');
    });
    $('#chat-go-settings')?.addEventListener('click', () => onNeedSettings?.());
    $('#chat-model')?.addEventListener('change', (e) => {
      model = e.target.value;
    });
    $('#chat-effort')?.addEventListener('change', (e) => {
      effort = e.target.value;
    });
    $('#chat-stop')?.addEventListener('click', () => abort?.abort());
    $$('[data-suggest]').forEach((b) =>
      b.addEventListener('click', () => send(b.dataset.suggest))
    );
    const ta = $('#chat-text');
    if (ta) {
      ta.addEventListener('input', () => {
        draft = ta.value;
        ta.style.height = 'auto';
        ta.style.height = Math.min(ta.scrollHeight, 160) + 'px';
      });
      ta.addEventListener('keydown', (e) => {
        // Enter 发送，Shift+Enter 换行 —— 和所有聊天软件一致
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
          e.preventDefault();
          $('#chat-form')?.requestSubmit();
        }
      });
    }
    $('#chat-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const text = ta?.value?.trim();
      if (!text) return;
      ta.value = '';
      draft = '';
      ta.style.height = 'auto';
      send(text);
    });
  }

  function scrollBottom() {
    const el = $('#chat-scroll');
    if (el) el.scrollTop = el.scrollHeight;
  }

  function $(s) {
    return mounted?.querySelector(s);
  }
  function $$(s) {
    return [...(mounted?.querySelectorAll(s) || [])];
  }

  // ---------------------------------------------------------------- 发送

  async function send(text) {
    if (streaming) return;
    // 同步置位，堵住 await 之前的双击窗口（TOCTOU）：
    // 原来 streaming=true 在 await ensureSettings() 之后，连点会发两轮 SSE，
    // abort 被后者覆盖、历史写两遍。
    streaming = true;
    // 配置可能在设置页刚改过（设置页不挂 chat，进来时 llmCfg 不会被刷新）。
    // 每次发送前都重新读一次最新配置，别拿旧缓存把用户踢到设置页。
    try {
      llmCfg = await ensureSettings();
      if (llmCfg && !llmCfg.configured) {
        // 再兜一次：直接打 /api/llm-config 核实，避免 SETTINGS 本地对象陈旧
        try {
          const fresh = await fetch('/api/llm-config').then((r) => (r.ok ? r.json() : null));
          if (fresh && fresh.configured) {
            llmCfg = { ...fresh, profile: llmCfg?.profile || { models: [] } };
          } else if (fresh) {
            llmCfg = { ...llmCfg, ...fresh, profile: llmCfg?.profile || { models: [] } };
          }
        } catch {
          /* 核实失败就按本地判断走 */
        }
      }
    } catch {
      streaming = false;
      deps.onError?.('读配置失败，请重试');
      return;
    }
    if (llmCfg && !llmCfg.configured) {
      streaming = false; // 没发出去，别把发送按钮永久锁住
      onNeedSettings?.();
      return;
    }
    const st = getState();

    const userMsg = { id: ++uid, role: 'user', content: text };
    const aiMsg = { id: ++uid, role: 'assistant', content: '', reasoning: '', pending: true };
    messages.push(userMsg, aiMsg);
    streaming = true;
    render();

    abort = new AbortController();
    const started = Date.now();
    try {
      const r = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        signal: abort.signal,
        body: JSON.stringify({
          message: text,
          history: history.slice(-12),
          // 新接口走 from/to/account；days 留着兼容旧后端
          days: st.days,
          from: st.from,
          to: st.to,
          platform: st.platform,
          account: st.account || null,
          model,
          effort,
        }),
      });
      if (!r.ok) {
        const j = await r.json().catch(() => ({}));
        throw new Error(j.error || `请求失败 ${r.status}`);
      }

      // 读 SSE
      const reader = r.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      let lastPaint = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        // CRLF 也要认：只归一 \r\n，落单的 \r 留到下一块拼上再处理
        const norm = buf.replace(/\r\n/g, '\n');
        const events = norm.split('\n\n');
        buf = events.pop() ?? '';
        for (const ev of events) {
          for (const line of ev.split('\n')) {
            if (!line.startsWith('data:')) continue;
            let j;
            try {
              j = JSON.parse(line.slice(5).trim());
            } catch {
              continue;
            }
            if (j.type === 'text') aiMsg.content += j.text;
            else if (j.type === 'reasoning') aiMsg.reasoning += j.text;
            else if (j.type === 'usage') aiMsg.usage = j.usage;
            else if (j.type === 'error') aiMsg.error = j.error;
            else if (j.type === 'end') {
              if (!j.ok && !aiMsg.error) aiMsg.error = j.error || '生成失败';
            }
          }
        }
        // 节流重绘：每 80ms 一次，不然每个 token 都 innerHTML 会卡
        const now = Date.now();
        if (now - lastPaint > 80) {
          lastPaint = now;
          patchStreaming(aiMsg);
        }
      }
    } catch (e) {
      if (e.name === 'AbortError') {
        aiMsg.error = aiMsg.content ? null : '已停止';
      } else {
        aiMsg.error = `连不上：${e.message}`;
      }
    } finally {
      aiMsg.pending = false;
      if (!aiMsg.content && !aiMsg.error) aiMsg.error = '模型没有返回内容';
      streaming = false;
      abort = null;
      // 只有成功回答才进历史，错误的不进
      if (!aiMsg.error) {
        history.push({ role: 'user', content: text });
        history.push({ role: 'assistant', content: aiMsg.content });
      }
      render();
    }
  }

  /** 流式过程中只更新最后一个气泡，不重建整个面板（否则输入框会失焦） */
  function patchStreaming(aiMsg) {
    const el = $(`#msg-${aiMsg.id}`);
    if (!el) {
      render();
      return;
    }
    const body = el.querySelector('.msg-body');
    if (!body) return;
    const think = aiMsg.reasoning
      ? `<details class="think" open><summary>思考过程…</summary><div class="think-body">${esc(aiMsg.reasoning)}</div></details>`
      : '';
    body.innerHTML = `${think}<div class="bubble">${esc(aiMsg.content) || '<span class="dots">…</span>'}<span class="caret"></span></div>`;
    scrollBottom();
  }

  // ---------------------------------------------------------------- 挂载

  async function mount(el) {
    mounted = el;
    if (!llmCfg) llmCfg = await ensureSettings();
    if (llmCfg) {
      if (!model) model = llmCfg.model || '';
      if (effort === 'medium' && llmCfg.effort) effort = llmCfg.effort;
      // 拉一次远端模型列表，拉不到就用预置
      if (!models.length) {
        fetch('/api/models')
          .then((r) => r.json())
          .then((j) => {
            if (Array.isArray(j.models) && j.models.length) {
              models = j.models;
              if (!models.includes(model)) model = models[0];
              if (mounted && !streaming) render();
            }
          })
          .catch(() => {});
      }
    }
    render();
  }

  /** 外部切换平台/窗口时刷新范围提示 */
  function refresh() {
    if (mounted && !streaming) render();
  }

  /**
   * 配置在设置页改过后主动调用：丢掉旧缓存重新读。
   * 设置页和对话页互斥（设置页不挂 chat），不主动调用就会一直用旧对象。
   */
  async function refreshConfig() {
    llmCfg = await ensureSettings();
    try {
      const fresh = await fetch('/api/llm-config').then((r) => (r.ok ? r.json() : null));
      if (fresh) llmCfg = { ...(llmCfg || {}), ...fresh, profile: llmCfg?.profile || { models: [] } };
    } catch {
      /* 用 ensureSettings 的结果也够 */
    }
    if (llmCfg) {
      if (!model || !llmCfg.model) model = llmCfg.model || '';
      if (llmCfg.effort) effort = llmCfg.effort;
    }
    // 模型列表也重新拉，设置页可能换了供应商
    models = [];
    if (mounted && !streaming) {
      render();
      fetch('/api/models')
        .then((r) => r.json())
        .then((j) => {
          if (Array.isArray(j.models) && j.models.length) {
            models = j.models;
            if (!models.includes(model)) model = models[0];
            if (mounted && !streaming) render();
          }
        })
        .catch(() => {});
    }
  }

  function unmount() {
    mounted = null;
    abort?.abort();
  }

  return { mount, refresh, unmount, send, refreshConfig };
}
