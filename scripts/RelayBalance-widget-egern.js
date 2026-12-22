// 中转站余额小组件 — Egern 原生小组件（仿 Hark 订阅流量仪表盘版式）
//
// 显示 OmniAi / ChatflowsAI / 星驰API / KeyRuo / OpenMinds 五个 Sub2API 中转站的
// 余额 + 今日使用量（实际扣费 / 请求数 / Token），大号组件带近 7 天用量柱状图。
//
// 接口（2026-12-10 从站点 Dashboard JS 核实，四个站未登录均返回 401）：
//   GET /api/v1/auth/me                 -> balance
//   GET /api/v1/usage/dashboard/stats   -> today_actual_cost / today_requests /
//                                          today_tokens / total_actual_cost ...
//   GET /api/v1/usage/dashboard/trend?start_date=&end_date=&granularity=day
//                                       -> {trend:[{date, cost, actual_cost}]}
// 登录方式分两种：
//   OmniAi / ChatflowsAI / KeyRuo：模块参数里填邮箱密码，脚本自动登录
//   （token 缓存复用；KeyRuo 2026-12-11 起是新注册的邮箱账号，storage key
//   用 keyruo2_*，和 KeyRuo 签到模块共用同一份登录状态）；
//   星驰 / OpenMinds：登录有 Turnstile 没法自动登录，靠 MITM 抓取，
//   在 Safari 打开 Dashboard 保持登录即可，token 存 ctx.storage 自动续期。
//
// 今日新增：每家存一份快照 {base_date, base_balance, last_date, last_balance}。
// 每次成功刷新都更新 last；跨天时把昨天的 last 余额作为今天基准，
// 新增 = 当前余额 - 基准 + 今日消耗（只算进账增量，消耗另有统计，不抵扣）。
// 首日或断档（昨天没数据）没有基准，显示「新增 —」，不编数字。
// 已知限制：基准是「昨天最后一次刷新」的余额，不是精确零点余额——
// 昨天最后一次刷新之后、零点之前的进出会算进今天；小组件每小时刷，误差通常很小。
// 凭据只来自模块参数（ctx.env），不写死在脚本里。

const SITES = [
  { key: "omniai", name: "OmniAi", base: "https://sub.omniai.cc", login: true, emailEnv: "OMNIAI_EMAIL", passEnv: "OMNIAI_PASSWORD" },
  { key: "chatflowsai", name: "ChatflowsAI", base: "https://ai.chatflowsai.com", login: true, emailEnv: "CHATFLOWS_EMAIL", passEnv: "CHATFLOWS_PASSWORD" },
  { key: "xingchi", name: "星驰API", base: "https://xingchiapi.com", login: false },
  { key: "keyruo2", name: "KeyRuo", base: "https://keyruo.com", login: true, emailEnv: "KEYRUO_EMAIL", passEnv: "KEYRUO_PASSWORD" },
  // OpenMinds 和每日领取模块共用同一份登录状态（openminds_* storage key）
  { key: "openminds", name: "OpenMinds", base: "https://openminds.one", login: false },
];

const PALETTE = ["#BF5AF2", "#0A84FF", "#30D158", "#FF9F0A", "#64D2FF"];
const C = {
  text: { light: "#000000", dark: "#FFFFFF" },
  dim: { light: "#3C3C4399", dark: "#EBEBF599" },
  glass: { light: "#FFFFFFA6", dark: "#FFFFFF1A" },
  accent: "#BF5AF2",
  ok: "#30D158",
  warn: "#FF9F0A",
  fail: "#FF453A",
};

function bg() {
  return {
    type: "linear",
    colors: [{ light: "#F3EEFF", dark: "#1A0F33" }, { light: "#EEF4FF", dark: "#0B1530" }, { light: "#F2FBF7", dark: "#06120E" }],
    stops: [0, 0.55, 1],
    startPoint: { x: 0, y: 0 },
    endPoint: { x: 1, y: 1 },
  };
}

function svgUri(svg) { return "data:image/svg+xml," + encodeURIComponent(svg); }

function barSvg(pct, color, w, h) {
  const p = Math.max(0, Math.min(1, Number(pct) || 0));
  const r = h / 2, fw = p > 0 ? Math.max(h, w * p) : 0;
  return svgUri(`<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 ${w} ${h}'><rect width='${w}' height='${h}' rx='${r}' fill='${color}' fill-opacity='0.2'/>` +
    (fw ? `<rect width='${fw.toFixed(1)}' height='${h}' rx='${r}' fill='${color}'/>` : "") + `</svg>`);
}

function trendSvg(values, color, w, h) {
  const max = Math.max(...values, 0.000001);
  const n = values.length || 7;
  const bw = w / n;
  let bars = "";
  values.forEach((v, i) => {
    const bh = Math.max(2, (Number(v) || 0) / max * (h - 2));
    bars += `<rect x='${(i * bw + 1).toFixed(1)}' y='${(h - bh).toFixed(1)}' width='${(bw - 2).toFixed(1)}' height='${bh.toFixed(1)}' rx='1.5' fill='${color}' fill-opacity='${i === n - 1 ? 1 : 0.45}'/>`;
  });
  return svgUri(`<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 ${w} ${h}'>${bars}</svg>`);
}

function T(value, size, color, weight = "regular", extra = {}) {
  return { type: "text", text: String(value), font: { size, weight }, textColor: color || C.text, maxLines: 1, minScale: 0.6, ...extra };
}
function icon(name, color, size = 12) {
  return { type: "image", src: `sf-symbol:${name}`, width: size, height: size, color };
}
function dot(color) {
  return { type: "stack", width: 6, height: 6, borderRadius: 3, backgroundColor: color, children: [] };
}
function glass(children, extra = {}) {
  return { type: "stack", direction: "column", alignItems: "start", gap: 6, padding: 12, borderRadius: 20, backgroundColor: C.glass, children, ...extra };
}

function money(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return "--";
  if (Math.abs(n) >= 1000) return "$" + n.toFixed(0);
  if (Math.abs(n) > 0 && Math.abs(n) < 0.01) return "$" + n.toFixed(4);
  return "$" + n.toFixed(2);
}
function fmtTokens(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return "0";
  if (n >= 1e6) return (n / 1e6).toFixed(1).replace(/\.0$/, "") + "M";
  if (n >= 1e3) return (n / 1e3).toFixed(1).replace(/\.0$/, "") + "K";
  return String(Math.round(n));
}
function beijingDate(offsetDays = 0) {
  return new Date(Date.now() + 8 * 3600 * 1000 + offsetDays * 86400000).toISOString().slice(0, 10);
}
function fmtTime(ts) {
  if (!ts) return "--";
  const d = new Date(ts + 8 * 3600 * 1000);
  const p = x => String(x).padStart(2, "0");
  return `${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

function storeGet(ctx, key) {
  try { return ctx.storage.get(key); } catch (e) { return null; }
}
function storeSet(ctx, key, value) {
  try { ctx.storage.set(key, String(value)); } catch (e) {}
}
function jwtExpiryMs(token) {
  try {
    const part = String(token).split(".")[1];
    if (!part) return 0;
    const b64 = part.replace(/-/g, "+").replace(/_/g, "/");
    const payload = JSON.parse(atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4)));
    return payload && payload.exp ? Number(payload.exp) * 1000 : 0;
  } catch (e) { return 0; }
}
async function readJson(resp) {
  try { return JSON.parse(await resp.text()); } catch (e) { return null; }
}

function saveTokens(ctx, site, accessToken, refreshToken, expiresIn) {
  if (accessToken) {
    storeSet(ctx, site.key + "_auth_token", accessToken);
    const exp = expiresIn ? Date.now() + Number(expiresIn) * 1000 : jwtExpiryMs(accessToken);
    if (exp) storeSet(ctx, site.key + "_token_expires_at", exp);
  }
  if (refreshToken) storeSet(ctx, site.key + "_refresh_token", refreshToken);
}

async function postJson(ctx, url, body, token) {
  const headers = { "Content-Type": "application/json", Accept: "application/json" };
  if (token) headers.Authorization = "Bearer " + token;
  const resp = await ctx.http.post(url, { headers, body, timeout: 15000 });
  const json = await readJson(resp);
  return { status: resp.status, json, data: json && json.code === 0 ? json.data : null };
}
async function getJson(ctx, url, token) {
  const resp = await ctx.http.get(url, {
    headers: { Authorization: "Bearer " + token, Accept: "application/json" },
    timeout: 15000,
  });
  const json = await readJson(resp);
  return { status: resp.status, json, data: json && json.code === 0 ? json.data : null };
}

async function refreshToken(ctx, site) {
  const rt = storeGet(ctx, site.key + "_refresh_token");
  if (!rt) return null;
  const r = await postJson(ctx, site.base + "/api/v1/auth/refresh", { refresh_token: rt });
  if (!r.data || !r.data.access_token) return null;
  saveTokens(ctx, site, r.data.access_token, r.data.refresh_token, r.data.expires_in);
  return r.data.access_token;
}

async function login(ctx, site) {
  const env = ctx.env || {};
  const email = String(env[site.emailEnv] || "").trim();
  const password = String(env[site.passEnv] || "");
  if (!email || !password) return null;
  const r = await postJson(ctx, site.base + "/api/v1/auth/login", { email, password });
  if (!r.data || !r.data.access_token) return null;
  saveTokens(ctx, site, r.data.access_token, r.data.refresh_token, r.data.expires_in);
  storeSet(ctx, site.key + "_account_email", email);
  return r.data.access_token;
}

async function getToken(ctx, site, forceNew) {
  // 参数里换了邮箱就别复用旧账号的 token
  if (site.login) {
    const email = String((ctx.env || {})[site.emailEnv] || "").trim();
    const saved = storeGet(ctx, site.key + "_account_email");
    if (email && saved && email !== saved) return login(ctx, site);
  }
  if (!forceNew) {
    const stored = storeGet(ctx, site.key + "_auth_token");
    const expires = Number(storeGet(ctx, site.key + "_token_expires_at") || 0) ||
      (stored ? jwtExpiryMs(stored) : 0);
    if (stored && (!expires || expires > Date.now() + 300000)) return stored;
    const refreshed = await refreshToken(ctx, site);
    if (refreshed) return refreshed;
    if (stored && !site.login) return stored;
  }
  if (site.login) return login(ctx, site);
  return refreshToken(ctx, site);
}

// 今日余额新增：跨天用昨日最后余额作基准；首日/断档返回 null
function dailyGain(ctx, site, balance, todayCost) {
  if (!Number.isFinite(Number(balance))) return null;
  const key = "relay_widget_daily_" + site.key;
  const today = beijingDate(0);
  let rec = null;
  try { rec = JSON.parse(storeGet(ctx, key) || "null"); } catch (e) {}
  if (!rec || typeof rec !== "object") {
    rec = { base_date: today, base_balance: null, last_date: today, last_balance: Number(balance) };
  } else if (rec.base_date !== today) {
    rec.base_balance = (rec.last_date === beijingDate(-1) && Number.isFinite(Number(rec.last_balance)))
      ? Number(rec.last_balance) : null;
    rec.base_date = today;
    rec.last_date = today;
    rec.last_balance = Number(balance);
  } else {
    rec.last_date = today;
    rec.last_balance = Number(balance);
  }
  storeSet(ctx, key, JSON.stringify(rec));
  return rec.base_balance === null || rec.base_balance === undefined
    ? null : Number(balance) - Number(rec.base_balance) + (Number(todayCost) || 0);
}

function fmtGain(s) {
  if (s.gainDate !== beijingDate(0) || s.todayGain === null || s.todayGain === undefined ||
      !Number.isFinite(Number(s.todayGain))) return "—";
  const n = Number(s.todayGain);
  return (n > 0 ? "+" : "") + money(n);
}
function gainColor(s) {
  if (s.gainDate !== beijingDate(0) || s.todayGain === null || s.todayGain === undefined) return C.dim;
  return Number(s.todayGain) > 0 ? C.ok : Number(s.todayGain) < 0 ? C.fail : C.dim;
}

async function loadSite(ctx, site, withTrend) {
  const cacheKey = "relay_widget_cache_" + site.key;
  try {
    let token = await getToken(ctx, site, false);
    if (!token) throw new Error(site.login ? "未填邮箱密码" : "未抓到登录状态");
    let me = await getJson(ctx, site.base + "/api/v1/auth/me", token);
    if (me.status === 401) {
      token = await getToken(ctx, site, true);
      if (!token) throw new Error("登录已过期");
      me = await getJson(ctx, site.base + "/api/v1/auth/me", token);
    }
    if (!me.data) throw new Error("余额读取失败 HTTP " + me.status);
    const balance = me.data.balance !== undefined ? me.data.balance
      : me.data.user && me.data.user.balance;
    const stats = await getJson(ctx, site.base + "/api/v1/usage/dashboard/stats", token);
    const s = stats.data || {};
    const result = {
      ...site,
      balance: Number(balance),
      todayCost: Number(s.today_actual_cost !== undefined ? s.today_actual_cost : s.today_cost) || 0,
      todayRequests: Number(s.today_requests) || 0,
      todayTokens: Number(s.today_tokens) || 0,
      totalCost: Number(s.total_actual_cost !== undefined ? s.total_actual_cost : s.total_cost) || 0,
      updatedAt: Date.now(),
      mode: "ok",
    };
    result.todayGain = dailyGain(ctx, site, result.balance, result.todayCost);
    result.gainDate = beijingDate(0);
    if (withTrend) {
      try {
        const url = site.base + "/api/v1/usage/dashboard/trend?start_date=" +
          beijingDate(-6) + "&end_date=" + beijingDate(0) + "&granularity=day";
        const tr = await getJson(ctx, url, token);
        const list = (tr.data && tr.data.trend) || [];
        const byDate = {};
        list.forEach(x => { byDate[x.date] = Number(x.actual_cost !== undefined ? x.actual_cost : x.cost) || 0; });
        result.trend = [];
        for (let i = -6; i <= 0; i++) result.trend.push(byDate[beijingDate(i)] || 0);
      } catch (e) { result.trend = null; }
    }
    storeSet(ctx, cacheKey, JSON.stringify(result));
    return result;
  } catch (e) {
    const cached = storeGet(ctx, cacheKey);
    if (cached) {
      try { return { ...JSON.parse(cached), mode: "stale", error: String(e.message || e) }; } catch (err) {}
    }
    return { ...site, mode: "error", error: String((e && e.message) || e) };
  }
}

// MITM 抓取星驰 / OpenMinds 登录状态（和各自签到/领取模块共用同一套 storage key）
async function capture(ctx) {
  try {
    const host = (() => {
      try { return new URL(ctx.request.url).hostname; } catch (e) { return ""; }
    })();
    const site = SITES.find(s => !s.login && s.base.includes(host));
    if (!site) return;
    if (ctx.response) {
      let text = "";
      try {
        text = await ctx.response.text();
        const json = JSON.parse(text);
        const data = json && json.code === 0 ? json.data : null;
        if (data && data.access_token) {
          saveTokens(ctx, site, data.access_token, data.refresh_token, data.expires_in);
        }
      } catch (e) {}
      if (text) return { body: text };
      return;
    }
    const headers = ctx.request.headers;
    let auth = null;
    if (headers) {
      auth = typeof headers.get === "function"
        ? headers.get("Authorization")
        : headers.Authorization || headers.authorization;
    }
    if (auth && /^Bearer\s+/i.test(auth)) {
      const token = auth.replace(/^Bearer\s+/i, "").trim();
      if (token && token !== storeGet(ctx, site.key + "_auth_token")) {
        saveTokens(ctx, site, token, null, null);
      }
    }
  } catch (e) {}
}

function refreshAt(ctx) {
  const v = Number((ctx.env || {}).REFRESH_HOURS);
  const h = Number.isFinite(v) && v > 0 ? Math.min(24, Math.max(0.5, v)) : 1;
  return new Date(Date.now() + h * 3600000).toISOString();
}

function header(ctx, list) {
  const ts = Math.max(0, ...list.map(s => s.updatedAt || 0));
  const bad = list.some(s => s.mode !== "ok");
  return {
    type: "stack", direction: "row", alignItems: "center", gap: 5,
    children: [
      icon("dollarsign.circle.fill", C.accent, 13),
      T(String((ctx.env || {}).WIDGET_TITLE || "").trim() || "中转站余额", 13, C.text, "semibold"),
      { type: "spacer" },
      ...(bad ? [dot(C.warn)] : []),
      T("更新 " + fmtTime(ts), 10, C.dim),
    ],
  };
}

function siteRow(s, i, barW, detail) {
  const color = PALETTE[i % PALETTE.length];
  if (s.mode === "error") {
    return {
      type: "stack", direction: "column", alignItems: "start", gap: 4,
      children: [
        { type: "stack", direction: "row", alignItems: "center", gap: 5, children: [dot(C.fail), T(s.name, 12, C.text, "semibold"), { type: "spacer" }, T("失败", 10, C.fail, "semibold")] },
        T(s.error || "读取失败", 10, C.dim),
      ],
    };
  }
  return {
    type: "stack", direction: "column", alignItems: "start", gap: 4,
    children: [
      {
        type: "stack", direction: "row", alignItems: "center", gap: 5,
        children: [
          dot(s.mode === "ok" ? color : C.warn),
          T(s.name, 12, C.text, "semibold"),
          { type: "spacer" },
          T(money(s.balance), 14, C.text, "bold"),
          T("  今日 " + money(s.todayCost), 10, color, "semibold"),
          T("  新增 " + fmtGain(s), 10, gainColor(s), "semibold"),
        ],
      },
      { type: "image", src: barSvg(s.share || 0, color, barW, 4), width: barW, height: 4 },
      ...(detail ? [T(`今日 ${s.todayRequests} 次 · ${fmtTokens(s.todayTokens)} tokens · 累计 ${money(s.totalCost)}` +
        (s.mode === "stale" ? " · 缓存" : ""), 10, C.dim)] : []),
    ],
  };
}

function totals(list) {
  const ok = list.filter(s => s.mode !== "error");
  return {
    balance: ok.reduce((a, s) => a + (Number(s.balance) || 0), 0),
    today: ok.reduce((a, s) => a + (Number(s.todayCost) || 0), 0),
    requests: ok.reduce((a, s) => a + (Number(s.todayRequests) || 0), 0),
  };
}

function smallWidget(ctx, list) {
  const t = totals(list);
  return {
    type: "widget", padding: 14, gap: 6, backgroundGradient: bg(), refreshAfter: refreshAt(ctx),
    children: [
      { type: "stack", direction: "row", alignItems: "center", gap: 5, children: [icon("dollarsign.circle.fill", C.accent, 12), T("中转站余额", 12, C.text, "semibold"), { type: "spacer" }] },
      { type: "stack", direction: "column", alignItems: "start", gap: 0, children: [T("总余额", 9, C.dim, "medium"), T(money(t.balance), 24, C.text, "bold")] },
      { type: "spacer" },
      ...list.map((s, i) => ({
        type: "stack", direction: "row", alignItems: "center", gap: 5,
        children: [dot(s.mode === "error" ? C.fail : PALETTE[i % PALETTE.length]), T(s.name, 10, C.text, "medium"), { type: "spacer" },
          T(s.mode === "error" ? "--" : money(s.balance), 10, C.text, "semibold")],
      })),
      { type: "spacer" },
      T(`今日已用 ${money(t.today)} · ${t.requests} 次`, 10, C.accent, "semibold"),
    ],
  };
}

function mediumWidget(ctx, list) {
  const t = totals(list);
  return {
    type: "widget", padding: 12, gap: 5, backgroundGradient: bg(), refreshAfter: refreshAt(ctx),
    children: [
      header(ctx, list),
      ...list.map((s, i) => siteRow(s, i, 300, false)),
      { type: "spacer" },
      {
        type: "stack", direction: "row", alignItems: "center", gap: 5,
        children: [
          T("总余额 " + money(t.balance), 11, C.text, "bold"),
          { type: "spacer" },
          T(`今日已用 ${money(t.today)} · ${t.requests} 次`, 11, C.accent, "semibold"),
        ],
      },
    ],
  };
}

function largeWidget(ctx, list) {
  const t = totals(list);
  // 五站时压缩：去掉每站单独的近7天行，柱状图并到详情行右侧
  const compact = list.length > 4;
  return {
    type: "widget", padding: compact ? 14 : 16, gap: compact ? 7 : 10, backgroundGradient: bg(), refreshAfter: refreshAt(ctx),
    children: [
      header(ctx, list),
      {
        type: "stack", direction: "row", gap: 8,
        children: [
          glass([T("总余额", 10, C.dim, "medium"), T(money(t.balance), compact ? 17 : 20, C.text, "bold")], { flex: 1, padding: [8, 12], borderRadius: 16, gap: 2 }),
          glass([T("今日已用", 10, C.dim, "medium"), T(money(t.today), compact ? 17 : 20, C.accent, "bold")], { flex: 1, padding: [8, 12], borderRadius: 16, gap: 2 }),
          glass([T("今日请求", 10, C.dim, "medium"), T(String(t.requests), compact ? 17 : 20, C.text, "bold")], { flex: 1, padding: [8, 12], borderRadius: 16, gap: 2 }),
        ],
      },
      ...list.map((s, i) => {
        const color = PALETTE[i % PALETTE.length];
        const row = siteRow(s, i, 300, true);
        if (s.mode !== "error" && s.trend) {
          if (compact) {
            const detail = row.children[row.children.length - 1];
            row.children[row.children.length - 1] = {
              type: "stack", direction: "row", alignItems: "center", gap: 6,
              children: [
                detail,
                { type: "spacer" },
                T("近7天", 9, C.dim),
                { type: "image", src: trendSvg(s.trend, color, 70, 14), width: 70, height: 14 },
                T(money(s.trend.reduce((a, b) => a + b, 0)), 9, C.dim),
              ],
            };
          } else {
            row.children.push({
              type: "stack", direction: "row", alignItems: "center", gap: 6,
              children: [
                T("近7天", 9, C.dim),
                { type: "image", src: trendSvg(s.trend, color, 84, 18), width: 84, height: 18 },
                T(money(s.trend.reduce((a, b) => a + b, 0)), 9, C.dim),
              ],
            });
          }
        }
        return row;
      }),
      { type: "spacer" },
    ],
  };
}

function lockWidget(list, family) {
  const t = totals(list);
  if (family === "accessoryCircular") {
    return {
      type: "widget", padding: 4, gap: 1,
      children: [
        icon("dollarsign.circle.fill", C.accent, 14),
        T(money(t.balance), 11, C.text, "bold"),
        T("今日 " + money(t.today), 8, C.dim),
      ],
    };
  }
  return {
    type: "widget", padding: 4, gap: 2,
    children: [
      T("中转站 " + money(t.balance), 12, C.text, "semibold"),
      T(`今日已用 ${money(t.today)} · ${t.requests} 次`, 10, C.dim),
    ],
  };
}

export default async function (ctx) {
  if (ctx.request) return capture(ctx);
  const family = ctx.widgetFamily || "systemMedium";
  const withTrend = family === "systemLarge" || family === "systemExtraLarge";
  const list = await Promise.all(SITES.map(s => loadSite(ctx, s, withTrend)));
  const maxBalance = Math.max(0, ...list.map(s => Number(s.balance) || 0));
  list.forEach(s => { s.share = maxBalance > 0 ? (Number(s.balance) || 0) / maxBalance : 0; });
  if (family.startsWith("accessory")) return lockWidget(list, family);
  if (family === "systemSmall") return smallWidget(ctx, list);
  if (withTrend) return largeWidget(ctx, list);
  return mediumWidget(ctx, list);
}
