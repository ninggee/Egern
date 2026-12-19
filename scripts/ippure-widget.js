// IPPure 纯净度检测 — Egern 小组件版（2026-12-19）
// 数据源 https://my.ippure.com/v1/info，字段与风险分级照 Orion 原脚本
// （OrionG-hub/Script-Lib module/ippure），仅把 Surge Panel 输出改成 Egern widget。
const C={text:{light:"#000000",dark:"#FFFFFF"},dim:{light:"#3C3C4399",dark:"#EBEBF599"}};
function T(v,s,c,w="regular"){return{type:"text",text:String(v),font:{size:s,weight:w},textColor:c||C.text,maxLines:1,minScale:0.6};}
function bg(){return{type:"linear",colors:[{light:"#EEF4FF",dark:"#0B1530"},{light:"#F2FBF7",dark:"#06120E"}],stops:[0,1],startPoint:{x:0,y:0},endPoint:{x:1,y:1}};}
function flag(code){if(!code||!/^[A-Za-z]{2}$/.test(code))return"";const u=code.toUpperCase();return String.fromCodePoint(0x1f1e6+u.charCodeAt(0)-65,0x1f1e6+u.charCodeAt(1)-65);}
function riskMeta(score){
  if(typeof score!=="number"||Number.isNaN(score))return{label:"未知",color:"#8E8E93",icon:"questionmark.circle.fill"};
  if(score<=15)return{label:"极度纯净",color:"#22C55E",icon:"checkmark.shield.fill"};
  if(score<=30)return{label:"纯净",color:"#34C759",icon:"checkmark.shield.fill"};
  if(score<=50)return{label:"中等风险",color:"#F59E0B",icon:"exclamationmark.shield.fill"};
  if(score<=75)return{label:"较高风险",color:"#F97316",icon:"exclamationmark.shield.fill"};
  return{label:"极高风险",color:"#EF4444",icon:"xmark.shield.fill"};
}
export default async function(ctx){
  const env=ctx.env||{};
  const title=String(env.TITLE||"IPPure").trim()||"IPPure";
  const timeout=Math.min(14,Math.max(2,Number(env.TIMEOUT)||8))*1000;
  const showTz=/^(?:1|true|yes|on)$/i.test(String(env.SHOW_TIMEZONE||""));
  const refreshAfter=new Date(Date.now()+10*60000).toISOString();
  let data=null;
  try{
    const opt={headers:{Accept:"application/json","Cache-Control":"no-cache"},timeout};
    const policy=String(env.POLICY||"").trim();
    if(policy)opt.policy=policy;
    const r=await ctx.http.get("https://my.ippure.com/v1/info",opt);
    if(r.status===200)data=JSON.parse(await r.text());
  }catch(e){}
  if(!data){
    return{type:"widget",padding:14,backgroundGradient:bg(),refreshAfter,children:[
      T(title,13,C.text,"semibold"),{type:"spacer"},T("检测失败",12,"#EF4444"),{type:"spacer"}]};
  }
  const risk=riskMeta(data.fraudScore);
  const scoreText=typeof data.fraudScore==="number"?data.fraudScore+"分":"未知";
  const attrs=[
    typeof data.isResidential==="boolean"?(data.isResidential?"住宅 IP":"机房 IP"):"",
    typeof data.isBroadcast==="boolean"?(data.isBroadcast?"广播 IP":"原生 IP"):"",
  ].filter(Boolean).join(" · ")||"未知";
  const loc=[data.country,(data.city||data.region)!==data.country?(data.city||data.region):""].filter(Boolean).join(" · ");
  const asn=data.asn?("AS"+data.asn+(data.asOrganization?" "+data.asOrganization:"")):(data.asOrganization||"未知");
  const family=ctx.widgetFamily||"systemMedium";
  if(family.startsWith("accessory")){
    return{type:"widget",padding:4,gap:1,refreshAfter,children:[T(scoreText,16,risk.color,"bold"),T(risk.label,10,C.dim)]};
  }
  const big=family==="systemLarge"||family==="systemExtraLarge";
  const rows=[
    {type:"stack",direction:"row",alignItems:"center",gap:5,children:[
      {type:"image",src:"sf-symbol:"+risk.icon,width:13,height:13,color:risk.color},
      T(title,13,C.text,"semibold"),{type:"spacer"},
      T(scoreText+" "+risk.label,big?16:12,risk.color,"bold")]},
    T((flag(data.countryCode)?flag(data.countryCode)+" ":"")+(data.ip||"未知"),family==="systemSmall"?14:(big?24:17),C.text,"bold"),
    T("位置 "+(loc||"未知"),big?13:11,C.dim),
    T("属性 "+attrs,big?13:11,C.dim),
  ];
  if(family!=="systemSmall")rows.push(T("ASN "+asn,big?13:11,C.dim));
  if(big&&showTz&&data.timezone)rows.push(T("时区 "+data.timezone,12,C.dim));
  rows.push({type:"spacer"});
  rows.push(T(new Date().toLocaleTimeString("zh-CN",{hour:"2-digit",minute:"2-digit"}),10,C.dim));
  return{type:"widget",padding:14,gap:5,backgroundGradient:bg(),refreshAfter,children:rows};
}
