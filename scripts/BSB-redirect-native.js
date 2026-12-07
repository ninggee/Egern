// 空降助手（BilibiliSponsorBlock）重定向 — Egern 原生 http_request
// 原服务 bsbsb.top 已于 2026-12-04 停服（合规通知下架），把请求重定向到社区新镜像。
// 用 302 跳转（Egern 原生 ctx.respond），客户端跟随跳转到新镜像。
// 目标镜像（改这一行即可切换）：主用 bsb.prts.cc，备选 bsb.mugendaimewtype.com
const TARGET_HOST = "bsb.prts.cc";
const OLD_HOST_RE = /^https?:\/\/(?:www\.)?(bsbsb\.top|bsbsb\.cc|download\.bsbsb\.top)(?::\d+)?(\/.*)?$/;

export default async function (ctx) {
  const url = ctx.request.url || "";
  const m = url.match(OLD_HOST_RE);
  if (!m) return;
  const path = m[2] || "/";
  const newUrl = "https://" + TARGET_HOST + path;
  return ctx.respond({
    status: 302,
    headers: { "Location": newUrl },
    body: "",
  });
}
