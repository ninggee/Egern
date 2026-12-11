// KeyRuo（KEY RUO）每日签到兑换 — Egern 原生脚本（schedule / generic 共用）
//
// 这个站站内签到没开启（2026-12-10 实测 enabled=false），签到只能在
// TG 机器人 @keyruobot 点按钮领兑换码。全自动分工：
//   VPS userbot（Telethon）每天点按钮领码，存好后经 Cloudflare Tunnel
//   在 https://keyruo.ninggee.cc.cd/code 提供（Header X-Secret 鉴权）；
//   状态里可能还有 extra_codes（比如新人礼包码），一并兑换；
//   本脚本定时取码，用邮箱密码登录网站后调兑换接口：
//   POST https://keyruo.com/api/v1/auth/login   {email, password}
//   POST https://keyruo.com/api/v1/auth/refresh {refresh_token}
//   POST https://keyruo.com/api/v1/redeem {code}  Authorization: Bearer <token>
// 2026-12-11 改版：新网站账号是邮箱+密码注册的，不再需要 MITM 抓取
// 登录状态（旧 Linux DO 版的抓取逻辑已删除）。存储键也换成 keyruo2_*，
// 旧账号抓到的 token 和已兑换日期不会干扰新账号。
// 凭据只来自模块参数（ctx.env），不写死在脚本里。登录拿到的 token 存
// ctx.storage，下次先复用、过期先 refresh、还不行才重新登录。
// 模块参数 Secret 填 VPS 上 config.json 里生成的 secret（只存手机本地）。
//
// 定时运行：兑换成功 / 失败才通知，今日已兑换静默；
// 手动运行（generic，无 ctx.cron）：任何结果都通知，方便测试。

const BASE = "https://keyruo.com";
const K_TOKEN = "keyruo2_auth_token";
const K_REFRESH = "keyruo2_refresh_token";
const K_EXPIRES = "keyruo2_token_expires_at";
const K_EMAIL = "keyruo2_account_email";
const K_NOTIFIED = "keyruo2_last_notified";
const K_PENDING = "keyruo2_pending_notify";
const K_REDEEMED_DATE = "keyruo2_redeemed_date";
const K_EXTRA_DONE = "keyruo2_extra_done";
const CODE_URL = "https://keyruo.ninggee.cc.cd/code";
const ACK_URL = "https://keyruo.ninggee.cc.cd/ack";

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

// extra_codes 处理记录只存简单哈希，不把兑换码明文留在 storage 里
function codeMark(code) {
  let h = 5381;
  const s = String(code);
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return s.length + ":" + h.toString(16);
}

export default async function (ctx) {
  const env = ctx.env || {};
  const email = String(env.KEYRUO_EMAIL || "").trim();
  const password = String(env.KEYRUO_PASSWORD || "");
  const secret = String(env.KEYRUO_SECRET || "").trim();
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

  // 早上那轮（08:10）先补发夜间存下的通知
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

  function saveTokens(data) {
    if (!data || !data.access_token) return null;
    storeSet(ctx, K_TOKEN, data.access_token);
    if (data.refresh_token) storeSet(ctx, K_REFRESH, data.refresh_token);
    if (data.expires_in) {
      storeSet(ctx, K_EXPIRES, String(Date.now() + Number(data.expires_in) * 1000));
    }
    if (email) storeSet(ctx, K_EMAIL, email);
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
      throw new Error("账号开了两步验证（2FA），脚本无法自动登录，请关掉 2FA 或手动兑换");
    }
    if (!data || !data.access_token) {
      const msg = (json && json.message) || ("HTTP " + resp.status);
      throw new Error("登录失败：" + msg + "（检查模块参数里的 Email / Password）");
    }
    return saveTokens(data);
  }

  async function refresh() {
    const rt = storeGet(ctx, K_REFRESH);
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
    const savedEmail = storeGet(ctx, K_EMAIL);
    const token = storeGet(ctx, K_TOKEN);
    const expires = Number(storeGet(ctx, K_EXPIRES) || 0);
    // 换了账号就不用旧 token；提前 5 分钟视为过期
    if (token && (!email || !savedEmail || savedEmail === email)) {
      if (expires > Date.now() + 300000) return token;
      const refreshed = await refresh();
      if (refreshed) return refreshed;
    }
    return login();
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
    if (!secret) {
      fail("还没填 Secret：打开模块设置，把 VPS 生成的 Secret 填上再运行", "no-secret");
      return;
    }
    if ((!email || !password) && !storeGet(ctx, K_TOKEN)) {
      fail("还没填账号：打开模块设置，把 Email 和 Password 填上再运行", "no-credentials");
      return;
    }

    // 1) 从 VPS 取今日兑换码（可能还带 extra_codes，比如新人礼包码）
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

    const dailyDone = storeGet(ctx, K_REDEEMED_DATE) === today || codeState.redeemed_date === today;
    const dailyCode = !dailyDone && codeState.date === today && codeState.code
      ? String(codeState.code) : null;

    let extraDone = [];
    try { extraDone = JSON.parse(storeGet(ctx, K_EXTRA_DONE) || "[]"); } catch (e) {}
    if (!Array.isArray(extraDone)) extraDone = [];
    const extraCodes = [];
    const seen = {};
    for (const c of Array.isArray(codeState.extra_codes) ? codeState.extra_codes : []) {
      const code = String(c || "").trim();
      if (!code || code === dailyCode || seen[code]) continue;
      seen[code] = true;
      if (extraDone.indexOf(codeMark(code)) === -1) extraCodes.push(code);
    }

    if (!dailyCode && extraCodes.length === 0) {
      if (dailyDone) {
        storeSet(ctx, K_REDEEMED_DATE, today);
        console.log("[KeyRuo签到] 今日兑换码已兑换");
        if (manual) notify("KeyRuo 每日签到", "今日兑换码已兑换");
        return;
      }
      const why = codeState.status === "already_no_code"
        ? "今天已在 TG 签过但 VPS 没拿到码（可能手动签的），去机器人看看"
        : "VPS 还没领到今日兑换码，等下一次定时或手动运行再试";
      fail(why, "no-code-yet");
      return;
    }

    // 2) 邮箱密码登录（或复用 / 续期 token）后兑换
    let token = await getToken();
    if (!token) {
      fail("拿不到登录 token，请检查模块参数里的 Email / Password", "no-token");
      return;
    }

    async function redeem(code) {
      let r = await api("/api/v1/redeem", "POST", token, { code: code });
      if (r.status === 401) {
        // token 被服务端作废：先 refresh，再不行重新登录，只重试一次
        token = (await refresh()) || (await login());
        if (!token) return { ok: false, already: false, msg: "登录已过期且自动续期失败，请检查 Email / Password" };
        r = await api("/api/v1/redeem", "POST", token, { code: code });
      }
      const msg = (r.json && r.json.message) || "";
      const already = /已兑换|已使用|already|used|redeemed/i.test(msg);
      const ok = (r.json && r.json.code === 0) || already;
      return { ok: !!ok, already: already, msg: msg || ("HTTP " + r.status) };
    }

    let dailyOk = false;
    let dailyAlready = false;
    let dailyError = "";
    if (dailyCode) {
      const r = await redeem(dailyCode);
      dailyOk = r.ok;
      dailyAlready = r.already;
      if (!r.ok) dailyError = r.msg;
    }

    let extraOk = 0;
    let extraAlready = 0;
    const extraErrors = [];
    for (const code of extraCodes) {
      const r = await redeem(code);
      if (r.ok) {
        extraOk++;
        if (r.already) extraAlready++;
        extraDone.push(codeMark(code));
      } else {
        extraErrors.push(r.msg);
      }
    }
    if (extraOk > 0) storeSet(ctx, K_EXTRA_DONE, JSON.stringify(extraDone.slice(-50)));

    if (dailyCode && !dailyOk && extraOk === 0) {
      fail("兑换失败：" + dailyError + (extraErrors.length ? "；附加码也失败：" + extraErrors[0] : ""));
      return;
    }
    if (!dailyCode && !dailyDone && extraOk === 0) {
      fail("附加兑换码兑换失败：" + (extraErrors[0] || "未知错误"));
      return;
    }

    // 只有每日码真的兑掉（或已被使用）才记已兑换日期并回 ack 给 VPS
    if (dailyOk) {
      storeSet(ctx, K_REDEEMED_DATE, today);
      try {
        await ctx.http.post(ACK_URL, {
          headers: { "X-Secret": secret, "Content-Type": "application/json" },
          body: { date: today },
          timeout: 10000,
        });
      } catch (e) {}
    }

    const parts = [];
    if (dailyOk) {
      let s = dailyAlready ? "今日兑换码已兑换" : "签到兑换成功";
      if (codeState.points) s += " +" + codeState.points + " 积分";
      if (codeState.streak) s += "，连续签到 " + codeState.streak + " 天";
      parts.push(s);
    } else if (dailyCode) {
      parts.push("每日码兑换失败：" + dailyError);
    } else if (!dailyDone) {
      parts.push("今日每日码还没领到");
    }
    if (extraOk > 0) {
      parts.push("附加码已兑换 " + extraOk + " 个" + (extraAlready ? "（其中 " + extraAlready + " 个此前已使用）" : ""));
    }
    if (extraErrors.length) parts.push("附加码失败 " + extraErrors.length + " 个：" + extraErrors[0]);
    const total = (dailyOk ? 1 : 0) + extraOk;
    if (total > 1) parts.push("本次共兑换 " + total + " 个码");

    try {
      const me = await api("/api/v1/auth/me", "GET", token);
      const balance = me.data && (me.data.balance !== undefined ? me.data.balance
        : me.data.user && me.data.user.balance);
      if (balance !== undefined && balance !== null && Number.isFinite(Number(balance))) {
        parts.push("当前余额 $" + money(balance));
      }
    } catch (e) {}

    const body = parts.join("，");
    console.log("[KeyRuo签到] " + body);
    notify(dailyCode && !dailyOk ? "KeyRuo 每日签到失败" : "KeyRuo 每日签到", body,
      dailyCode && !dailyOk ? "daily-fail" : undefined);
  } catch (e) {
    fail(String((e && e.message) || e));
  }
}
