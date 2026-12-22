// OpenMinds 每日领取 — Egern 原生脚本（抓取 / schedule / generic 共用）
//
// 接口（2026-12-22 从站点 /claim/ 页面内联 JS 核实）：
//   GET  https://openminds.one/claim/api/status
//        返回 {enabled, claimed_today, available, target_usd, balance,
//              claimed_amount, rewards:{count,usd}, ...}（无 code/data 包装）
//   POST https://openminds.one/claim/api/daily    领取每日额度，返回 {amount}
//   POST https://openminds.one/claim/api/rewards  领取邀请奖励，返回 {amount}
//   POST https://openminds.one/api/v1/auth/refresh {refresh_token}
// 机制是补满：每天把余额补到 target_usd（当前 $200，达标可升档），
// 北京时间 0 点刷新，不累积。鉴权 Authorization: Bearer <auth_token>。
//
// 为什么不填邮箱密码：登录开了 Turnstile 人机验证，脚本没法自动登录。
// 改用抓取登录状态：模块带 MITM，你在 Safari 打开 openminds.one
// 并保持登录，脚本自动存下 Authorization 和 refresh_token，
// 之后定时领取用存下的 token，过期先 refresh，
// refresh 也失效时通知你再打开一次站点重新抓取。
// 也可以在模块参数里手动填 AuthToken / RefreshToken 作为兜底。
//
// 定时运行：领取成功 / 失败才通知，今日已领静默；
// 手动运行（generic，无 ctx.cron）：任何结果都通知，方便测试。

const BASE = "https://openminds.one";
const K_TOKEN = "openminds_auth_token";
const K_REFRESH = "openminds_refresh_token";
const K_EXPIRES = "openminds_token_expires_at";
const K_NOTIFIED = "openminds_last_notified";
const K_PENDING = "openminds_pending_notify";
const K_CAPTURE_NOTIFIED = "openminds_capture_notified";
const K_NEED_RECAPTURE = "openminds_need_recapture";

function money(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return String(v);
  return String(n).replace(/(\.\d*?[1-9])0+$|\.0+$/, "$1");
}

function beijingDate() {
  return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

function inQuietHours() {
  // 北京时间 00:00-07:30 静默（用户 2026-12-11 定）：照常领取，通知存起来早上补发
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
    title: "OpenMinds 每日领取",
    body: "已抓到登录状态，之后每天会自动领取。可以手动运行一次「OpenMinds 每日领取（手动）」确认。",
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
  const envToken = String(env.OPENMINDS_AUTH_TOKEN || "").trim().replace(/^Bearer\s+/i, "");
  const envRefresh = String(env.OPENMINDS_REFRESH_TOKEN || "").trim();
  const manual = !ctx.cron;
  // 定时运行随机延迟 0-8 分钟（Egern 脚本超时上限 600 秒）再领取，避免每天固定时间点被识别；手动运行不延迟。
  if (!manual) {
    const jitterMin = Math.floor(Math.random() * (8 + 1));
    console.log("[领取] 定时运行随机延迟 " + jitterMin + " 分钟");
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
    console.log("[OpenMinds领取] " + body);
    notify("OpenMinds 每日领取失败", body, dedupeKey || ("fail:" + body));
  }

  function needRecapture(body) {
    storeSet(ctx, K_NEED_RECAPTURE, "1");
    fail(body + "。请在 Safari 打开OpenMinds Dashboard（保持登录）重新抓取登录状态，抓到后会通知你", "need-recapture");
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
        Referer: BASE + "/claim/",
      },
      timeout: 15000,
    };
    const resp = method === "POST"
      ? await ctx.http.post(BASE + path, opts)
      : await ctx.http.get(BASE + path, opts);
    const json = await readJson(resp);
    // /claim/api/* 返回裸 JSON（错误时 {error}）；/api/v1/* 是 {code,data} 包装
    const data = json && json.code === 0 ? json.data
      : (json && !json.error && resp.status >= 200 && resp.status < 300 ? json : null);
    return { status: resp.status, json: json, data: data };
  }

  function totalText(s) {
    if (s && s.target_usd != null) {
      return "，每日额度 $" + money(s.target_usd) +
        (s.balance != null ? "，当前余额 $" + money(s.balance) : "");
    }
    return "";
  }

  try {
    let token = await getToken();
    if (!token) {
      needRecapture("还没抓到登录状态");
      return;
    }

    let st = await api("/claim/api/status", "GET", token);
    if (st.status === 401) {
      token = await refresh();
      if (!token) {
        needRecapture("登录状态已过期且自动续期失败");
        return;
      }
      st = await api("/claim/api/status", "GET", token);
    }
    if (!st.data) {
      const msg = (st.json && (st.json.error || st.json.message)) || ("HTTP " + st.status);
      fail("查询领取状态失败：" + msg);
      return;
    }

    const s = st.data;
    if (s.enabled === false) {
      console.log("[OpenMinds领取] 每日领取暂停中");
      notify("OpenMinds 每日领取", "每日领取暂停中，今天领不了", "paused");
      return;
    }
    if (s.claimed_today) {
      const body = "今日已领取" + totalText(s);
      console.log("[OpenMinds领取] " + body);
      if (manual) notify("OpenMinds 每日领取", body);
      return;
    }

    if (s.available != null && Number(s.available) < 0.01) {
      const body = "余额已满，今天不用领" + totalText(s);
      console.log("[OpenMinds领取] " + body);
      if (manual) notify("OpenMinds 每日领取", body);
      return;
    }

    const r = await api("/claim/api/daily", "POST", token);
    const already = r.status === 409 ||
      (r.json && /已领|already/i.test(String(r.json.error || r.json.message || "")));
    if (already) {
      const body = "今日已领取" + totalText(s);
      console.log("[OpenMinds领取] " + body);
      if (manual) notify("OpenMinds 每日领取", body);
      return;
    }
    if (!r.data) {
      const msg = (r.json && (r.json.error || r.json.message)) || ("HTTP " + r.status);
      fail("领取提交失败：" + msg);
      return;
    }

    let extra = totalText(s);
    // 顺带领邀请奖励（有待领时）
    try {
      if (s.rewards && Number(s.rewards.count) > 0) {
        const rw = await api("/claim/api/rewards", "POST", token);
        if (rw.data && rw.data.amount != null) {
          extra += "，邀请奖励到账 $" + money(rw.data.amount);
        }
      }
    } catch (e) {}
    try {
      const me = await api("/api/v1/auth/me", "GET", token);
      const balance = me.data && (me.data.balance !== undefined ? me.data.balance
        : me.data.user && me.data.user.balance);
      if (balance !== undefined && balance !== null && Number.isFinite(Number(balance))) {
        extra += "，当前余额 $" + money(balance);
      }
    } catch (e) {}
    const body = "领取成功，补满到账 $" + money(r.data.amount) + extra;
    console.log("[OpenMinds领取] " + body);
    notify("OpenMinds 每日领取", body);
  } catch (e) {
    fail(String((e && e.message) || e));
  }
}
