// 夸克 Cookie / PikPak 刷新令牌抓取 — Egern 原生脚本
// 平时 http_request/http_response 静默抓取存本地，不通知、不打扰；
// 手动运行 generic 脚本才把存下的值通知出来，供复制到 Alist。
// 值只存在手机本地 ctx.storage，不上传任何地方。

const K_QUARK = "capture_quark_cookie";
const K_QUARK_AT = "capture_quark_at";
const K_PIKPAK = "capture_pikpak_refresh_token";
const K_PIKPAK_AT = "capture_pikpak_at";

function storeGet(ctx, key) {
  try { return ctx.storage.get(key); } catch (e) { return null; }
}
function storeSet(ctx, key, value) {
  try { ctx.storage.set(key, String(value)); } catch (e) {}
}
function headerGet(headers, name) {
  if (!headers) return null;
  if (typeof headers.get === "function") return headers.get(name);
  return headers[name] || headers[name.toLowerCase()] || null;
}
function findRefreshToken(obj, depth) {
  if (!obj || typeof obj !== "object" || depth > 4) return null;
  if (typeof obj.refresh_token === "string" && obj.refresh_token.length > 10) return obj.refresh_token;
  for (const k of Object.keys(obj)) {
    const v = findRefreshToken(obj[k], depth + 1);
    if (v) return v;
  }
  return null;
}

async function captureRequest(ctx) {
  try {
    const url = String(ctx.request.url || "");
    if (/quark\.cn/.test(url)) {
      const cookie = headerGet(ctx.request.headers, "Cookie");
      // 只存带登录态字段的完整 Cookie，避免存到游客的
      if (cookie && /__puus=|__kp=/.test(cookie) && cookie !== storeGet(ctx, K_QUARK)) {
        storeSet(ctx, K_QUARK, cookie);
        storeSet(ctx, K_QUARK_AT, new Date().toISOString());
      }
    }
  } catch (e) {}
}

async function captureResponse(ctx) {
  let text = "";
  try {
    text = await ctx.response.text();
    const json = JSON.parse(text);
    const token = findRefreshToken(json, 0);
    if (token && token !== storeGet(ctx, K_PIKPAK)) {
      storeSet(ctx, K_PIKPAK, token);
      storeSet(ctx, K_PIKPAK_AT, new Date().toISOString());
    }
  } catch (e) {}
  if (text) return { body: text };
}

export default async function (ctx) {
  if (ctx.request && ctx.response) return captureResponse(ctx);
  if (ctx.request) return captureRequest(ctx);

  // 手动运行：输出存下的值
  const which = String((ctx.env && ctx.env.CAPTURE_WHICH) || "all");
  const out = {};
  if (which === "quark" || which === "all") {
    out.quark_cookie = storeGet(ctx, K_QUARK) || "还没抓到。Safari 请求桌面网站打开 pan.quark.cn 登录刷新，或打开夸克 App 刷文件列表，再手动运行本脚本。";
    out.quark_captured_at = storeGet(ctx, K_QUARK_AT) || "";
  }
  if (which === "pikpak" || which === "all") {
    out.pikpak_refresh_token = storeGet(ctx, K_PIKPAK) || "还没抓到。Safari 打开 mypikpak.com 重新登录一次，再手动运行本脚本。";
    out.pikpak_captured_at = storeGet(ctx, K_PIKPAK_AT) || "";
  }
  return out;
}
