// OmniAi 每日签到 — Egern 原生脚本（schedule / generic 共用）
//
// 接口（2026-12-10 从站点签到页 calendar.js 核实）：
//   POST https://sub.omniai.cc/api/v1/auth/login   {email, password}
//   POST https://sub.omniai.cc/api/v1/auth/refresh {refresh_token}
//   GET  https://sub.omniai.cc/api/checkin/status  Authorization: Bearer <auth_token>
//   POST https://sub.omniai.cc/api/checkin         Authorization: Bearer <auth_token>
// 签到按北京时间（UTC+8）重置，连续签到每天多 $10，每月 1 日重置。
//
// 凭据只来自模块参数（ctx.env），不写死在脚本里。
// 登录拿到的 token 存 ctx.storage，下次先复用、过期先 refresh、
// 还不行才重新用邮箱密码登录，避免每次都登录。
// 定时运行：签到成功 / 失败 / 暂停才通知，已签到静默；
// 手动运行（generic，无 ctx.cron）：任何结果都通知，方便测试。

const BASE = "https://sub.omniai.cc";
const K_TOKEN = "omniai_auth_token";
const K_REFRESH = "omniai_refresh_token";
const K_EXPIRES = "omniai_token_expires_at";
const K_EMAIL = "omniai_account_email";
const K_NOTIFIED = "omniai_last_notified";
const K_PENDING = "omniai_pending_notify";

function money(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return "$" + String(v);
  return "$" + String(n).replace(/(\.\d*?[1-9])0+$|\.0+$/, "$1");
}

function beijingDate() {
  // 北京时间日期字符串，只用来做通知去重
  return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

function inQuietHours() {
  // 北京时间 00:00-07:30 静默（用户 2026-12-11 定）：照常签到，通知存起来早上补发
  const d = new Date(Date.now() + 8 * 3600 * 1000);
  const mins = d.getUTCHours() * 60 + d.getUTCMinutes();
  return mins < 7 * 60 + 30;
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

export default async function (ctx) {
  const env = ctx.env || {};
  const email = String(env.OMNIAI_EMAIL || "").trim();
  const password = String(env.OMNIAI_PASSWORD || "");
  const manual = !ctx.cron;
  // 定时运行随机延迟 0-8 分钟（Egern 脚本超时上限 600 秒）再签到，避免每天固定时间点被识别；手动运行不延迟。
  if (!manual) {
    const jitterMin = Math.floor(Math.random() * (8 + 1));
    console.log("[签到] 定时运行随机延迟 " + jitterMin + " 分钟");
    if (jitterMin > 0) await new Promise((r) => setTimeout(r, jitterMin * 60 * 1000));
  }

  function notify(title, body, dedupeKey) {
    if (!manual && inQuietHours()) {
      try { ctx.storage.set(K_PENDING, JSON.stringify({ title: title, body: body })); } catch (e) {}
      return;
    }
    if (!manual && dedupeKey) {
      const mark = beijingDate() + "|" + dedupeKey;
      try {
        if (ctx.storage.get(K_NOTIFIED) === mark) return;
        ctx.storage.set(K_NOTIFIED, mark);
      } catch (e) {}
    }
    ctx.notify({
      title: title,
      body: body,
      action: { type: "openUrl", url: BASE + "/custom/daily-checkin" },
    });
  }

  // 早上那轮（08:05/08:10）先补发夜间存下的通知
  if (!manual && !inQuietHours()) {
    try {
      const pending = ctx.storage.get(K_PENDING);
      if (pending) {
        ctx.storage.set(K_PENDING, "");
        const p = JSON.parse(pending);
        if (p && p.title) notify(p.title, p.body || "");
      }
    } catch (e) {}
  }

  function fail(body, dedupeKey) {
    console.log("[OmniAi签到] " + body);
    notify("OmniAi 每日签到失败", body, dedupeKey || ("fail:" + body));
  }

  function saveTokens(data) {
    if (!data || !data.access_token) return null;
    try {
      ctx.storage.set(K_TOKEN, data.access_token);
      if (data.refresh_token) ctx.storage.set(K_REFRESH, data.refresh_token);
      if (data.expires_in) {
        ctx.storage.set(K_EXPIRES, String(Date.now() + Number(data.expires_in) * 1000));
      }
      if (email) ctx.storage.set(K_EMAIL, email);
    } catch (e) {}
    return data.access_token;
  }

  async function login() {
    if (!email || !password) return null;
    const resp = await ctx.http.post(BASE + "/api/v1/auth/login", {
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Referer: BASE + "/login",
      },
      body: { email: email, password: password },
      timeout: 15000,
    });
    const json = await readJson(resp);
    const data = json && json.code === 0 ? json.data : null;
    if (data && data.requires_2fa) {
      throw new Error("账号开了两步验证（2FA），脚本无法自动登录，请关掉 2FA 或手动签到");
    }
    if (!data || !data.access_token) {
      const msg = (json && json.message) || ("HTTP " + resp.status);
      throw new Error("登录失败：" + msg);
    }
    return saveTokens(data);
  }

  async function refresh() {
    let rt = null;
    try {
      rt = ctx.storage.get(K_REFRESH);
    } catch (e) {}
    if (!rt) return null;
    const resp = await ctx.http.post(BASE + "/api/v1/auth/refresh", {
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: { refresh_token: rt },
      timeout: 15000,
    });
    const json = await readJson(resp);
    const data = json && json.code === 0 ? json.data : null;
    if (!data || !data.access_token) return null;
    return saveTokens(data);
  }

  async function getToken(forceNew) {
    if (!forceNew) {
      try {
        const savedEmail = ctx.storage.get(K_EMAIL);
        const token = ctx.storage.get(K_TOKEN);
        const expires = Number(ctx.storage.get(K_EXPIRES) || 0);
        // 换了账号就不用旧 token；提前 5 分钟视为过期
        if (token && (!email || !savedEmail || savedEmail === email) && expires > Date.now() + 300000) {
          return token;
        }
        if (token && (!email || !savedEmail || savedEmail === email)) {
          const refreshed = await refresh();
          if (refreshed) return refreshed;
        }
      } catch (e) {
        if (e && /两步验证|登录失败/.test(String(e.message || e))) throw e;
      }
    }
    return login();
  }

  async function api(path, method, token) {
    const opts = {
      headers: {
        Authorization: "Bearer " + token,
        Accept: "application/json",
        Referer: BASE + "/checkin/",
      },
      timeout: 15000,
    };
    const resp = method === "POST"
      ? await ctx.http.post(BASE + path, opts)
      : await ctx.http.get(BASE + path, opts);
    const json = await readJson(resp);
    return { status: resp.status, json: json, data: json && json.code === 0 ? json.data : null };
  }

  try {
    if (!email || !password) {
      // 没填参数时，看看 storage 里有没有以前登录留下的 token 能用
      let hasStored = false;
      try {
        hasStored = !!ctx.storage.get(K_TOKEN);
      } catch (e) {}
      if (!hasStored) {
        fail("还没填账号：打开模块设置，把 Email 和 Password 填上再运行", "no-credentials");
        return;
      }
    }

    let token = await getToken(false);
    if (!token) {
      fail("拿不到登录 token，请检查模块参数里的 Email / Password", "no-token");
      return;
    }

    let st = await api("/api/checkin/status", "GET", token);
    if (st.status === 401) {
      // token 被服务端作废：先 refresh，再不行重新登录，只重试一次
      token = (await refresh()) || (await login());
      if (!token) {
        fail("登录已过期且自动续期失败，请检查 Email / Password", "auth-expired");
        return;
      }
      st = await api("/api/checkin/status", "GET", token);
    }
    if (!st.data) {
      const msg = (st.json && st.json.message) || ("HTTP " + st.status);
      fail("查询签到状态失败：" + msg);
      return;
    }

    const s = st.data;
    if (s.enabled === false) {
      console.log("[OmniAi签到] 签到暂时关闭");
      notify("OmniAi 每日签到", "签到暂时关闭，今天领不了", "paused");
      return;
    }
    if (s.checked_in) {
      const body = "今日已签到，已领 " + money(s.amount) +
        "，连续 " + s.streak + " 天，本月已领 " + money(s.month_total) +
        "，明日可领 " + money(s.tomorrow_amount);
      console.log("[OmniAi签到] " + body);
      if (manual) notify("OmniAi 每日签到", body);
      return;
    }
    if (!s.can_checkin) {
      fail("当前状态不可签到（can_checkin=false），请打开签到页看一下", "cannot-checkin");
      return;
    }

    const r = await api("/api/checkin", "POST", token);
    if (r.status === 409) {
      const body = "今日已签到（服务端返回已领取），连续 " + s.streak + " 天";
      console.log("[OmniAi签到] " + body);
      if (manual) notify("OmniAi 每日签到", body);
      return;
    }
    if (!r.data) {
      const msg = (r.json && r.json.message) || ("HTTP " + r.status);
      fail("签到提交失败：" + msg);
      return;
    }

    // 签到成功，再查一次状态拿连续天数 / 本月累计 / 明日金额
    let extra = "";
    try {
      const after = await api("/api/checkin/status", "GET", token);
      if (after.data) {
        extra = "，连续 " + after.data.streak + " 天，本月已领 " +
          money(after.data.month_total) + "，明日可领 " + money(after.data.tomorrow_amount);
      }
    } catch (e) {}
    const body = "签到成功，已到账 " + money(r.data.amount) + extra;
    console.log("[OmniAi签到] " + body);
    notify("OmniAi 每日签到", body);
  } catch (e) {
    fail(String((e && e.message) || e));
  }
}
