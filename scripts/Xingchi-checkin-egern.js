// 星驰API 每日签到 — Egern 原生脚本（抓取 / schedule / generic 共用）
//
// 接口（2026-12-10 从站点 Dashboard 的 JS 核实）：
//   GET  https://xingchiapi.com/api/v1/user/checkin
//        返回 {enabled, claimed_today, amount, total_count, total_amount}
//   POST https://xingchiapi.com/api/v1/user/checkin
//        返回 {amount, status:{...}}，今日已签到时 reason=CHECKIN_ALREADY_CLAIMED
//   POST https://xingchiapi.com/api/v1/auth/refresh {refresh_token}
// 每天签到领 300 额度，按北京时间当天计算。
//
// 为什么不填邮箱密码：这个站登录开了 Turnstile 人机验证
// （公开配置 turnstile_enabled=true），脚本没法自动过验证登录。
// 改用抓取登录状态：模块带 MITM，你在 Safari 打开星驰 Dashboard
// 并保持登录，脚本自动存下 Authorization 和 refresh_token，
// 之后定时签到用存下的 token，过期先 refresh，
// refresh 也失效时通知你再打开一次 Dashboard 重新抓取。
// 也可以在模块参数里手动填 AuthToken / RefreshToken 作为兜底。
//
// 定时运行：签到成功 / 失败才通知，今日已签到静默；
// 手动运行（generic，无 ctx.cron）：任何结果都通知，方便测试。

const BASE = "https://xingchiapi.com";
const K_TOKEN = "xingchi_auth_token";
const K_REFRESH = "xingchi_refresh_token";
const K_EXPIRES = "xingchi_token_expires_at";
const K_NOTIFIED = "xingchi_last_notified";
const K_PENDING = "xingchi_pending_notify";
const K_CAPTURE_NOTIFIED = "xingchi_capture_notified";
const K_NEED_RECAPTURE = "xingchi_need_recapture";

function money(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return String(v);
  return String(n).replace(/(\.\d*?[1-9])0+$|\.0+$/, "$1");
}

function beijingDate() {
  return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

function inQuietHours() {
  // 北京时间 00:00-07:30 静默（用户 2026-12-11 定）：照常签到，通知存起来早上补发
  const d = new Date(Date.now() + 8 * 3600 * 1000);
  const mins = d.getUTCHours() * 60 + d.getUTCMinutes();
  return mins < 7 * 60 + 30;
}

function jwtExpiryMs(token) {
  try {
    const part = String(token).split(".")[1];
    if (!part) return 0;
    const b64 = part.replace(/-/g, "+").replace(/_/g, "/");
    const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
    const payload = JSON.parse(atob(padded));
    return payload && payload.exp ? Number(payload.exp) * 1000 : 0;
  } catch (e) {
    return 0;
  }
}

async function readJson(resp) {
  let text = "";
  try {
    text = await resp.text();
  } catch (e) {
    return null;
  }
  try {
    return JSON.parse(text);
  } catch (e) {
    return null;
  }
}

function storeGet(ctx, key) {
  try {
    return ctx.storage.get(key);
  } catch (e) {
    return null;
  }
}

function storeSet(ctx, key, value) {
  try {
    ctx.storage.set(key, String(value));
  } catch (e) {}
}

function saveTokens(ctx, accessToken, refreshToken, expiresIn) {
  if (accessToken) {
    storeSet(ctx, K_TOKEN, accessToken);
    const exp = expiresIn ? Date.now() + Number(expiresIn) * 1000 : jwtExpiryMs(accessToken);
    if (exp) storeSet(ctx, K_EXPIRES, exp);
  }
  if (refreshToken) storeSet(ctx, K_REFRESH, refreshToken);
}

function captureNotify(ctx) {
  const need = storeGet(ctx, K_NEED_RECAPTURE) === "1";
  const notified = storeGet(ctx, K_CAPTURE_NOTIFIED) === "1";
  if (!need && notified) return;
  storeSet(ctx, K_CAPTURE_NOTIFIED, "1");
  storeSet(ctx, K_NEED_RECAPTURE, "0");
  ctx.notify({
    title: "星驰API 每日签到",
    body: "已抓到登录状态，之后每天会自动签到。可以手动运行一次「星驰API 每日签到（手动）」确认。",
  });
}

// http_request：抓 Authorization 头
async function captureRequest(ctx) {
  try {
    const headers = ctx.request.headers;
    let auth = null;
    if (headers) {
      auth = typeof headers.get === "function"
        ? headers.get("Authorization")
        : headers.Authorization || headers.authorization;
    }
    if (auth && /^Bearer\s+/i.test(auth)) {
      const token = auth.replace(/^Bearer\s+/i, "").trim();
      if (token && token !== storeGet(ctx, K_TOKEN)) {
        saveTokens(ctx, token, null, null);
        captureNotify(ctx);
      }
    }
  } catch (e) {}
  // 不返回任何东西 = 原样放行
}

// http_response：抓登录 / 刷新返回的 access_token + refresh_token
async function captureResponse(ctx) {
  let text = "";
  try {
    text = await ctx.response.text();
    const json = JSON.parse(text);
    const data = json && json.code === 0 ? json.data : null;
    if (data && data.access_token) {
      saveTokens(ctx, data.access_token, data.refresh_token, data.expires_in);
      captureNotify(ctx);
    }
  } catch (e) {}
  // 读过 body 后把原文还回去，保证页面拿到完整响应
  if (text) return { body: text };
}

export default async function (ctx) {
  if (ctx.request && ctx.response) return captureResponse(ctx);
  if (ctx.request) return captureRequest(ctx);

  const env = ctx.env || {};
  const envToken = String(env.XINGCHI_AUTH_TOKEN || "").trim().replace(/^Bearer\s+/i, "");
  const envRefresh = String(env.XINGCHI_REFRESH_TOKEN || "").trim();
  const manual = !ctx.cron;
  // 定时运行随机延迟 0-8 分钟（Egern 脚本超时上限 600 秒）再签到，避免每天固定时间点被识别；手动运行不延迟。
  if (!manual) {
    const jitterMin = Math.floor(Math.random() * (8 + 1));
    console.log("[签到] 定时运行随机延迟 " + jitterMin + " 分钟");
    if (jitterMin > 0) await new Promise((r) => setTimeout(r, jitterMin * 60 * 1000));
  }

  function notify(title, body, dedupeKey) {
    if (!manual && inQuietHours()) {
      try { storeSet(ctx, K_PENDING, JSON.stringify({ title: title, body: body })); } catch (e) {}
      return;
    }
    if (!manual && dedupeKey) {
      const mark = beijingDate() + "|" + dedupeKey;
      if (storeGet(ctx, K_NOTIFIED) === mark) return;
      storeSet(ctx, K_NOTIFIED, mark);
    }
    ctx.notify({
      title: title,
      body: body,
      action: { type: "openUrl", url: BASE + "/dashboard" },
    });
  }

  // 早上那轮（08:05/08:10）先补发夜间存下的通知
  if (!manual && !inQuietHours()) {
    try {
      const pending = storeGet(ctx, K_PENDING);
      if (pending) {
        storeSet(ctx, K_PENDING, "");
        const p = JSON.parse(pending);
        if (p && p.title) notify(p.title, p.body || "");
      }
    } catch (e) {}
  }

  function fail(body, dedupeKey) {
    console.log("[星驰签到] " + body);
    notify("星驰API 每日签到失败", body, dedupeKey || ("fail:" + body));
  }

  function needRecapture(body) {
    storeSet(ctx, K_NEED_RECAPTURE, "1");
    fail(body + "。请在 Safari 打开星驰 Dashboard（保持登录）重新抓取登录状态，抓到后会通知你", "need-recapture");
  }

  async function refresh() {
    const rt = storeGet(ctx, K_REFRESH) || envRefresh;
    if (!rt) return null;
    const resp = await ctx.http.post(BASE + "/api/v1/auth/refresh", {
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: { refresh_token: rt },
      timeout: 15000,
    });
    const json = await readJson(resp);
    const data = json && json.code === 0 ? json.data : null;
    if (!data || !data.access_token) return null;
    saveTokens(ctx, data.access_token, data.refresh_token, data.expires_in);
    return data.access_token;
  }

  async function getToken() {
    const stored = storeGet(ctx, K_TOKEN);
    const expires = Number(storeGet(ctx, K_EXPIRES) || 0) || (stored ? jwtExpiryMs(stored) : 0);
    if (stored && (!expires || expires > Date.now() + 300000)) return stored;
    if (stored || envRefresh) {
      const refreshed = await refresh();
      if (refreshed) return refreshed;
    }
    if (envToken) return envToken;
    return stored || null;
  }

  async function api(path, method, token) {
    const opts = {
      headers: {
        Authorization: "Bearer " + token,
        Accept: "application/json",
        Referer: BASE + "/dashboard",
      },
      timeout: 15000,
    };
    const resp = method === "POST"
      ? await ctx.http.post(BASE + path, opts)
      : await ctx.http.get(BASE + path, opts);
    const json = await readJson(resp);
    return { status: resp.status, json: json, data: json && json.code === 0 ? json.data : null };
  }

  function totalText(s) {
    if (s && Number(s.total_count) > 0) {
      return "，累计签到 " + s.total_count + " 天共 " + money(s.total_amount) + " 额度";
    }
    return "";
  }

  try {
    let token = await getToken();
    if (!token) {
      needRecapture("还没抓到登录状态");
      return;
    }

    let st = await api("/api/v1/user/checkin", "GET", token);
    if (st.status === 401) {
      token = await refresh();
      if (!token) {
        needRecapture("登录状态已过期且自动续期失败");
        return;
      }
      st = await api("/api/v1/user/checkin", "GET", token);
    }
    if (!st.data) {
      const msg = (st.json && st.json.message) || ("HTTP " + st.status);
      fail("查询签到状态失败：" + msg);
      return;
    }

    const s = st.data;
    if (s.enabled === false) {
      console.log("[星驰签到] 签到暂时关闭");
      notify("星驰API 每日签到", "签到暂时关闭，今天领不了", "paused");
      return;
    }
    if (s.claimed_today) {
      const body = "今日已签到" + totalText(s);
      console.log("[星驰签到] " + body);
      if (manual) notify("星驰API 每日签到", body);
      return;
    }

    const r = await api("/api/v1/user/checkin", "POST", token);
    const already = r.status === 409 ||
      (r.json && (r.json.reason === "CHECKIN_ALREADY_CLAIMED" ||
        (r.json.data && r.json.data.reason === "CHECKIN_ALREADY_CLAIMED")));
    if (already) {
      const body = "今日已签到" + totalText(s);
      console.log("[星驰签到] " + body);
      if (manual) notify("星驰API 每日签到", body);
      return;
    }
    if (!r.data) {
      const msg = (r.json && r.json.message) || ("HTTP " + r.status);
      fail("签到提交失败：" + msg);
      return;
    }

    let extra = totalText(r.data.status || s);
    try {
      const me = await api("/api/v1/auth/me", "GET", token);
      const balance = me.data && (me.data.balance !== undefined ? me.data.balance
        : me.data.user && me.data.user.balance);
      if (balance !== undefined && balance !== null && Number.isFinite(Number(balance))) {
        extra += "，当前余额 $" + money(balance);
      }
    } catch (e) {}
    const body = "签到成功，已领取 +" + money(r.data.amount) + " 额度" + extra;
    console.log("[星驰签到] " + body);
    notify("星驰API 每日签到", body);
  } catch (e) {
    fail(String((e && e.message) || e));
  }
}
