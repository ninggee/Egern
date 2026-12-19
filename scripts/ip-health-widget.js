// IP连通状态-大组件（重写版 2026-12-19）
// 原 kaifangshijie/Egern 仓库已 404，按原模块参数重写：
// 出口 IP / 健康分 / 原生·机房 / ASN / AI 与流媒体可用性。
// 数据源 ip-api.com（免费，无 key）；可用性为对应站点连通性探测。
const C={text:{light:"#000000",dark:"#FFFFFF"},dim:{light:"#3C3C4399",dark:"#EBEBF599"},ok:"#30D158",warn:"#FF9F0A",fail:"#FF453A",accent:"#0A84FF"};
function T(v,s,c,w="regular"){return{type:"text",text:String(v),font:{size:s,weight:w},textColor:c||C.text,maxLines:1,minScale:0.6};}
function bg(){return{type:"linear",colors:[{light:"#EEF4FF",dark:"#0B1530"},{light:"#F2FBF7",dark:"#06120E"}],stops:[0,1],startPoint:{x:0,y:0},endPoint:{x:1,y:1}};}
async function get(ctx,url,timeout=10000){
  const opt={headers:{"User-Agent":"Mozilla/5.0"},timeout};
  const policy=String((ctx.env||{}).POLICY||"").trim();
  if(policy)opt.policy=policy;
  return ctx.http.get(url,opt);
}
async function probe(ctx,url){
  try{const r=await get(ctx,url,8000);return r.status<500;}catch(e){return false;}
}
function maskIp(ip,mask){
  if(!mask)return ip;
  const p=ip.split(".");
  if(p.length===4)return p[0]+".*.*."+p[3];
  return ip.slice(0,9)+"…";
}
export default async function(ctx){
  const env=ctx.env||{};
  const mask=String(env.MASK_IP||"true")!=="false";
  const label=String(env.LABEL||"IP").trim()||"IP";
  const mins=Math.max(5,Number(env.REFRESH_MINUTES)||10);
  const refreshAfter=new Date(Date.now()+mins*60000).toISOString();
  let info=null;
  try{
    const r=await get(ctx,"http://ip-api.com/json/?fields=status,query,country,countryCode,regionName,city,isp,org,as,proxy,hosting,mobile");
    info=JSON.parse(await r.text());
    if(info.status!=="success")info=null;
  }catch(e){}
  if(!info){
    return{type:"widget",padding:14,backgroundGradient:bg(),refreshAfter,children:[
      T("IP连通状态",13,C.text,"semibold"),{type:"spacer"},
      T("检测失败，稍后重试",12,C.fail),{type:"spacer"},T(label,10,C.dim)]};
  }
  const [chatgpt,claude,netflix,youtube]=await Promise.all([
    probe(ctx,"https://chatgpt.com/"),probe(ctx,"https://claude.ai/"),
    probe(ctx,"https://www.netflix.com/"),probe(ctx,"https://www.youtube.com/")]);
  let score=100;
  if(info.hosting)score-=35;
  if(info.proxy)score-=25;
  if(!chatgpt)score-=10;
  if(!claude)score-=10;
  if(!netflix)score-=10;
  if(!youtube)score-=10;
  score=Math.max(0,score);
  const type=info.hosting?"机房":(info.mobile?"移动网络":"原生/住宅");
  const scoreColor=score>=80?C.ok:(score>=50?C.warn:C.fail);
  const dot=ok=>({type:"text",text:ok?"●":"○",font:{size:10},textColor:ok?C.ok:C.fail});
  const svc=(name,ok)=>({type:"stack",direction:"row",alignItems:"center",gap:3,children:[dot(ok),T(name,11)]});
  const family=ctx.widgetFamily||"systemMedium";
  if(family.startsWith("accessory")){
    return{type:"widget",padding:4,gap:1,refreshAfter,children:[
      T(score+"分",16,scoreColor,"bold"),T(type,10,C.dim)]};
  }
  const rows=[
    {type:"stack",direction:"row",alignItems:"center",gap:5,children:[
      {type:"image",src:"sf-symbol:shield.checkered",width:13,height:13,color:C.accent},
      T("IP连通状态",13,C.text,"semibold"),{type:"spacer"},
      T(score+" 分",(family==="systemLarge"||family==="systemExtraLarge")?20:13,scoreColor,"bold")]},
    T(maskIp(info.query,mask),family==="systemSmall"?15:((family==="systemLarge"||family==="systemExtraLarge")?26:18),C.text,"bold"),
    T([info.country,info.regionName,info.city].filter(Boolean).join(" · "),11,C.dim),
    T(type+" · "+(info.as||""),11,C.dim),
  ];
  if(family!=="systemSmall"){
    rows.push(T(info.isp||info.org||"",11,C.dim));
    rows.push({type:"stack",direction:"row",gap:10,children:[
      svc("ChatGPT",chatgpt),svc("Claude",claude),svc("Netflix",netflix),svc("YouTube",youtube)]});
  }
  if(family==="systemLarge"||family==="systemExtraLarge"){
    rows.push(T("代理 "+(info.proxy?"是":"否")+" · 机房 "+(info.hosting?"是":"否")+" · 移动网络 "+(info.mobile?"是":"否"),12,C.dim));
    rows.push(T("组织 "+(info.org||"-"),12,C.dim));
  }
  rows.push({type:"spacer"});
  rows.push({type:"stack",direction:"row",children:[T(new Date().toLocaleTimeString("zh-CN",{hour:"2-digit",minute:"2-digit"}),10,C.dim),{type:"spacer"},T(label,10,C.dim)]});
  return{type:"widget",padding:14,gap:5,backgroundGradient:bg(),refreshAfter,children:rows};
}
