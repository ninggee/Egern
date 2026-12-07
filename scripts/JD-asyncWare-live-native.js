// 京东商品页 — 去掉 asyncWare 响应里「直播讲解」的 liveInfo
// 对应 Surge 里的 response-body-json-jq：
//   .mergePatches |= map(if (.data.liveInfo.controlByLiveIcon.newfloatMsg.text? == "直播讲解"
//     or .data.liveInfo.firstFloatMsg? == "直播讲解") then del(.data.liveInfo) else . end)
export default async function (ctx) {
  const body = await ctx.response.text();
  let obj;
  try {
    obj = JSON.parse(body);
  } catch (_) {
    return;
  }
  if (!obj || !Array.isArray(obj.mergePatches)) return;
  let changed = false;
  for (const p of obj.mergePatches) {
    const li = p && p.data && p.data.liveInfo;
    if (!li || typeof li !== "object") continue;
    const t1 =
      li.controlByLiveIcon &&
      li.controlByLiveIcon.newfloatMsg &&
      li.controlByLiveIcon.newfloatMsg.text;
    const t2 = li.firstFloatMsg;
    if (t1 === "直播讲解" || t2 === "直播讲解") {
      delete p.data.liveInfo;
      changed = true;
    }
  }
  if (!changed) return;
  return { body: JSON.stringify(obj) };
}
