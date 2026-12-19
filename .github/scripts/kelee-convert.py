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
        d={op.lower(): [parse_rule(p) if re.match(r'^(AND|OR|NOT),',p.strip()) else parse_simple(p, None) for p in parts]}
        if policy: d["policy"]=policy
        return d
    return parse_simple(s, None)

def parse_simple(s, _):
    parts=[p.strip() for p in s.split(",")]
    typ=parts[0].lower().replace("-","_")
    d={typ: {"match": parts[1]}}
    if len(parts)>2 and parts[2] in ("REJECT","DIRECT","PROXY"):
        d["policy"]=parts[2]
    if "no-resolve" in parts: d[typ]["no_resolve"]=True
    return d

# fix: nested simple rules inside AND/OR should not carry policy; top-level must
EXTRA=[  # meilidi 去广告补充中可莉未覆盖的 6 条 (2026-12-19)
 "pangolin-sdk-toutiao.com","kuaishouzt.com","cpro.baidu.com",
 "ads.service.kugou.com","mediav.com","admaster.com.cn"]
out_rules=[]
removed=0
for r in rules:
    if "tmead" in r:
        removed+=1; continue
    out_rules.append(parse_rule(r))
for d in EXTRA:
    out_rules.append({"domain_suffix":{"match":d},"policy":"REJECT"})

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
 "mitm":{"hostnames":{"includes":["video-dsp.pddpic.com","t-dsp.pinduoduo.com","images.pinduoduo.com"]}},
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
