// 四平台登录态判定 vs 未登录营销页 / 骨架屏
//
// 事故（2026-12-01，1.1.4 打包前隔离验证抓到）：
//   全新登录态跑采集，抖音 checkLogin 判成"已登录"并写 platforms.login_at，
//   随后 listPosts 报"抖音未登录"。逐 300ms 实测：manage 页未登录不跳 URL，
//   0~0.3s "加载中" → 0.6~1.2s 营销顶页（正文含"创作者中心/发布视频"等 ok 词、
//   登录浮层还没挂载）→ 1.2s 后浮层挂载才出现"扫码登录"。
//   waitFor 撞进 0.6~1.2s 窗口就误判。视频号同类病（营销页含"数据中心/发表"）另见 channels-login.test.mjs。
//
// 这里把四个适配器的页面脚本跑在假 document / location 上，
// 用实测抓回来的页面文案钉死：营销页 / 骨架期绝不判 ok。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { LOGIN_STATE as DOUYIN } from '../src/collect/platforms/douyin.mjs';
import { LOGIN_STATE as WECHAT } from '../src/collect/platforms/wechat.mjs';
import { LOGIN_STATE as XHS } from '../src/collect/platforms/xhs.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function runPage(script, { href, body = '' }) {
  const document = { body: { innerText: body }, querySelector: () => null };
  return vm.runInNewContext(script, { document, location: { href } });
}

// ---------------------------------------------------------------- 抖音

// 实测 600ms 时刻的营销顶页：ok 词已在正文里，登录浮层还没挂载
const DY_MARKETING = '抖音创作者的一站式创作与服务平台 AI 赋能创作者 高效创作投稿及运营 ' +
  'AI 工坊 把好想法变成好玩法 创作者中心 发布视频 认识同好';

test('抖音：营销顶页（登录浮层未挂载）判 need_login，不判 ok', () => {
  assert.equal(runPage(DOUYIN, { href: 'https://creator.douyin.com/creator-micro/content/manage', body: DY_MARKETING }), 'need_login');
});

test('抖音：登录浮层挂载后（扫码词）判 need_login', () => {
  assert.equal(runPage(DOUYIN, { href: 'https://creator.douyin.com/creator-micro/content/manage', body: DY_MARKETING + ' 我是创作者 我是MCN机构 扫码登录 如何扫码 验证码登录' }), 'need_login');
});

test('抖音：真登录态（后台导航词、无营销词）判 ok', () => {
  assert.equal(runPage(DOUYIN, { href: 'https://creator.douyin.com/creator-micro/content/manage', body: '数据总览 作品管理 发布视频 互动管理 昵称' }), 'ok');
});

test('抖音：加载中判未渲染', () => {
  assert.equal(runPage(DOUYIN, { href: 'https://creator.douyin.com/creator-micro/content/manage', body: '加载中...' }), '');
});

test('抖音：passport / login URL 判 need_login', () => {
  assert.equal(runPage(DOUYIN, { href: 'https://creator.douyin.com/passport/web/login/', body: '' }), 'need_login');
});

test('抖音：checkLogin 判 ok 后必须等 1.5s 复核（防骨架期误判）', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/collect/platforms/douyin.mjs'), 'utf8');
  const start = src.indexOf('async checkLogin(');
  assert.notEqual(start, -1);
  const body = src.slice(start, src.indexOf('async listPosts(', start));
  const okIdx = body.indexOf("if (state === 'ok')");
  const recheckIdx = body.indexOf('sleep(1500)');
  const againIdx = body.indexOf("again !== 'ok'");
  const returnOkIdx = body.indexOf('return { ok: true }');
  assert.ok(okIdx > -1 && recheckIdx > okIdx && againIdx > recheckIdx && returnOkIdx > againIdx,
    'checkLogin 里 ok 必须先复核再返回：sleep(1500) → 二次 eval → again !== ok 则拒认');
});

// ---------------------------------------------------------------- 公众号

const WX_MARKETING = '微信公众平台 立即注册 简体中文 账号分类 服务号 公众号 小程序 企业微信 ' +
  '为媒体和个人提供一种新的信息传播方式 关于腾讯 服务协议 规则中心';

test('公众号：未登录首页（账号登录词）判 need_login', () => {
  assert.equal(runPage(WECHAT, { href: 'https://mp.weixin.qq.com/', body: WX_MARKETING + ' 使用账号登录 登录 微信扫一扫，选择公众平台账号登录' }), 'need_login');
});

test('公众号：营销文案不带登录词、URL 也不是 cgi-bin：不判 ok', () => {
  assert.equal(runPage(WECHAT, { href: 'https://mp.weixin.qq.com/', body: WX_MARKETING }), '');
});

test('公众号：cgi-bin + token 判 ok', () => {
  assert.equal(runPage(WECHAT, { href: 'https://mp.weixin.qq.com/cgi-bin/home?t=home/index&lang=zh_CN&token=123456', body: '首页 草稿箱 发表' }), 'ok');
});

// ---------------------------------------------------------------- 小红书

test('小红书：401 跳 login URL 判 need_login', () => {
  assert.equal(runPage(XHS, { href: 'https://creator.xiaohongshu.com/login?source=&redirectReason=401', body: '创作服务平台 短信登录 发送验证码 登 录' }), 'need_login');
});

test('小红书：登录后的笔记管理页判 ok', () => {
  assert.equal(runPage(XHS, { href: 'https://creator.xiaohongshu.com/new/note-manager', body: '笔记管理 数据中心 发布笔记' }), 'ok');
});

test('小红书：营销文案（数据分析≠数据中心）不判 ok', () => {
  assert.equal(runPage(XHS, { href: 'https://creator.xiaohongshu.com/new/note-manager', body: '创作服务平台 创作百科 加入我们 解锁创作者专属功能 让创作发布、数据分析、商业变现更高效' }), '');
});