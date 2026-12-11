// Altare 每日签到 — Egern 原生脚本（抓取 / schedule / generic 共用）
//
// 接口（2026-12-11 从 console.altare.gg 前端 JS 核实）：
//   GET  https://console.altare.gg/api/tenants
//   GET  https://console.altare.gg/api/tenants/{id}/rewards
//        返回 {daily:{canClaim, currentStreak, baseRewardCents,
//              streakBonusCents, totalRewardCents}, afk:{...}}
//   POST https://console.altare.gg/api/tenants/{id}/rewards/claim
//        无 body、无验证码（cap 验证码只拦 AFK 挂机），
//        返回 {totalRewardCents, baseRewardCents, streakBonusCents}
// 规则（页面原话）：One claim per person each UTC day, on a team you own；
// 连签每天 +0.67 bolts，10 天封顶 +6.67，断一天清零。
// 金额是 cents，bolts = cents / 100。UTC 日重置 = 北京时间 08:00。
//
// 为什么不填账号：Altare 登录要邮箱验证码，脚本没法自动登录；
// 前端 token 存 localStorage（manhattan_token），没看到 refresh 机制，
// 疑似长效 token。改用抓取登录状态：模块带 MITM，你在 Safari 打开
// Altare 控制台并保持登录，脚本自动存下 Authorization，之后定时签到
// 用存下的 token；401 失效时通知你再打开一次控制台重新抓取。
// 也可以在模块参数里手动填 AuthToken 作为兜底。
// 只做每日签到，不做 AFK 挂机心跳。
//
// 定时运行：签到成功 / 失败才通知，今日已签到静默；
// 手动运行（generic，无 ctx.cron）：任何结果都通知，方便测试。

const BASE = "https://console.altare.gg";
const K_TOKEN = "altare_auth_token";
const K_TENANT = "altare_tenant_id";
const K_NOTIFIED = "altare_last_notified";
const K_PENDING = "altare_pending_notify";
const K_CAPTURE_NOTIFIED = "altare_capture_notified";
const K_NEED_RECAPTURE = "altare_need_recapture";

function bolts(cents) {
  const n = Number(cents);
  if (!Number.isFinite(n)) return String(cents);
  return (n / 100).toFixed(2).replace(/(\.\d*?[1-9])0+$|\.0+$/, "$1");
}

function beijingDate() {
  return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

function inQuietHours() {
  // 北京时间 00:00-07:30 静默（用户 2026-12-11 定）：照常签到，通知存起来早上补发。
  // 本模块 07:35 补签班在 07:30 之后，不会被误押。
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

function captureNotify(ctx) {
  const need = storeGet(ctx, K_NEED_RECAPTURE) === "1";
  const notified = storeGet(ctx, K_CAPTURE_NOTIFIED) === "1";
  if (!need && notified) return;
  storeSet(ctx, K_CAPTURE_NOTIFIED, "1");
  storeSet(ctx, K_NEED_RECAPTURE, "0");
  ctx.notify({
    title: "Altare 每日签到",
    body: "已抓到登录状态，之后每天会自动签到。可以手动运行一次「Altare 每日签到（手动）」确认。",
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
        storeSet(ctx, K_TOKEN, token);
        // 换了 token 可能换了账号，旧团队缓存作废，下次签到重新挑
        storeSet(ctx, K_TENANT, "");
        captureNotify(ctx);
      }
    }
  } catch (e) {}
  // 不返回任何东西 = 原样放行
}

export default async function (ctx) {
  if (ctx.request) return captureRequest(ctx);

  const env = ctx.env || {};
  const envToken = String(env.ALTARE_AUTH_TOKEN || "").trim().replace(/^Bearer\s+/i, "");
  const manual = !ctx.cron;
  // 定时运行随机延迟 0-8 分钟（Egern 脚本超时上限 600 秒）再签到，避免每天固定时间点被识别；手动运行不延迟。
  // 07:35 补签班最晚 07:43 跑，仍在北京时间 08:00（UTC 零点）重置之前，保得住连签。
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
      action: { type: "openUrl", url: BASE + "/billing/rewards" },
    });
  }

  // 非静默时段先补发夜间存下的通知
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
    console.log("[Altare签到] " + body);
    notify("Altare 每日签到失败", body, dedupeKey || ("fail:" + body));
  }

  function needRecapture(body) {
    storeSet(ctx, K_NEED_RECAPTURE, "1");
    fail(body + "。请在 Safari 打开 Altare 控制台（console.altare.gg，保持登录）重新抓取登录状态，抓到后会通知你", "need-recapture");
  }

  async function api(path, method, token) {
    const opts = {
      headers: {
        Authorization: "Bearer " + token,
        Accept: "application/json",
        Referer: BASE + "/billing/rewards",
      },
      timeout: 15000,
    };
    const resp = method === "POST"
      ? await ctx.http.post(BASE + path, opts)
      : await ctx.http.get(BASE + path, opts);
    const json = await readJson(resp);
    return { status: resp.status, json: json };
  }

  function errText(r) {
    return (r.json && (r.json.error || r.json.message)) || ("HTTP " + r.status);
  }

  // tenants 响应形状没实测过（未登录只能确认 401），防御式解析：
  // 数组 / {tenants:[...]} / {items:[...]} / {data:[...]} 都认；
  // 每项可能是 {id, role}（前端代码里是这个形状），也兜底 {tenant:{id}, role}。
  // 签到要求自己拥有的团队，优先 role==="owner"，找不到用第一个有 id 的。
  function pickTenant(json) {
    let list = null;
    if (Array.isArray(json)) list = json;
    else if (json && Array.isArray(json.tenants)) list = json.tenants;
    else if (json && Array.isArray(json.items)) list = json.items;
    else if (json && Array.isArray(json.data)) list = json.data;
    if (!list) return null;
    const norm = list.map(function (t) {
      if (!t || typeof t !== "object") return null;
      const inner = t.tenant && typeof t.tenant === "object" ? t.tenant : {};
      const id = t.id || t.tenantId || inner.id;
      if (!id) return null;
      const role = String(t.role || inner.role || "").toLowerCase();
      const isOwner = role === "owner" || t.isOwner === true || t.owner === true || inner.isOwner === true;
      return { id: String(id), isOwner: isOwner };
    }).filter(Boolean);
    if (!norm.length) return null;
    return (norm.find(function (t) { return t.isOwner; }) || norm[0]).id;
  }

  async function getTenantId(token) {
    const cached = storeGet(ctx, K_TENANT);
    if (cached) return { id: cached };
    const r = await api("/api/tenants", "GET", token);
    if (r.status === 401) return { unauthorized: true };
    const id = pickTenant(r.json);
    if (!id) return { error: "没找到可签到的团队（" + errText(r) + "）" };
    storeSet(ctx, K_TENANT, id);
    return { id: id };
  }

  function streakText(daily) {
    const s = daily && Number(daily.currentStreak);
    return Number.isFinite(s) && s > 0 ? "，连签 " + s + " 天" : "";
  }

  try {
    const token = storeGet(ctx, K_TOKEN) || envToken;
    if (!token) {
      needRecapture("还没抓到登录状态");
      return;
    }

    let t = await getTenantId(token);
    if (t.unauthorized) {
      needRecapture("登录状态已失效（401）");
      return;
    }
    if (t.error) {
      fail(t.error);
      return;
    }

    let st = await api("/api/tenants/" + encodeURIComponent(t.id) + "/rewards", "GET", token);
    if (st.status === 404 && storeGet(ctx, K_TENANT)) {
      // 缓存的团队没了（删队/换号），清缓存重新挑一次
      storeSet(ctx, K_TENANT, "");
      t = await getTenantId(token);
      if (t.unauthorized) {
        needRecapture("登录状态已失效（401）");
        return;
      }
      if (t.error) {
        fail(t.error);
        return;
      }
      st = await api("/api/tenants/" + encodeURIComponent(t.id) + "/rewards", "GET", token);
    }
    if (st.status === 401) {
      needRecapture("登录状态已失效（401）");
      return;
    }
    const daily = st.json && (st.json.daily || (st.json.data && st.json.data.daily));
    if (!daily) {
      fail("查询签到状态失败：" + errText(st));
      return;
    }

    if (!daily.canClaim) {
      const body = "今日已签到" + streakText(daily) +
        (Number.isFinite(Number(daily.totalRewardCents))
          ? "，明天可领 " + bolts(daily.totalRewardCents) + " bolts" : "");
      console.log("[Altare签到] " + body);
      if (manual) notify("Altare 每日签到", body);
      return;
    }

    const r = await api("/api/tenants/" + encodeURIComponent(t.id) + "/rewards/claim", "POST", token);
    if (r.status === 401) {
      needRecapture("登录状态已失效（401）");
      return;
    }
    const claimed = r.json && (r.json.data && typeof r.json.data === "object" ? r.json.data : r.json);
    if (r.status >= 400 || !claimed || claimed.totalRewardCents === undefined) {
      // 409 多半是刚被别处签过了，按已签到处理
      if (r.status === 409) {
        const body = "今日已签到" + streakText(daily);
        console.log("[Altare签到] " + body);
        if (manual) notify("Altare 每日签到", body);
        return;
      }
      fail("签到提交失败：" + errText(r));
      return;
    }

    // 签完再查一次拿最新连签天数，查不到就用签到前的 +1 估
    let after = null;
    try {
      const again = await api("/api/tenants/" + encodeURIComponent(t.id) + "/rewards", "GET", token);
      after = again.json && (again.json.daily || (again.json.data && again.json.data.daily));
    } catch (e) {}
    const streak = after && Number(after.currentStreak) > 0
      ? Number(after.currentStreak)
      : (Number(daily.currentStreak) || 0) + 1;
    const bonus = Number(claimed.streakBonusCents) || 0;
    const body = "签到成功，已领取 +" + bolts(claimed.totalRewardCents) + " bolts" +
      (bonus > 0
        ? "（基础 " + bolts(claimed.baseRewardCents) + " + 连签奖励 " + bolts(bonus) + "）"
        : "") +
      "，连签 " + streak + " 天";
    console.log("[Altare签到] " + body);
    notify("Altare 每日签到", body);
  } catch (e) {
    fail(String((e && e.message) || e));
  }
}
