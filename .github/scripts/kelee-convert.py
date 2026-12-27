import re, sys, urllib.request, datetime
URL="https://kelee.one/Tool/Loon/Lpx/BlockAdvertisers.lpx"
req=urllib.request.Request(URL, headers={"User-Agent":"Egern/1.0"})
text=urllib.request.urlopen(req, timeout=20).read().decode("utf-8")
meta={}
section=None; rules=[]; rewrites=[]
for line in text.splitlines():
    line=line.strip()
    if line.startswith("#!") and "=" in line:
        k,v=line[2:].split("=",1); meta[k]=v
    elif line.startswith("#"): continue  # skip comment lines in any section
    elif line=="[Rule]": section="rule"
    elif line=="[Rewrite]": section="rewrite"
    elif line.startswith("["): section=None
    elif not line: continue
    elif section=="rule": rules.append(line)
    elif section=="rewrite": rewrites.append(line)

def parse_rule(s):
    # returns dict for yaml emission
    s=s.strip()
    m=re.match(r'^(AND|OR|NOT),\s*\((.*)\),\s*([A-Z-]+)$', s) or re.match(r'^(AND|OR|NOT),\s*\((.*)\)$', s)
    if m:
        op, inner = m.group(1), m.group(2)
        policy = m.group(3) if m.lastindex and m.lastindex>=3 else None
        # split top-level parenthesized groups
        parts=[]; depth=0; start=None
        for i,ch in enumerate(inner):
            if ch=='(':
                if depth==0: start=i
                depth+=1
            elif ch==')':
                depth-=1
                if depth==0: parts.append(inner[start+1:i])
        inner={"match":[parse_rule(p) if re.match(r'^(AND|OR|NOT),',p.strip()) else parse_simple(p, None) for p in parts]}
        if policy: inner["policy"]=policy
        return {op.lower(): inner}
    return parse_simple(s, None)

def parse_simple(s, _):
    parts=[p.strip() for p in s.split(",")]
    typ=parts[0].lower().replace("-","_")
    inner={"match": parts[1]}
    if len(parts)>2 and parts[2] in ("REJECT","DIRECT","PROXY"):
        inner["policy"]=parts[2]
    if "no-resolve" in parts: inner["no_resolve"]=True
    return {typ: inner}

# fix: nested simple rules inside AND/OR should not carry policy; top-level must
EXTRA=[  # meilidi 去广告补充中可莉未覆盖的 6 条 (2026-12-19)
 "kuaishouzt.com","cpro.baidu.com",
 "ads.service.kugou.com","mediav.com","admaster.com.cn"]
out_rules=[]
removed=0
for r in rules:
    if "tmead" in r:
        removed+=1; continue
    if any(k in r for k in ("pangolin","pangle.io","open.e.kuaishou","gdt.qq.com")):
        removed+=1; continue  # 三联盟改 jq 伪造无填充，不再 REJECT (2026-12-19)
    out_rules.append(parse_rule(r))
for d in EXTRA:
    out_rules.append({"domain_suffix":{"match":d,"policy":"REJECT"}})

import yaml
desc = meta.get("desc","").replace("\\n","\n")
doc={
 "name":"广告平台拦截器（无tmead）",
 "description": f"同步自可莉上游 {meta.get('date','')}，已移除 tmead.y.qq.com/tmeadbak/tmeadcomm 三条（QQ音乐广告金币用）。\n"+desc,
 "open_url":"",
 "author":meta.get("author",""),
 "homepage":meta.get("homepage",""),
 "icon":meta.get("icon",""),
 "dns":{},
 "rules":out_rules,
 "rewrites":[],
 "body_rewrites":[{"response_jq":{
   "match":r"^https?:\/\/(api-access\.pangolin-sdk-toutiao\.com\/api\/ad\/union\/sdk\/get_ads|open\.e\.kuaishou\.com\/rest\/e\/v3\/open\/univ|mi\.gdt\.qq\.com\/gdt_mview\.fcg)",
   "filter":'if has("message") then {"request_id":"F5617E54-3FF4-4052-9B09-4227D09B5105","status_code":20001,"reason":112} elif has("ret") and .ret == 0 then .ret = 102006 elif has("result") and .result == 1 then .result = 40003 else . end'}}],
 "mitm":{"hostnames":{"includes":["video-dsp.pddpic.com","t-dsp.pinduoduo.com","images.pinduoduo.com","api-access.pangolin-sdk-toutiao.com","open.e.kuaishou.com","mi.gdt.qq.com"]}},
}
for rw in rewrites:
    m=re.match(r'request if \$\{url\} ~= /(.+)/i then reject\((\d+)\)', rw)
    if m:
        pat, code = m.groups()
        pat=pat.replace("\\/","/")
        doc["rewrites"].append({"match":"(?i)^"+pat if not pat.startswith("^") else "(?i)"+pat,
                                 "actions":[{"respond":{"status":int(code)}}]})
out=sys.argv[1]
with open(out,"w") as f:
    yaml.safe_dump(doc,f,allow_unicode=True,sort_keys=False,width=1000)
print(f"rules={len(out_rules)} removed_tmead={removed} rewrites={len(doc['rewrites'])} upstream_date={meta.get('date')}")

# --- 额外同步：流媒体去广告两个模块去 tmead (2026-12-19) ---
import os
EXTRA_SYNC=[
 ("https://raw.githubusercontent.com/Repcz/Tool/refs/heads/X/Egern/Rules/Ads_AWAvenue.yaml","modules/Ads_AWAvenue-no-tmead.yaml"),
 ("https://raw.githubusercontent.com/jnlaoshu/MySelf/refs/heads/main/Egern/Module/VideoAdBlock.yaml","modules/VideoAdBlock-no-tmead.yaml"),
]
if os.environ.get("SYNC_ALL"):
    for url,path in EXTRA_SYNC:
        req=urllib.request.Request(url,headers={"User-Agent":"Egern/1.0"})
        t=urllib.request.urlopen(req,timeout=20).read().decode("utf-8")
        lines=[l for l in t.splitlines() if "tmead" not in l]
        with open(path,"w") as f: f.write("\n".join(lines)+"\n")
        print(path,"lines",len(lines))
