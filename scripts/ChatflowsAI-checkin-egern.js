// ChatflowsAI 每日签到 — Egern 原生脚本（schedule / generic 共用）
//
// 接口（2026-12-10 从站点签到页 /checkin/ 的内嵌 JS 核实）：
//   POST https://ai.chatflowsai.com/api/v1/auth/login   {email, password}
//   POST https://ai.chatflowsai.com/api/v1/auth/refresh {refresh_token}
//   GET  https://ai.chatflowsai.com/api/checkin/status  Authorization: Bearer <auth_token>
//        返回 {balance, period_key, next_reset_at, can_checkin, checked_in_at}
//   POST https://ai.chatflowsai.com/api/checkin         Authorization: Bearer <auth_token>
//        返回 {amount}，本轮已签到时 HTTP 409
// 每天北京时间 12:00 开放新一轮，每轮领 50 额度，下次重置在次日 12:00。
//
// 凭据只来自模块参数（ctx.env），不写死在脚本里。
// 登录拿到的 token 存 ctx.storage，下次先复用、过期先 refresh、
// 还不行才重新用邮箱密码登录，避免每次都登录。
// 定时运行：签到成功 / 失败才通知，本轮已签到静默；
// 手动运行（generic，无 ctx.cron）：任何结果都通知，方便测试。

const BASE = "https://ai.chatflowsai.com";
const K_TOKEN = "chatflowsai_auth_token";
const K_REFRESH = "chatflowsai_refresh_token";
const K_EXPIRES = "chatflowsai_token_expires_at";
const K_EMAIL = "chatflowsai_account_email";
const K_NOTIFIED = "chatflowsai_last_notified";

function money(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return String(v);
  return String(n).replace(/(\.\d*?[1-9])0+$|\.0+$/, "$1");
}

function beijingDate() {
  return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

function fmtBeijing(iso) {
  if (!iso) return "";
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return String(iso);
  const d = new Date(t + 8 * 3600 * 1000);
  const p = (n) => String(n).padStart(2, "0");
  return d.getUTCFullYear() + "-" + p(d.getUTCMonth() + 1) + "-" + p(d.getUTCDate()) +
    " " + p(d.getUTCHours()) + ":" + p(d.getUTCMinutes());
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
  const email = String(env.CHATFLOWSAI_EMAIL || "").trim();
  const password = String(env.CHATFLOWSAI_PASSWORD || "");
  const manual = !ctx.cron;
  // 定时运行随机延迟 0-8 分钟（Egern 脚本超时上限 600 秒）再签到，避免每天固定时间点被识别；手动运行不延迟。
  if (!manual) {
    const jitterMin = Math.floor(Math.random() * (8 + 1));
    console.log("[签到] 定时运行随机延迟 " + jitterMin + " 分钟");
    if (jitterMin > 0) await new Promise((r) => setTimeout(r, jitterMin * 60 * 1000));
  }

  function notify(title, body, dedupeKey) {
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

  function fail(body, dedupeKey) {
    console.log("[ChatflowsAI签到] " + body);
    notify("ChatflowsAI 每日签到失败", body, dedupeKey || ("fail:" + body));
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
      throw new Error("登录失败：" + msg + "（确认这个账号能用邮箱密码登录，纯 TG/LinuxDO 登录的账号可能没有密码）");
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

  async function getToken() {
    try {
      const savedEmail = ctx.storage.get(K_EMAIL);
      const token = ctx.storage.get(K_TOKEN);
      const expires = Number(ctx.storage.get(K_EXPIRES) || 0);
      const sameAccount = !email || !savedEmail || savedEmail === email;
      if (token && sameAccount && expires > Date.now() + 300000) return token;
      if (token && sameAccount) {
        const refreshed = await refresh();
        if (refreshed) return refreshed;
      }
    } catch (e) {
      if (e && /两步验证|登录失败/.test(String(e.message || e))) throw e;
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

  function alreadyBody(s) {
    let body = "本轮已签到，当前余额 " + money(s.balance) + " 额度";
    if (s.checked_in_at) body += "，签到时间 " + fmtBeijing(s.checked_in_at);
    if (s.next_reset_at) body += "，下轮 " + fmtBeijing(s.next_reset_at) + " 开放";
    return body;
  }

  try {
    if (!email || !password) {
      let hasStored = false;
      try {
        hasStored = !!ctx.storage.get(K_TOKEN);
      } catch (e) {}
      if (!hasStored) {
        fail("还没填账号：打开模块设置，把 Email 和 Password 填上再运行", "no-credentials");
        return;
      }
    }

    let token = await getToken();
    if (!token) {
      fail("拿不到登录 token，请检查模块参数里的 Email / Password", "no-token");
      return;
    }

    let st = await api("/api/checkin/status", "GET", token);
    if (st.status === 401) {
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
      console.log("[ChatflowsAI签到] 签到暂时关闭");
      notify("ChatflowsAI 每日签到", "签到暂时关闭，本轮领不了", "paused");
      return;
    }
    if (!s.can_checkin) {
      const body = alreadyBody(s);
      console.log("[ChatflowsAI签到] " + body);
      if (manual) notify("ChatflowsAI 每日签到", body);
      return;
    }

    const r = await api("/api/checkin", "POST", token);
    if (r.status === 409 || (r.json && r.json.code === 409)) {
      const body = alreadyBody(s);
      console.log("[ChatflowsAI签到] " + body);
      if (manual) notify("ChatflowsAI 每日签到", body);
      return;
    }
    if (!r.data) {
      const msg = (r.json && r.json.message) || ("HTTP " + r.status);
      fail("签到提交失败：" + msg);
      return;
    }

    let extra = "";
    try {
      const after = await api("/api/checkin/status", "GET", token);
      if (after.data) {
        extra = "，当前余额 " + money(after.data.balance) + " 额度";
        if (after.data.next_reset_at) {
          extra += "，下轮 " + fmtBeijing(after.data.next_reset_at) + " 开放";
        }
      }
    } catch (e) {}
    const body = "签到成功，已领取 +" + money(r.data.amount) + " 额度" + extra;
    console.log("[ChatflowsAI签到] " + body);
    notify("ChatflowsAI 每日签到", body);
  } catch (e) {
    fail(String((e && e.message) || e));
  }
}
