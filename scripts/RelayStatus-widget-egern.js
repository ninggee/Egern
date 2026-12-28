// 中转站状态小组件（Egern 原生版）
// 数据源：用户 VPS 上的 relay_monitor 每小时判定（TG 群消息 + AI 总结），
// 经 Cloudflare Tunnel 暴露只读 JSON。组件只负责拉取和渲染。
// 状态：可用（绿）/ 不稳定（橙）/ 拉闸（红）/ 未知（灰）；
// pending 表示低置信翻转候选，下一轮判定确认后才翻转。
const C = {
  text: { light: "#000000", dark: "#FFFFFF" },
  dim: { light: "#3C3C4399", dark: "#EBEBF599" },
  ok: "#30D158", warn: "#FF9F0A", fail: "#FF453A", grey: "#8E8E93", accent: "#0A84FF",
};
const STATUS = {
  available: { cn: "可用", color: C.ok },
  unstable: { cn: "不稳定", color: C.warn },
  down: { cn: "拉闸", color: C.fail },
  unknown: { cn: "未知", color: C.grey },
};
function T(v, s, c, w = "regular", lines = 1) {
  return { type: "text", text: String(v), font: { size: s, weight: w },
           textColor: c || C.text, maxLines: lines, minScale: 0.6 };
}
function bg() {
  return { type: "linear",
           colors: [{ light: "#EEF4FF", dark: "#0B1530" }, { light: "#F2FBF7", dark: "#06120E" }],
           stops: [0, 1], startPoint: { x: 0, y: 0 }, endPoint: { x: 1, y: 1 } };
}
function dot(color) {
  return { type: "text", text: "●", font: { size: 10 }, textColor: color };
}
function refreshAt(ctx) {
  // 后端每小时 :37 判定，约 :39 出结果；组件对齐到每小时 :42 刷新。
  // REFRESH_MINUTES 参数填了则按固定间隔。
  const mins = Number((ctx.env || {}).REFRESH_MINUTES);
  const now = new Date();
  if (mins > 0) return new Date(now.getTime() + Math.max(5, mins) * 60000).toISOString();
  const next = new Date(now);
  next.setMinutes(42, 0, 0);
  if (next <= now) next.setHours(next.getHours() + 1);
  return next.toISOString();
}
async function fetchStatus(ctx) {
  const env = ctx.env || {};
  const url = String(env.API_URL || "").trim() || "https://relay.ninggee.cc.cd/status.json";
  const policy = String(env.POLICY || "").trim();
  const attempts = policy ? [{ policy }] : [{}, { policy: "DIRECT" }];
  let lastErr = null;
  for (const opt of attempts) {
    try {
      const r = await ctx.http.get(url, { headers: { "User-Agent": "Egern-RelayStatus" },
                                          timeout: 15000, ...opt });
      const data = JSON.parse(await r.text());
      if (data && Array.isArray(data.stations)) return data;
      lastErr = new Error("bad payload");
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error("fetch failed");
}
function statusOf(s) { return STATUS[s.status] || STATUS.unknown; }
function pendingMark(s) {
  if (!s.pending || s.pending === s.status) return "";
  const p = STATUS[s.pending];
  return p ? ` →${p.cn}?` : "";
}
function header(data, title) {
  const counts = { available: 0, unstable: 0, down: 0, unknown: 0 };
  data.stations.forEach(s => { counts[s.status in counts ? s.status : "unknown"]++; });
  const parts = [];
  if (counts.available) parts.push(counts.available + "可用");
  if (counts.unstable) parts.push(counts.unstable + "不稳");
  if (counts.down) parts.push(counts.down + "拉闸");
  if (counts.unknown) parts.push(counts.unknown + "未知");
  const upd = data.updated_at ? data.updated_at.slice(5, 16).replace("T", " ") : "";
  return { type: "stack", direction: "row", alignItems: "center", gap: 5, children: [
    { type: "image", src: "sf-symbol:antenna.radiowaves.left.and.right",
      width: 13, height: 13, color: C.accent },
    T(title, 13, C.text, "semibold"),
    { type: "spacer" },
    T(parts.join(" · ") + (data.stale ? " · 数据旧" : ""), 10, data.stale ? C.fail : C.dim, "medium"),
    ...(upd ? [T(upd, 10, C.dim)] : []),
  ] };
}
function row(s, detail) {
  const st = statusOf(s);
  const children = [
    { type: "stack", direction: "row", alignItems: "center", gap: 5, children: [
      dot(st.color), T(s.name, 12, C.text, "semibold"), { type: "spacer" },
      T(st.cn + pendingMark(s), 11, st.color, "semibold"),
    ] },
  ];
  if (detail && s.summary) children.push(T(s.summary, 10, C.dim, "regular", detail));
  return { type: "stack", direction: "column", alignItems: "start", gap: 2, children };
}
export default async function (ctx) {
  const env = ctx.env || {};
  const title = String(env.WIDGET_TITLE || "").trim() || "中转站状态";
  const family = ctx.widgetFamily || "systemMedium";
  let data = null;
  try { data = await fetchStatus(ctx); } catch (e) {}
  if (!data) {
    return { type: "widget", padding: 14, gap: 5, backgroundGradient: bg(),
             refreshAfter: refreshAt(ctx), children: [
      T(title, 13, C.text, "semibold"), { type: "spacer" },
      T("拉取失败，检查后端或网络", 12, C.fail), { type: "spacer" },
      T("relay.ninggee.cc.cd", 10, C.dim)] };
  }
  if (family.startsWith("accessory")) {
    const counts = { available: 0, unstable: 0, down: 0 };
    data.stations.forEach(s => { if (s.status in counts) counts[s.status]++; });
    const line = `${counts.available}可用 ${counts.unstable}不稳 ${counts.down}拉闸`;
    if (family === "accessoryCircular") {
      return { type: "widget", padding: 4, gap: 1, refreshAfter: refreshAt(ctx), children: [
        { type: "image", src: "sf-symbol:antenna.radiowaves.left.and.right",
          width: 14, height: 14, color: C.accent },
        T(line, 9, C.text, "bold")] };
    }
    return { type: "widget", padding: 4, gap: 2, refreshAfter: refreshAt(ctx), children: [
      T(title, 12, C.text, "semibold"), T(line, 10, C.dim)] };
  }
  const detail = family === "systemSmall" ? 0
    : (family === "systemLarge" || family === "systemExtraLarge") ? 2 : 1;
  return { type: "widget", padding: 14, gap: detail ? 7 : 5,
           backgroundGradient: bg(), refreshAfter: refreshAt(ctx), children: [
    header(data, title),
    ...data.stations.map(s => row(s, detail)),
    { type: "spacer" },
    T("TG群消息 AI判定 · 每小时更新", 9, C.dim),
  ] };
}
