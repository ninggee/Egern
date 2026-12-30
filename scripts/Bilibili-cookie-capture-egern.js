// B站 Cookie 抓取 — Egern 原生脚本
// http_request 静默抓取带 SESSDATA 的完整 Cookie 存手机本地；
// 抓到新的会弹一条通知提醒（通知里不带 Cookie 本身）。
// 手动运行 generic「输出B站 Cookie」把存下的值输出，长按复制粘贴到 Rex 模块参数。
// 值只存在手机本地 ctx.storage，不上传任何地方。

const K_COOKIE = "capture_bilibili_cookie";
const K_AT = "capture_bilibili_at";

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

async function captureRequest(ctx) {
  try {
    const url = String(ctx.request.url || "");
    if (!/bilibili\.com/.test(url)) return;
    const cookie = headerGet(ctx.request.headers, "Cookie");
    // 只存带登录态 SESSDATA 的完整 Cookie，避免存到游客的
    if (cookie && /SESSDATA=/.test(cookie) && cookie !== storeGet(ctx, K_COOKIE)) {
      storeSet(ctx, K_COOKIE, cookie);
      storeSet(ctx, K_AT, new Date().toISOString());
      try {
        ctx.notification.post({
          title: "B站 Cookie 已抓取",
          body: "到 Egern 手动运行「输出B站 Cookie」，长按复制后粘贴到 Rex 模块参数。",
        });
      } catch (e) {}
    }
  } catch (e) {}
}

export default async function (ctx) {
  if (ctx.request) return captureRequest(ctx);

  // 手动运行：输出存下的值
  const cookie = storeGet(ctx, K_COOKIE);
  if (!cookie) {
    return {
      bilibili_cookie: "还没抓到。确认模块已开启、MITM 已开启且 CA 已信任，然后打开B站 App 随便刷一下，或 Safari 打开 bilibili.com 登录刷新，再手动运行本脚本。",
      captured_at: "",
    };
  }
  return {
    bilibili_cookie: cookie,
    captured_at: storeGet(ctx, K_AT) || "",
  };
}
