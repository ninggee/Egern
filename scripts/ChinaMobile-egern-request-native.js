// 中国移动去广告 — Egern 原生 http_request（弹窗 / 开屏拦截）
// 对匹配的请求直接返回空 JSON，阻止弹窗、Toast 与开屏广告加载。
// 与 ChinaMobile-egern-native.js（http_response）配合使用，
// 组成完整的原生模块，替代 Surge 兼容版模块。
export default async function (ctx) {
  return ctx.respond({
    status: 200,
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
}
