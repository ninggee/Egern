// KeyRuo（KEY RUO）每日签到兑换 — Egern 原生脚本（抓取 / schedule / generic 共用）
//
// 这个站站内签到没开启（2026-12-10 实测 enabled=false），签到只能在
// TG 机器人 @keyruobot 点按钮领兑换码。全自动分工：
//   VPS userbot（Telethon）每天点按钮领码，存好后经 Cloudflare Tunnel
//   在 https://keyruo.ninggee.cc.cd/code 提供（Header X-Secret 鉴权）；
//   本脚本定时取码，用抓到的网站登录状态调兑换接口：
//   POST https://keyruo.com/api/v1/redeem {code}  Authorization: Bearer <token>
// 网站只能 Linux DO 登录、绑不了邮箱，所以登录状态靠 MITM 抓取：
// Safari 打开 keyruo.com/dashboard 保持登录即可，过期先 refresh，
// refresh 也失效时通知你再打开一次 Dashboard 重新抓取。
// 模块参数 Secret 填 VPS 上 config.json 里生成的 secret（只存手机本地）。
//
// 定时运行：兑换成功 / 失败才通知，今日已兑换静默；
// 手动运行（generic，无 ctx.cron）：任何结果都通知，方便测试。

const BASE = "https://keyruo.com";
const K_TOKEN = "keyruo_auth_token";
const K_REFRESH = "keyruo_refresh_token";
const K_EXPIRES = "keyruo_token_expires_at";
const K_NOTIFIED = "keyruo_last_notified";
const K_PENDING = "keyruo_pending_notify";
const K_REDEEMED_DATE = "keyruo_redeemed_date";
const CODE_URL = "https://keyruo.ninggee.cc.cd/code";
const ACK_URL = "https://keyruo.ninggee.cc.cd/ack";
const K_CAPTURE_NOTIFIED = "keyruo_capture_notified";
const K_NEED_RECAPTURE = "keyruo_need_recapture";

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
    title: "KeyRuo 每日签到",
    body: "已抓到登录状态，之后每天会自动签到。可以手动运行一次「KeyRuo 每日签到（手动）」确认。",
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
  const envToken = String(env.KEYRUO_AUTH_TOKEN || "").trim().replace(/^Bearer\s+/i, "");
  const envRefresh = String(env.KEYRUO_REFRESH_TOKEN || "").trim();
  const secret = String(env.KEYRUO_SECRET || "").trim();
  const manual = !ctx.cron;
  // 定时运行随机延迟 0-15 分钟再签到，避免每天固定时间点被识别；手动运行不延迟。
  if (!manual) {
    const jitterMin = Math.floor(Math.random() * (15 + 1));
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
    console.log("[KeyRuo签到] " + body);
    notify("KeyRuo 每日签到失败", body, dedupeKey || ("fail:" + body));
  }

  function needRecapture(body) {
    storeSet(ctx, K_NEED_RECAPTURE, "1");
    fail(body + "。请在 Safari 打开 keyruo.com/dashboard（Linux DO 保持登录）重新抓取登录状态，抓到后会通知你", "need-recapture");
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

  async function api(path, method, token, body) {
    const opts = {
      headers: {
        Authorization: "Bearer " + token,
        Accept: "application/json",
        Referer: BASE + "/dashboard",
      },
      timeout: 15000,
    };
    if (body !== undefined) {
      opts.headers["Content-Type"] = "application/json";
      opts.body = body;
    }
    const resp = method === "POST"
      ? await ctx.http.post(BASE + path, opts)
      : await ctx.http.get(BASE + path, opts);
    const json = await readJson(resp);
    return { status: resp.status, json: json, data: json && json.code === 0 ? json.data : null };
  }


  try {
    const today = beijingDate();
    if (storeGet(ctx, K_REDEEMED_DATE) === today) {
      const body = "今日兑换码已兑换";
      console.log("[KeyRuo签到] " + body);
      if (manual) notify("KeyRuo 每日签到", body);
      return;
    }
    if (!secret) {
      fail("还没填 Secret：打开模块设置，把 VPS 生成的 Secret 填上再运行", "no-secret");
      return;
    }
    // 1) 从 VPS 取今日兑换码
    let codeState = null;
    try {
      const resp = await ctx.http.get(CODE_URL, {
        headers: { "X-Secret": secret, Accept: "application/json" },
        timeout: 15000,
      });
      codeState = await readJson(resp);
      if (resp.status === 403) {
        fail("取兑换码被拒（403），模块参数里的 Secret 和 VPS 上的不一致", "bad-secret");
        return;
      }
      if (!codeState) throw new Error("HTTP " + resp.status);
    } catch (e) {
      fail("从 VPS 取兑换码失败：" + String((e && e.message) || e), "code-fetch-fail");
      return;
    }
    if (codeState.redeemed_date === today) {
      storeSet(ctx, K_REDEEMED_DATE, today);
      if (manual) notify("KeyRuo 每日签到", "今日兑换码已兑换");
      return;
    }
    if (codeState.date !== today || !codeState.code) {
      const why = codeState.status === "already_no_code"
        ? "今天已在 TG 签过但 VPS 没拿到码（可能手动签的），去机器人看看"
        : "VPS 还没领到今日兑换码，等下一次定时或手动运行再试";
      fail(why, "no-code-yet");
      return;
    }
    // 2) 用抓到的网站登录状态兑换
    let token = await getToken();
    if (!token) {
      needRecapture("还没抓到登录状态");
      return;
    }
    let r = await api("/api/v1/redeem", "POST", token, { code: codeState.code });
    if (r.status === 401) {
      token = await refresh();
      if (!token) {
        needRecapture("登录状态已过期且自动续期失败");
        return;
      }
      r = await api("/api/v1/redeem", "POST", token, { code: codeState.code });
    }
    const msg = (r.json && r.json.message) || "";
    const alreadyUsed = /已兑换|已使用|already|used|redeemed/i.test(msg);
    if (!r.data && !alreadyUsed) {
      fail("兑换失败：" + (msg || ("HTTP " + r.status)));
      return;
    }
    storeSet(ctx, K_REDEEMED_DATE, today);
    try {
      await ctx.http.post(ACK_URL, {
        headers: { "X-Secret": secret, "Content-Type": "application/json" },
        body: { date: today },
        timeout: 10000,
      });
    } catch (e) {}
    let extra = "";
    if (codeState.points) extra += " +" + codeState.points + " 积分";
    if (codeState.streak) extra += "，连续签到 " + codeState.streak + " 天";
    try {
      const me = await api("/api/v1/auth/me", "GET", token);
      const balance = me.data && (me.data.balance !== undefined ? me.data.balance
        : me.data.user && me.data.user.balance);
      if (balance !== undefined && balance !== null && Number.isFinite(Number(balance))) {
        extra += "，当前余额 $" + money(balance);
      }
    } catch (e) {}
    const body = (alreadyUsed ? "今日兑换码已兑换" : "签到兑换成功") + extra;
    console.log("[KeyRuo签到] " + body);
    notify("KeyRuo 每日签到", body);
  } catch (e) {
    fail(String((e && e.message) || e));
  }
}
