// 视频号登录态判定测试（2026-12-01 平台改版后）
//
// 改版实测：顶页 /platform 改成 light DOM（shadow 里只剩样式/模板），
// 未登录跳 /login.html 营销页 —— 营销正文里也有"内容管理/互动管理/数据中心"。
// 所以判据必须：先锚 URL（login.html / /login → need_login），
// 再要求顶页专属词"视频号ID + 关注者"同时出现才判 ok
// （已登录顶页的导航词藏在隐藏菜单里，innerText 读不到 —— 双 profile 实测）。
//
// 用 vm 把页面脚本跑在假 document / location 上，逐种页面形态钉死返回值。

import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { LOGIN_STATE } from '../src/collect/platforms/channels.mjs';

function runPage({ href, body = '' }) {
  const document = { body: { innerText: body } };
  return vm.runInNewContext(LOGIN_STATE, { document, location: { href } });
}

// 无头实测抓回来的未登录营销页正文（节选）：导航词齐全，但没有顶页专属词
const LANDING_BODY = '视频号助手 加热平台 机构管理 一站式服务，让创作更简单。 登录视频号助手 ' +
  '多人运营 可邀请设置20个运营者微信号，共同发表和管理视频号。 内容管理 发表和管理视频或直播推流 ' +
  '互动管理 管理评论和私信 数据中心 查看视频、直播和粉丝数据，获取和下载作品的详细数据。';

const HOME_BODY = '视频号助手 内容管理 互动管理 数据中心 视频号ID：sph_test 关注者2662 发表动态';

test('未登录营销页（/login.html）判 need_login，哪怕正文含导航词', () => {
  assert.equal(runPage({ href: 'https://channels.weixin.qq.com/login.html', body: LANDING_BODY }), 'need_login');
});

test('营销词齐全但 URL 还没跳转：判未渲染，不判 ok', () => {
  assert.equal(runPage({ href: 'https://channels.weixin.qq.com/', body: LANDING_BODY }), '');
});

test('/login 路径（带查询串）也判 need_login', () => {
  assert.equal(runPage({ href: 'https://channels.weixin.qq.com/login?from=home', body: '' }), 'need_login');
});

test('扫码页判 need_login', () => {
  assert.equal(runPage({ href: 'https://channels.weixin.qq.com/login.html', body: '请使用微信扫码登录' }), 'need_login');
});

test('已登录顶页（light DOM：导航词 + 视频号ID/关注者）判 ok', () => {
  assert.equal(runPage({ href: 'https://channels.weixin.qq.com/platform', body: HOME_BODY }), 'ok');
});

test('专属词只出现一个（还在加载/形态不全）：不判 ok，继续等', () => {
  assert.equal(runPage({
    href: 'https://channels.weixin.qq.com/platform',
    body: '内容管理 互动管理 关注者 128',
  }), '');
  assert.equal(runPage({
    href: 'https://channels.weixin.qq.com/platform',
    body: '视频号ID: sph_test 加载中',
  }), '');
});

test('顶页 URL 但正文还在加载：判未渲染', () => {
  assert.equal(runPage({ href: 'https://channels.weixin.qq.com/platform', body: '加载中' }), '');
});

test('顶页里出现扫码字样（会话过期弹码）判 need_login', () => {
  assert.equal(runPage({ href: 'https://channels.weixin.qq.com/platform', body: '扫码登录 请使用微信扫码' }), 'need_login');
});

test('导航词齐全但没有顶页专属词（营销形态）：不判 ok', () => {
  assert.equal(runPage({ href: 'https://channels.weixin.qq.com/platform', body: LANDING_BODY }), '');
});