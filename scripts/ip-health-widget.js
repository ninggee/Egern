// IP 健康小组件 · Egern 通用脚本 (generic) v72
// 数据来源:
//   报告: /api/report/self (当前出口) 或 /api/report/<IP>
//   AI 检测: 与网页版同款做法 — 直接请求每家 AI 服务的
//           /cdn-cgi/trace, 读出它们看到的出口 IP 与国家, 再对照不服务地区名单
//           (Gemini 没有 trace 接口, 分层测: 第 1 层 POST batchexecute RPC
//            (FdrFJe 再 K4WWud), 有对应 RPC 名且不是错误判绿, 400/403 或
//            [["er" 或“异常流量”判红; 第 2 层 POST 发不出去才 GET /app,
//            302/403/429 判红, 200 还要读正文 — 有“异常流量”判红 (拦截页本身
//            就是 200, 只看状态码会假绿), 有 Gemini 判绿, 读不动或空正文掉回黄
//            (v59 改的, v58 读不动判绿是错的); 第 3 层两层都拿不到才按地区推断。
//            不用 robots.txt / favicon / google.com 代替: 它们即使 IP 被拦也照常
//            返回, 会造成“打不开还绿”)
//   流媒体: 与网页版同款做法 — 直接请求各家 favicon 测连通
//           (6 秒超时), 地区按国际出口推断, Crunchyroll / 巴哈姆特动画疯
//           有出口回显接口, 读到的地区标“实测”
// 注意: 网页版检测只能确认连通与出口地区, Netflix 完整解锁还是仅自制剧,
//       需要在服务器上实测, 小组件也一样。
//
// 环境变量 (在小组件 / 模块的 Env 里改, 全部可选):
//   POLICY          - 走哪个策略组, 如 "美国节点" / "自动选择"; 留空 = 按 Egern 分流走
//                   (留空时每家服务按你自己的分流规则走, 不同服务可能走不同出口,
//                    和网页版在浏览器里测的结果一样)
//   IP              - 指定查某个 IP, 如 149.7.2.120; 留空 = 查当前出口 IP
//   MASK_IP         - "true" (默认) 遮住 IP 中间段, "false" 显示完整 IP
//   REFRESH_MINUTES - 刷新间隔(分钟), 默认 10
//   LABEL           - 右下角显示的名称, 默认 "IP"

export default async function (ctx) {
  const env = (ctx && ctx.env) || {};
  const policy = (env.POLICY || '').trim();
  const fixedIp = (env.IP || '').trim();
  const maskIp = (env.MASK_IP || 'true') !== 'false';
  const refreshMin = Math.min(120, Math.max(5, parseInt(env.REFRESH_MINUTES || '10', 10) || 10));
  const label = (env.LABEL || 'IP').trim() || 'IP';
  const family = ctx.widgetFamily || 'systemMedium';

  const now = new Date();
  const refreshAfter = new Date(now.getTime() + refreshMin * 60 * 1000).toISOString();
  const httpOpts = (timeout) => {
    const o = { timeout };
    if (policy) o.policy = policy;
    return o;
  };

  const COUNTRY = {
    US: '美国', CN: '中国', HK: '香港', TW: '台湾', JP: '日本', KR: '韩国',
    SG: '新加坡', GB: '英国', DE: '德国', FR: '法国', NL: '荷兰', AU: '澳大利亚',
    CA: '加拿大', RU: '俄罗斯', IN: '印度', BR: '巴西', ID: '印度尼西亚',
    MY: '马来西亚', TH: '泰国', VN: '越南', PH: '菲律宾', IT: '意大利',
    ES: '西班牙', SE: '瑞典', CH: '瑞士', NO: '挪威', FI: '芬兰', DK: '丹麦',
    PL: '波兰', TR: '土耳其', AE: '阿联酋', IL: '以色列', NZ: '新西兰',
    MX: '墨西哥', AR: '阿根廷', CL: '智利', ZA: '南非', EG: '埃及',
    UA: '乌克兰', IE: '爱尔兰', AT: '奥地利', BE: '比利时', CZ: '捷克',
    PT: '葡萄牙', GR: '希腊',
  };
  const TYPE_LABEL = { hosting: '机房/云', residential: '家宽', mobile: '移动', corporate: '企业', unknown: '未知类型' };
  const NATIVE_LABEL = { native: '原生', broadcast: '广播', unknown: '未知' };
  const GREEN = '#34C759', YELLOW = '#FF9500', RED = '#FF3B30', GRAY = { light: '#666666', dark: '#AAAAAA' };
  const CARD_BG = { light: '#F2F2F7', dark: '#3A3A40' };

  function flag(cc) {
    if (!cc || cc.length !== 2) return '';
    return String.fromCodePoint(...[...cc.toUpperCase()].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65));
  }
  function scoreColor(s) {
    if (s >= 85) return '#34C759';
    if (s >= 70) return '#30D158';
    if (s >= 55) return '#FF9500';
    if (s >= 40) return '#FF6B00';
    return '#FF3B30';
  }
  function mask(ip) {
    if (!maskIp || !ip) return ip || '—';
    if (ip.includes(':')) {
      const p = ip.split(':').filter(Boolean);
      return p.length > 1 ? p[0] + '::' + p[p.length - 1] : ip;
    }
    const p = ip.split('.');
    return p.length === 4 ? p[0] + '.***.***.' + p[3] : ip;
  }
  function txt(text, size, weight, color, extra) {
    return Object.assign({ type: 'text', text: String(text), font: { size, weight: weight || 'regular' }, textColor: color || { light: '#000000', dark: '#FFFFFF' } }, extra || {});
  }
  function row(children, gap) {
    return { type: 'stack', direction: 'row', alignItems: 'center', gap: gap == null ? 6 : gap, children };
  }
  function col(children, gap) {
    return { type: 'stack', direction: 'column', alignItems: 'start', gap: gap == null ? 3 : gap, children };
  }
  function spacer(len) { return len ? { type: 'spacer', length: len } : { type: 'spacer' }; }
  function dot(color, size) {
    return { type: 'text', text: '●', font: { size: size || 9, weight: 'bold' }, textColor: color };
  }
  // 上次更新时间 "12-09 19:14" (本地时间, 静态文字, 只在小组件刷新时变, 不每秒跳)
  function fmtUpdate(iso) {
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    const p = (n) => String(n).padStart(2, '0');
    return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }
  // 一个带点的检测项: ●名字 (点 = 绿/黄/红)
  function checkItem(name, color, size) {
    return {
      type: 'stack', direction: 'row', alignItems: 'center', gap: 3,
      children: [dot(color, size || 9), txt(name, size || 11, 'regular', undefined, { maxLines: 1, minScale: 0.7 })],
    };
  }
  // 更新时间用 date 元素 (format:'relative'), iOS 会每秒刷新一次 ("16秒" 会一直跳); v10 曾换成算好的静态文字, 结果不跳了, v12 换回来 (已证实 date 元素不是顶部空档的原因)
  // ---- 健康分条 (网页版 .band 的原色: D #ff6961 / C #ff9f45 / B #ffcc33 / A #7ad67a 浅绿 / A+ #2fb565; A 是浅绿, 不是饱和绿)
  // D 0-30 / C 30-50 / B 50-70 / A 70-85 / A+ 85-100 (分数越高越绿, 和风险条方向反过来)
  const SCORE_SEGS = [[0, 30, '#ff6961'], [30, 50, '#ff9f45'], [50, 70, '#ffcc33'], [70, 85, '#7ad67a'], [85, 100, '#2fb565']];
  const SCORE_SEG_LABELS = ['D', 'C30', 'B50', 'A70', 'A+85'];
  function barPiece(color, w) {
    return { type: 'stack', direction: 'column', alignItems: 'center', flex: w, height: 6, backgroundColor: color, borderRadius: 3, children: [txt(' ', 1, 'regular', color)] };
  }
  function scoreBarRow() {
    return { type: 'stack', direction: 'row', alignItems: 'center', gap: 2, children: SCORE_SEGS.map(([a, b, c]) => barPiece(c, b - a)) };
  }
  function scoreBarLabels(size) {
    return {
      type: 'stack', direction: 'row', alignItems: 'center', gap: 2,
      children: SCORE_SEGS.map(([a, b], i) => ({
        type: 'stack', direction: 'column', alignItems: 'start', flex: b - a,
        children: [txt(SCORE_SEG_LABELS[i], size || 10, 'regular', '#888888', { maxLines: 1, minScale: 0.7 })],
      })),
    };
  }
  // 分数徽章: 彩色小牌 "42分 较差", 放在条上方, 左右用空白按分数比例顶开, 让它落在分数对应的位置
  // halfPct = 徽章半宽占容器宽度的百分比 (中号右栏约 17, 大号整宽约 9)
  // withPointer = 徽章下面再加一个 ▼ 小三角, 指着条上分数对应的位置 (参考那张 Ai合集图的样式)
  function scoreBadgeRow(halfPct, withPointer, textSize) {
    const left = Math.min(100 - halfPct * 2, Math.max(0, score - halfPct));
    const right = Math.max(0, 100 - left - halfPct * 2);
    const badgeRow = {
      type: 'stack', direction: 'row', alignItems: 'center', gap: 0,
      children: [
        { type: 'spacer', flex: left },
        { type: 'stack', direction: 'row', alignItems: 'center', backgroundColor: scoreColor(score), borderRadius: 10, padding: [1, 5], children: [txt(score + '分 ' + grade, textSize || 10, 'bold', '#FFFFFF')] },
        { type: 'spacer', flex: right },
      ],
    };
    if (!withPointer) return badgeRow;
    const pointerRow = {
      type: 'stack', direction: 'row', alignItems: 'center', gap: 0,
      children: [
        { type: 'spacer', flex: left },
        txt('▼', 12, 'bold', scoreColor(score)),
        { type: 'spacer', flex: right },
      ],
    };
    return { type: 'stack', direction: 'column', alignItems: 'center', gap: 2, children: [badgeRow, pointerRow] };
  }
  function labelFooter() {
    return row([spacer(), txt(label + (fromCache ? ' · 缓存' : ''), 11, 'regular', '#888888')]);
  }
  function footerRow(fetchedAt, cached) {
    return row([
      { type: 'date', date: fetchedAt, format: 'relative', font: { size: 11 }, textColor: '#888888' },
      txt(label + (cached ? ' · 缓存' : ''), 11, 'regular', '#888888'),
    ]);
  }

  // ---- 检测: AI ----
  // 每项: {name, short, status: ok|blocked|unreachable|inferred-ok|inferred-blocked|unknown, ip, loc}
  // 各服务小图标 (32x32 PNG, base64; 来源: 各官网 favicon, 经 Google favicon 服务取回)
  const ICONS = {
    chatgpt: 'data:image/png;base64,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',
    openai: 'data:image/png;base64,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',
    claude: 'data:image/png;base64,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',
    anthropic: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAEqUlEQVR4nO2Xz2sUdxjGn/n1nd2d3WlSM2t044LgJacKBg0eRCsUUSxNBEFoA97qqdp6rRX/BFuPRaMGjckmNvagknpIt0mkttGgRILRjSmC0JoNu5mZnd3vPD0kWE3WREXqJS/M5Z3hnc+8z/vleUcJAo94j6G+z5evAKwAAID+Jg+TRBiGAABFUaCq6pL5dwpAEkKYeLFp5bIPgBBCANCe54PAg6Io7w6AJHTdwMOHDzE5OQlFUWFZMWzc+BFU1UAuN4lHj3IAgGTSQWNjIyqV8utBBIHH17mkrHDXrk8YiUSYSCRo2zbHxu6RJG/eHGIsFqVlWdywYQNnZp5RyjJLJXfZusuKJaWEYZi4det3ZLODqKurQ13dKniej97eywCApqYmbN++HUIITE1NIZPpgarqkFIu24BlAUgCUHD+fAdKpQAA4LoebDuBS5e6UCzOQFV1tLa2wHU9RKNRZDK9CEMJTdOWLr4cAEmYponp6b9x7dp1JBJxGIYBx6mDpmkYHx/HwMCvAIC9ez/FunUpCCEwNDSEu3dHIUTk+el4KwApJVTVQF/fz3j8+DF8v4SdOz/G0aPfIJ/PQ9M0dHR0gAyRTK7Gnj17MDs7C9/30dnZBUBZFmDJISyVXFYqZe7evZs1NTWMRCLs6emm6xbY0JCi4zisr6/n+Ph9hmHI4eFB1tR8wGQyycbGRk5P/0MpA5ZKbzGEYRhCiAhu3/4Tg4O/QQgD6XQaW7duhRBR7NixA67rolAooLf3MhRFwaZNTdi8eTOCoIxcLoerV69CVQ1IWXlzCeZap6CzswtBUEahUERb2xdYvXoNNE3D4cNfQQgBIQS6u7vheUXouoF9+1rh+x5M08SFC50gQ2jaq5WueofE/PA9w5UrV2BZFqLRKHzfx7lzZ3H27BncuTMKx3FgmibGxu5jYCALEmhp+Qyp1NwwZrNZjI3dW3oYq+niugWSZEfHORqGYDq9jg0NDaytrWU8Hmc8HmcikWAqlWI6nWYkEmFb2+ckJUny0KEvGYvFGIvFePz4dyRJ1y28/gxomoYwlLh48RJMU0DKENPT0yiXy1AUdd5sFOTzeXieh9raWly/3o9c7hFI4sCBA9B1HZZlIZPpQaEwM+8Xi2ORF4RhCNOMYnT0DrLZLCzLghAC7e1nYFkWwlBCURRIGcIwDJw8+T2Gh4fheR56e3/CkSNfo7l5C5qamjAyMoKJiQn09/+ClpZWBEERur7gla9q/7Fj39K2bdq2zYMHD/JVkcl0MRaL0XEcbtu2jUHgkyRPnfqB0WiUq1Z9yP3795MkS6XZRRJg4bmXssynT59w7do1NAyDqqryxo1+VioVFosz9LwiPa9I1y2yVPKYzz/j+vXraRgGAbCv7zJJ8smTKdbX11PXdeq6zpGRP0iG9P2XIaracblcxokTJ6DrBgxDR3PzFgBykY4kYds2Tp/+EQ8eTIAkHMeBlBUkk0m0t5/B1NRfc1rrOsJwsTkpi/8L5rxfUf5jm1s8qsfcohJd8AEeSCzIc77OyztCFYC5oi9a6aLBWRBSynnXBFRVfb6SvZjXNK3qglIV4P+M974VrwCsAPwLt1loLdNYnpsAAAAASUVORK5CYII=',
    grok: 'data:image/png;base64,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',
    perplexity: 'data:image/png;base64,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',
    poe: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAGJklEQVR4nK2XXWwcVxXHf/fOzM7G9jau7aQ0iohtxapWwa1pauzyUAig0spVWy8NStvQhI9EgSfUBEcChIqQqoQIeKAPQUJCyApSSCM+6qAAfiito6C0dWqbJIqpSOwMjglRPvyBOp6de3iYmWVn13Hq0COdvbs7d87/3P85955zIS1W2fcuYD/wDjADGECWoTPxu/uB7ltgpMSOxxagH7ixTMDbOXMIaK3AKomOx8cAr+zFIhD+H8BhbCP57cUY5ZglSh4F5uKJCyyf8qXUxDYlxni0HFvF1EyXrfrDAq7UxPY0UahVwsKhspWnXtJai23bYlnWB1bbtkVrfSsnEoz+BLwLmI3j9WHSvlQ4QqLE7LSBLwB18Z+lxNBaIyJ0dXWxZ88eXNdFRFCqxNqiopRidnaWAwcOcPr0aQBEJDUldiIHbAYYLvMqRTsgAwMDcidy5MgRAcR1XVFKLbY7DDCsYipy5StIPM7lcly8eJFcLkcYhmitU88rVy4ihGGI4zhMTEzQ0dHB3Nxcld0ymU3oUOWT1qxZQz6fZ/fu3XieR39/f4lKYwyWZaWMaa0JggDbtktgO3fuxLZtDh48yPnz57l8+TIKhZByQpIP0VqLUko2bNggZ8+eFRGRwcHBqiSqqalZNLnq6uqq/jt16pSIiIyOjUpzS7MopUSr9O6oSrrOzk7y+TwiwsmTJ9Fa4zgODQ0NDAwMMDk5SaFQQGtNNptFa82OHTvwPI+jR49SW1uL67oADA8PIyK0f6ydT2zsjljTSR7GuJVBCYIAYwwA2WwWYwxBENDe3k5PTw+NjY1s2bIFYwxhGGKMYevWraxcuZJCoUBbWxu+76OUIpPJRIH2b1IT5tjctAtb2QnzizuQxLByuyVxFxEsyyrlRDKKCL7v4zhO6plSCq00oQR87iO91NWuTtmtciAxEIYhQRCUMt/zPDzPQynF2NhYySmAkZERlFJMTU0xMTGBZVlorSkWixSLRQTByWSYn/sXax9+jrtaHoqd09VlcWpqCqUUlmXR1NSEMQatNePj4/T09LB+/XqOHTsGgO/7APT19XHixAlGRka4cuUKWmuMMTQ2NGLbNk7R4ZLncb8KqKlfS23DOmYuvA0qWn8pI5VSYlmW9Pb2yr59++TcuXNSKBTEcRzJZDKlebZti+M4pdGyrNIz13XFcRzZvn27nBk7I3u/1ycf//SDkr9ro/zmoUF5sHe/3NvxVISnbVGpjKiQ7u5ujh8/zvT0NL7vo3XkcZKklTmSJKbruqxqWsUjn30EGc/w1L1P89UHvsHo5Fvsved1Fq5c5NLwqyhtpxlINKlqgAwNDd3RUfzan34v9+m8zG8WeWPTW7J33Tel1fmoPLzriKzbuLnEQFUOJAkIYNt26Xi1tMX169e5MX+TW9UjEUEBvr/AKz//KYXm5xn85x8pjL5Ay6e2sn7LYepXr2Ps6LfjFwzJplzUpIgQBAGWZXFiaIiv7dqJXdRkbJdFygECWNriP/Pz+F6RH296ju//7bt0b3uFltX38/aff8Jfx19n7t9/j+0bsYlapFy1uciBhoYGrl29xjMvfJEnZzex/4GXmJzzEGMQFILCoAGFUTr6XatY07aWyevjvCuXuC/bzK9f7mLBvxkZVhrEAMzZwHtAR7yA1LlgjOH0O8O8+J09NE+t4mdP/IIfnfkBv7r6B+pXtlKUEFCIiotMHBsDmKvChZlxNjzWR3DNY8G/ibYyiCkiYpIC+J4Cfgh8i6hGp3p2jcZgaMs2M/KZk/zOe5Vt/3iZrzz7JrO+x/vF90FbiAaj+N9ogRGD69aQcR3+8ts+pi+8GVXDaOUJ1gGATqKeoKolSyrX4/dsksMbfyk5XStf3zYqX3p6QGrcRlnh3i0rMvWSdetlhRuN5eq69QJVzUjS/MwStYNA1CAu2pSWG3j2icPy4pfPiWPXlQ6u6vlpVUqJSpfgBONQAq6IWuQl23JbZ+Xzn3xJVt2djw1bsXNLqFJSwUB5W94aY9/JxeT2K1+E9lteTKJ8i2TJq5lSViWdt9MPdDVLJDkVW+P4zCxzlUvpDaI8a6nAqpLybdhN+nq+XMrLr+ddZXZTW/2/NP4zx4AS8a4AAAAASUVORK5CYII=',
    gemini: 'data:image/png;base64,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',
    netflix: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAD3UlEQVR4nLWXS29bVRSFv3WuHdfOw0lKqaAJlaBUogMmVUFijsQEgYTaGeMO+BHwF5j2J7QgVUxARQwZoM6QAPGQKqVJeYW0cWM7sX33YnDt2g5KbKdlj+zro32+s/a6+2yLQ2GQwLc5vfhaxRsr0vIBWCBDbxmVduHG2v72dUO6Adl16N6eW/q4TvqkgbtA2eASKMeNRqe0/iE7jUHu0f3SYYBBfIO14zj8e9YC7Hj3HvVlQVw+KsGUcSTABeAfTAdQ/5lAHRwLSi9k5fSOQR3WSv8LwJtA2+aRTcZQN0EksFK6JvBdTsXTABxLL+BvB6vKnjwzZC0sxNv3q6tr6+3ftp4G4EgFfgVKgoc27ZGFAvUgX0ILDt6nL44sHZHqZAAAGdAF/oqgxLh9o9j06s1iGSetw7EAplDhT5ucMTOmFkaJt66U668DHBDJR2Z6CoAK8MhBg/5R+wwBeV0qZSl9AGiflE6iwkSARCHvg8hJjJVBBzYhXQW8l7vbm5RwVoBBVAUPwnQZL0MbPE+66LnVSzvke70T1GAiQACnJBoOtu0xMwryeeRmSlcfB9FmdoKpFMgASWz8twypiXWA31uSz+3axFCkqWJiGx1sNi/YCtPOGFUhdTCn4OJLqVT5I8xqUjr8yh4XxyowepSaoIn5/VBPyIGA+fNZdqllc+DZfDhxsfqblREZcC/GRU4UzWpdclViz56pBlPRug+yKLEZwV7YIz2BHrCYpPWUaNgzWXEmuWqCFnDfVplh+1Wf8uWU6Np0PFTumQJURFSBjTx+SNAcqCCKMryYEgsSTYZGmAQxNYCBDMVpic3IvxL8PFecPaAwYxVYSxl7MQSbFLM61ksSj+WtEvqihjwAUP/DeSUC05s+5/QhoCKxAGkx4mYLy/07ShRmPJPEkkTb072Ps94dlASLZAvq7PzUJH6pFtNyQFGmOeCcMtpTvgozAZiiCy7IZUDJulWR8GAqovDCuSw9KckkH8wMkAFziQCcR+/zht3LGM6tOVAHliX2mVyGmUuQgCrF7HG3u/u9w9/WEKNlyICzSkxzPc8MAMMb7BrkIT4bTTIw49kkSoj8/wCw/GQkUOJ2A++VIBt4IYB5xIpED3j1WQMM4lMuzK23dzZl7tSQxfiBn1fCE8owEcDFH9OgSJ4bev3vXGE/AYqIW71iULX763KIuuQK4rtj8k8aSFIZFCjr2zxbROzaNYAlNnPA3S5fNlM8PJuylVb/yD2ghDkj6euTAtja7cCWFQ+6aNuO7cdoTyndAfixL/krPNzd0MpHzfDlpqKWzGqI50qwVictv3HMHv8CS+agE6+l7IoAAAAASUVORK5CYII=',
    youtube: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAADZElEQVR4nOXXP4hcVRQG8N+9783+S1yTyIohYgqx2VgEI0ZBWBAUrSTg1oKFTfoUWlsEEUIaITaCoMWiNtGANhEsDBpMikTFxohB0GiWDbsxmXnvWtw3cXYyk31DrPSDy87dueec755z7jln+L8j3OnLtMX3ExhJWxLIxpZj3q1AfSfBSdBcJLLc/Gfllu7QHIiBeoxwwWLBfMFGpBfYHm8/WSZWE7M1ncRaxcUqUI3RGwN1SIRASg50CC+QHsdu0i7CTtyLOdI2TKFE53aVIZF6hBvoYQPrWCP9SbiKXwnfkE4FZ7sDHjj4CL2Pifs2hz2N+dwGYcznhPoC5aHgzI8hWdzO7BnKRbrVwKlGKoQRWtqgYZzSwL7R0SnoXWDhQMnMi8RFehWhmNDInRA2/dmEXkXYx5VDkfhkZjeBi4sROTgxuZBIT0Xqh8bQHINEtZ4jE++KSCDtjXig2bcgUbFrF88tkdaprxOLdqKjsTtiYbAmjOcbUNMpOXmcU2/z6F7qK6SaopjEj/06tBAJO9rHP1BV3Ojy/BJff8jR19lWUK2SJglLQtgRMfeP9jYcQl5Vzcw0R17h/Ee8/BLWqdfaqOofmIuYbkl5M4pIXWciDz/Iu2/w1fs5P0KvbV5M3917CiHfpWrayMH9PPMEcWRbGYlSbhaTF6CUsuGyEf3kNEfe5OIPuYWkVnlVlfk9hXmbSuVWYlW+fVlw/nteO8anpzFFvI96ZAPcRD/bSuslrmUCE1TC+W38scrRdzj2Ht1uVhG0Md4gIF0rsYo97YRSfmbHP+CtE/x8GfMUs9krk48vqyF57DOKZ3NK2zopgxw1UxQz+caTG67zTarPS8IvcjNqNwImxHuaJGzr7pFaEuFSSfpO7k7txev2z2wMQi6b6Vyks0K90cwCXXk2TCPWpBilo842QiRtkE7G4MxPpMP5QNHJsenXW4PLkKLhNUx2QLavL8ZsQyIdDr69FPrTaXLgabyK/aQ98uDZrDDU6kaFa9hJCanKN+6vcBnncCI4+2VjO2dDvz8mSyW/z2Sm0zvpztOZkyfjqUwoTTfEBqym683+JuEmNuhu0FnjxlWqLgt/BV/0hm02fJeL1OYZ3iUSMVm+Vfpv82Ua6+vlobO/De3vH4rBysiZ/t/6tfXfwd8JfjO930CmTgAAAABJRU5ErkJggg==',
    disney: 'data:image/png;base64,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',
    prime: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAE7UlEQVR4nO3XbWydZRkH8N9zTs9LX9ZBW6Qwt3QDplvi3HS8jkWQofKii0qULGqNQLIPmJh9wBn5oH4xMSFqmPLBlxgMQSMOAwuIITBgE5bpJHTTjq5jpRvdurVrt7Xn/Tx+uE/p0p26zg8SjXdyznO/Ptf/uq7/dV33E6U2x7H3sCXeS+H/B/BvA4iQjP5DAGbKiSKKVfI5qnFYj87aG804ez6cswKo1mKjVA3PeEp4gRWX8YP1tKYpxZRreyu1fiKaBlqpjS8YQCaiUqYtS7lCMiaq0pSkPcslLaQiojKtKSoVUsJ6oUyxyKWNZBIUSgFQvdYwc2JKy4fWs/xylraztYddb/HArZwuMnySY3m++FG6V9GYYWgsqLPsUm7ewp3LuO86jk1y3xMcPE5Datqys1oggipL2hgp0P0Yn1/B9V0sms89j/Pim1y9gLZm2pv43jPcfCVbXuGdcb61lq+v5Q9/o6OR79xCZRYr1HdBzW+732F7P8UKlzSy/zh9gwxPMFkK2vSdoOcIh8fY9zb9I7S1ECVobea1g7w6gDTV6lwBJBjL0/0hnujmVJ79I1zZQSLFvAxtTeF52TxaMnS20pRmcRsHxug/QTbN4g4m8ijXJ+M5HIhrf61Z+k7y5ggP7wxaHxylGvHXozz0EvtPBA0HzvDAUwzleGQHe4/xox18ex3PHeC3+2hIn+t/iGYWoyiimOcn6/nHabY8ifYA6nPL+ftxeodRZFEHyQRvnQpjWRSCWlGCeCL0G7KzR8E5LohjUhk2/ZFHXqaxM2zKNLDpY1zRVjNnha9dy682IB/OZGOkSKeIK7S0BgAXlAcSEaUi1yzg8Q2Uyjz8aT6zPBBuJMe91/PyJm5dznieznk8ejcvbmRNF5UiP/wsf76fr1wdwnrOFoAoyaFx1lwRXvjJDxIVuGERK9/P5nVs3cfoJLkSD97GgovYdpBHv8A3buITS/jm02xZz+qFITHVqx/nAKjGpBoYHOEvg9x/AwNj7BzkTIn3ZWhO8vOdPLMvkLVrPvMzdDWy523WXcWeIzz7KhMlVnTiQvJAMkKZ7Qe468McOsHR0yy+mKOTnCrw3U/RvZpylb7RkGgOjTJ8hm1vcGMXG28nm2T3YaI6WZA6YThlhUSGbb2sWshjPVTw69fZNcCDOb56Dc/1c3yM371O6x2sXcqPd/BCLwsv5u6PcO9Weo6SzswxDAm5IFGrCUpETTQkKOWDJnFVQBSbDrmS6dqbCOc0oEiqpba3TqtrgSiiWmbDSvYM0XsYzbQ0U6mGd8W1dD2lVVQLt2qV6y7nS6tY2slv9vLTHWRmcUF9Dggl+GSB33+ZjTcGX58ZJ5cjXw7jUq3el6phbnKS/Fg4u3+Y3Ue44wPBCrPdTOpaoBKTyfDsXooxv7iLTR/nyR7+1MsbQ0wUpi8r2YiWLCuXcNsy1izml7u4qpGfvRZcNFsuqsuBd82ToJDjomY238Q919LREtbGJhnNhX57YyhME6UQut9/nlcGQ9544QDpdHDZBQMg5PpCmThHqplblrB6QUjJ87PkygyO0zfM9gH6h5AMqblUDOz/VxLOC4BAykREqUKloBYmZ22Ia79UIBu1UI7qE+/sVpcDM1scB14kI1JNwZ/VuHZRrQGcmjtb4PmEzxnAu0CEMJw5N1uMz6X9d34Z/U8B+CcK2+V3fIEAXAAAAABJRU5ErkJggg==',
    hbomax: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAEZUlEQVR4nMVXu0szWxCfs2sCURAEzaMQH6ggKhYiBgVRSCHYKRoEwcZCCxELu/wTQSy0sUgIFtr4LDRgcS94b2lj0MYXSFB8S9zN7vnd4ss5d9eNun6F38CB5Tzm95vZOTNniIg6iegvIuJEhB8avIDZSUT0T2HS/EECAuuQWRgp9LPCiUhhhQ/m9pSiKKQoCjHGiHMu5zjnxDknAN8hAeEBV8AAvgRQVZUASHJfSYlbcKGwsbGRIpEIBQIBCgaDpGka3dzc0PHxMaXTaXp4eJBETNN0ReLDYGGMgTEGIkJfXx82NzeRy+XwkWSzWSwsLKCurg5EBEVR3ATk5+CMMcTjcRuQYRjQdR35fF4O0zTl+vX1NUZGRtySKA6uKApUVcXGxgYAwDRNGIYBzrkcpmnCNE1wzgEAnHPoui6JzM/PuyFRHJwxhkQiAQA2pVbA914R86ZpIp/PAwBGR0dBRFBV1R2BkpISEBEmJiaKggu5uLhAOp3G4eEhHh4e5LyVBOcc9/f3qKmpkYZ9SkAEXHl5OS4vL6WbreCnp6eIRCKoqKhAW1sbamtrEQqFEIvFbL8CgPTC0tLSZ15wWj8+Pi7dagU/Pj5GZWUlotEoMpkM3t7e8Pz8jHQ6jebmZoTDYWiaJq0X4/HxEYFAwGZkUQLCRalUCpxzaQHnHJqmoampCXNzc47/DwCvr6+orq5GLBYrSn5sbMxmpIOAYOb1enFyciKBhaL19XWEQiEYhiGHsFDTNADA3t4eqqqq8PLyIs+LGIrFYiAieDweGwFHAfJ6vVRRUfF/liqk3v39ferv75epVlVVYowRY4w8Hg8BoHA4TKWlpZTJZORZxn6VmaqqKps+IQ4CjDFSVdVBIJ/P2wrQR+e8Xi/puu5Y93q97ggYhkGvr682xURELS0tdHJyQoqiOBSJSnh+fk7X19fU0NAgz4p92Wz2F6DirPqO9HtwcOBILnd3dygrK0MqlZJrhmHIQAWAgYEBDA4O2vKAiKHp6enPg9C6KCJZKBdKVlZWQERYXV213YCXlxdMTk7C7/fj6upK5g9BXtM0NDQ0fJSWndewtbUVuq7blAgSyWQSwWAQHR0diEajGBoaQn19Pdrb2223x3pmd3f3s5pgnxCblpeXbV6w3un7+3ssLi5iZmYGs7Oz2NnZceyx5pGenh53mVAQUBQFfr8fl5eXNkvef78Xa60Q9z8ej39VEZ2TYnNXVxeen58dnhDW6boOXddtwWpNPltbW7KsF0nBHxOwuqu7uxtXV1cSXDw+rLleRLvVO4lEAj6fz/aq+hYBK4n6+nokk8mi74D3cnZ2hqmpKYc3Pxpfvoqtj8twOEzDw8PU29tLNTU15PP5iHNOT09PdHR0RNvb27S2tka3t7euX9GunuUie4k0zBij0tJSWRcMw6BcLleU9FfyrcZENCWGYTgVFWqBaZrfaU7wW62ZqA82Td/riEhgKkT0bwHcXStTAHs/fge8gP3H2vO/iajzP5sJVx0noOivAAAAAElFTkSuQmCC',
    hulu: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAACFElEQVR4nO2Wv2sUQRTHP2/m9vb2khiNBkJE7JRIBAULW7VS0lhZWFrb+pfYWqSzEcE/wEoQLLSwCAiKFpoTQ8LFnPdz51ns3q136N3cuuGI+IW5YW/e3nz4vvdmTgBlhjKz3Pw/AEDJK0r6H5rNBVVO/1dnJi8HpBoggR0YoJ0YbXYLARjvQLp6cvMu1VsXiPea2BMRjcev2b3/BERA/85APweiAJkLkXaczBW/0vGRXxfECj2XDVdc2fh3wa8DwBowMgzjdOqU5PPSKcQO4j+sj4IVBiCgTpH5kOjmGmZ5PgEBtNGh8+YzvU+7yeaeDT4VgBhBf3So3DhPtLGOlO3Aco0VbbRpv/zI3oNn9N7veEHkS4GAO2hnNgtIWhPRxjp2dZGv1x6ire5EiNx3gTlWwS5VsUtVzGKU5F3B1fYpXzrN3J3LaeD4LfI5YIT2iw+4/dYApnzlTOKIFbTnCK+e5WDz1cSumApAnWIWyrSev+Pb7UdDa8tP71G5fg5Xb2IAOV5NXxoPMF0KNClEt11Pnq0kA3DbdSRNA5CdFxOULwUlM1xckn6XQ/neUoYre/T50AEK1BECUCZb7ROTB0BKBgltcvSGNrkJR2UNpDESWsSzKL2ujODiKvbUHNqNkcAS177T3aplraYQrK1gVxaymJ0G3bdfigE4TPmdA0ay/3/9efS+94n5jWbuwBFqw38V4CdU/7sYTYiGCwAAAABJRU5ErkJggg==',
    spotify: 'data:image/png;base64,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',
    tiktok: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAADgElEQVR4nO2Xa2hbZRjHfznn5NI2bdOmWTK0mc28xLR1dENQmeAFtlnbKbjCivOCYkUcflAEFcQvQxEG9oOCePngZYKMCY4qbo6t2K0Kc5oNS/0w6SrtXNKmjdMsl3N5/NBY283EpKnWD3vgwHnPed7n+Z33Pe/zf18bYAE2VsiUlUp8GeB/A6BV0lmtrcXX+wA1Xi82EZKfDzBzKopVZhwLkKVc6iq/3H7wiHyVSsvJnC5Dr78ntzoby4pR8RQ4RWh3ObjBrrGxaxNdkY6y+i/LP2BJ/mZNgG0vPE2bN/DfAiy00H2d7H77TdZ2rAe7vaQ+Ff0DWw4cloRhysUWnZiUnR99LOHue8WBrVic5QOw0lkRy5qHMETkpw8+lUfcwYIxSl6GNqcLe3Mzmj+AZLOkoycQkUU+5rEoZ0d+xNt7NzU+LyoQclQR1KoKxv1nAEXBfctGfD3bCa/fQMdqP6vPxTm14zH2pGKLXX/9nU927ebbD99h55Z7iLS2Uh09XVTqigLYNI3G+x/k+r4nePiaEF2eOvx2DTQnw/VB9l2YYuEY2BSFjGmy5/gQXxwfpt3lIeRwM5o7vzSAus2dtD75FC9du5Y76t1/vTDNS4Z/HiL/tQlMBjMJBjOJYikKA2hNTQR2PERfS3AuuWlhDn2HfuBrkuMTxGdnsJZhF1EQwNW+jnVtrXR66gAwPhti8vnXeGP8JAcz00yLTqrJU/FOpiCAsyXEjY0NNGgqZHWy+w7RPx6lPzU+76Py99NQjhWshIrdzhVOx1zDMJhJJjmUmb7ISQVlQQjDoFymggB6PI5lmnON6irUtquxrMVC62wJUeP1ouWzWucSZAx9eQBSIz8wFsuvcxv4+3rYvLUbXC6wO3CGI/gefZybVvmoVVXI6WS/H+WMfqEsAChUilVV7nz5VZlZUFrjs7Py4v4Bue3d92XTkWOy6+ezMpXTRUTEPBqV05GtErG7yy3phbXA1RyUtw4PLhIZS0SmTEtiuiFG/pk5EZN0z7PyiicsSnHhKV+MrrwuLAP7B0R0Qy4xyxLzxKiktz8ne30bJKA6yxY0GyUcTAL1DTzTvY3eu7oJtKxBVRTkl2myw1EmvzzK3jMj9P82RszMljf5+cQlnYwUIOKo4+Z6P1fZq5Gszlj6PN/kkowaKawl1oSSAf4tW/FzwWWAP8WoclVZov0BohAe2P33q3QAAAAASUVORK5CYII=',
    crunchyroll: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAE2klEQVR4nNXXT4hdZxkG8N97zr13koIm0Vi7KFh1YZpKF61YKi2JlZKsCgqji0wmlWoXKiLUBqGFm6tQDf7FUKkVbcZMFjJUpOqiWKuDlSKihSa0sbgwWJCKbW3TTDK595zXxZx7M3cyk39dqC983LO47/c+5/ne73new3854nITc0VukG8ezoWKdhW5TWtl8SGg3KaVXcWl7HlRDGRXoSeXv2VOWq+jDc7ox5xTY/9H9NRvGkB2FcONctr1uEO4WXo/NkiEV4Wj0h+kR+OQ51fmXhaA4QZN4a50hwktNeome7iGxC86gcNqD8asoxcCsSaAUfHdPq3wgLbNFtVCaikbEG/gZekkrsA7dazXwYJ/qeyNWY+cD8SqAEbFp+w1Yb8Ban0dbX0VfqY2o/Bnx70U8wa5TcvVrhJuUfq4wke1sOCeOOxbOamMOdUFASyj/VPafmCgklJLS+VX0hfjx56F3GOLynV4i/C69ELMOgp5pw/hyyZ8xIK74pAfrcZErCyuJ33StSq/EzZKtUJLeiBm3NcUvgd3StcqlcLS/agl/q7yuZj18+wqHPcQ9hi4cbWeaK1CSWblCzreZlFfW1vlqzHjvtzlfUoPadmuRoWBFGoplArpu9J8btPSUwV3526bFL6BnfZJvbP1RqIxon6PLdilr9LWNvCka9yfe2zR8riO7foqAzVSCCl1FCqzMeObcdjr5lW6DcOF3dKGnHJThMxJ5TkA/LZ5rk3quEJioC981j+skw5qeZdFA5RCMTrCUDaAvpddRU4qg4yeOieVMeM0vq60YyXjZwHMjzr0ZrXUVkq/iBnHLNql5SZ9lTjn2JZYqJxRejF6aluX+cKcOgnpcWmQXZ2YUw3lvFjaQQSZk9YL1zW3ndJPclIp3S3XNJulIyh0VK7OrsJzZ5s7SF1lzDopHfOiTcuTx99mSds3gr4F6TfWeS9uVI3p3cqotZUWfSZ6nh6aliulrTJ6Bg2avzq95BlDXznnFiAVqL3mtH+bcKuWaLp9LeUs9KW2qZx2NHr2c/aq5ZTbhS02eNiz42I0DuCMvnVeFTZIr8ScMznlrU3ZJdtZPaLhIZW+ltM+jCcacfqg0rTKT+OAA9lVmF8BIMgkYs6pnPacwjXYmDtNKJxoTv/C1p0NUx07sGNkWAUq/1ydumFsG93Np5vfza60Gc+rRvRfeOoJoa8aaUVfv1GM47C8QccBbG/OLD1q0aKOjnSbd/sLjikbsb24KJsVCi0DJxV+DWNXdDmA6KkzRTNMPKYtpKnoGQgHz9OA54tUCun3FhxJQm8NAGDfSDq/4pSXddyWu9xgwvf1/U1LybmWukbpujn7BaX7Y25JmlcOr2MAoqfOriIOOqJyr7aWlu/Ew17DbrU3lEppYO1+WBLxQmgrVPbGQX9cayg5R1hG+j3rESfda51bc48fxiFPSbdLL+loNSY09MSllWohtLUwsOjzMevBS56IGHPHuxQOGHjCZp/wignsw7TSptFMOGzRyiJ+KX07DnnqsmfCMRDTrhe+JL0H+53ymPWukm7BB7AJJ4Uj0p/ikGeW55+vxqWN5bvcoPSxpgeewQvDEXwshzCpWG0GvGQAQxCc/dDInSa83TsUTjnthK0GI4FZMp+L1YtLi5HL/S/Eat+H/5fxH9KDHbwwRuqIAAAAAElFTkSuQmCC',
    bahamut: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAIZUlEQVR4nJ2XXY8dx3GGn6rumTlzPvYsz3JXIiVaoAnYFozEyMeFIQS5C3KXf+M73+TP5C/EcBAEuQhsGTYMC7YSGLZiSibFJXeXu2f3zJmZ7q7KxSwpCogsJAU0MMBU4a2vmX5fuXn5kfOVJohGTEZUNqjcg5ARmd66/4nQrzBVRRByziAQ/7S7U3zA3HAdEe0Q6v8z6JdMABUURUS/LoHJH6+mJxmYctb/N352BzNKKSCFOEH47Xn1/ApaEJmh3hBoUQ18VddFZIr8mrEUM8yNYRhxN6LJEcozJIwkO0DcwANBW0JoKd4Sq4DKVHVAyG6QDfYjBEVCgKhoCIQQKLmACMaXkxGgoeE6J1IpSIYY6pYytqjXaDhAS41IIGiDSkWoBUTAnVLKFBiUPCTspiOGiKhQcFChqRtcHK1rYlDyG9NyhIwzeCJJoW4CUWOLpw0iguocoZqqFcUcLA2oCnK7+hp0qrIUQjaCGyYg7jjQ70ekisyqCq0ilMybKRTLFEuYF9yFiAequEIkkkRxGZAwuZsV0AoTwczxkogxQikwJiqUxJSARcHFaUbFRBisQBmJrxZWBNyogXmIDO6oGVEcJEQsZwKORfDb2YkGpBgeDPU5yIgWo+RCcsPqGTqOVGRKrjHdMcaGWEViFUkixAwZQ2LAHEScZV1TRSXhxF4dyU4daqae+xuro5SQUNvh3sD8AHWwfY/EgBQnLWaU7NQWqP2QnZ3jagRRokEXC5VGcGjaGZgzpJF53WC5IHl/4SIBCTVCALE3R0ZOCrURukJ++guGcceQBgCqMEOvLslSY6st+/Etju5/D33rAKtmDNZTDYVmXxjOLunHgfrOhuZoTRanSo6kbvQbh/989oJehVDp6xE0IXAQCk+l4fjyj2z+/Yes7mzIVUt1eEK9POLys4+Yectw9RMuPtlw/Lf/iJsTz29od4nw8G2ufvsY3/XktuGPh5G/+Ie/Y6iEyiCaO48vz/mXs5cMdeYBa15Iz1AShyGybYR//uQ53w89P/jme4TqGxgjrFbY8jvUd59Sr/4aLQ/ZPBnpPvyU9dsrUhO5WLRURxX1OxvyvGK+3ZN//1s6CnWcE/ueGKJQNRXtck4bM3+2POTx9ZbtMLCuA2/P1jzbBI6un0JWbFaDNnhoGZMzCw8IrKj2hYvuCv2r+1ijzLJT5cLlrx8TqooQleHZS8KzK7i8QWdzkmWUAruhp7veMTdhXy5BoEuZax24F0b+5r1DvnfScPWHj6kdam+pSkPjwijCPp2x/e+fMn8UWRcY9jfs15GmrXjnnXvM7x+zu+mIj95l4YHd85fTndTUqKriIsRYEczxOmDU1M0h533ily8u+fknnzJWNbOTd7A60VtH73sGvSGlkayZ6njDzaoiPDwmLhuqbqB7csrZ/pqrZ+fk//qMZVPTi7Eb9sSglJSIo+5Aag4PIysiw+jQ9nwjtPxugBsTXBp8GAndNVxdsVnN6YeeHjj0FwyD01sk/OYXnP3+Ies/f0BThE6F5s4Bi5OWl8dLvB+opWF/9jk9HWqKmihSwAan8cjKG2ajcOMZXJmlTFlC3xr91ZZcvcV2XJP8LtX8Aef7ljA7RiWStAcRDpo5vRfkZI2f7xgfn9Lsna6tmR8fMjw9pc83lDCiIhEPgdPtNS/2e2TWIFrxSXfFMBjz/QMWfUsz7im2pYSRsQ7kGEj9FgsRVRjLJc/1OYsP3me3iAwRYp/xzQr91rv0JdNdbpmtl8SLK9z39LEjuoGLsPfChScu9juCBvZp4FgDF4enjFfXtPN7zB79PYu2IjctIURIHQfrQ8Yuc3TybU7vF7r/+A3NvTusTu5wffmS/NGn2AffZVbPabXi9KAjPhkZ+w5rIrEpznpZ8f7RBmSBe6QLzp2DNbkf0XrPw80Rl7bl4yefYU9/htIi1TXikayG07Lsl6RBqL57RGkPsIsb6m+/ix4fUxvsbq7pDlrm779P/vw55fSc6tGGiEXGsefjx7/jRSqUBIbTSODd+SEn8xlWXfNvnz7hm4sP+P5fLrBySNCaJtxnqOdYyFRd5sGmZfG4x3/0S86OI+v1kvTjD8lubPNAPmgJb5+wtXM28T3uWkCuut5Nlc/PL+n6xM56UkqsY0PVF85XGS8JtxVHuuU7R9eMREJ1SRUWBBZotUZ3C9LBCd1Pf8XpP/0r2/cOWT96QLq8oFouqA+XyHqONTV2d2CxWTHrZsiwu3ENkahCFmc3Clepx4Mwq2us21F7izTQ2Ye8tTMSS0RuEJ8jAolELEp/0CJpwZgCra3pV3MOZg3BwRUyDsm4Sp/REkh6F7m5vvYQI44jIuQxc5UH9l6IQZAEzpLgf2ApZ0QpIIpqnJhTuSWyYhTLOAVp7+J2lzrcpVgmRgUEKwURIaURc6OatUSNEzOfSKegQYmuVMUIxQhNjZpTm9F6Q/Zx+o1OnOn2CDhEUUwHUspobBEqYnQMw81u3Zx6NptIa85EFcH9lcpxgihNrAguqBtxNqPOhg8DbpnArSyyN+n7F6RTaFAOqOPitY8grzsMTKqISSVFc0OQSXfcutYSqCslOAxuhNLjNlIcROU19/cv408wvgIWBK0wenIp0z0TAmb2GviVRaNHCAgBR3GbMg0xICh1GsjjKeBkqVDtb8udhEuwPCknybjsQTe01RLJhkZQ/wL4f7PoXvDbmTqOakAQSjEQBway79GwQ6MQh/YLvoZj8kpNCVAjYY6oUrzgVoDwleBTBzwBhrsjKEjA3CcF7I5pQPQOIoox4B4RDCRPcRJBy1SCLREWmIJZxly+VkXGafnK62EWmz6V6SjKkhBa8GP2wxaXM0TSa3067c+rhWwoVk27oICHr9WK/wPjdniMVCiyewAAAABJRU5ErkJggg==',
    abema: 'data:image/png;base64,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',
    bbc: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAABOklEQVR4nO1VwaqDMBCc1eQgQYvX0lM/RfCrBT/Fk/RabBFLG90e2gQree3z8F56SCA4bGbHYcluiJkZHlfk8+fBQDAQDHyFAWHAp3lERH/CI9+TUADANE3o+/5H10QEpRSiKML5fH7LS9N0lR4xMx8OB5RlibZtQUQ20eDdboe6rrHZbLDf79H3vZOnlELTNOi6DkVRvNWrqgrb7fZRASLCMAw4nU5Ox8Mw2OTj8YjL5eLkXa9XMPOv9YBZFwghQESI4xhE9IKFsHcVUkoQ0aN8T57BUkqs1XvpgvlexpY8g13xNXrfMwdMmcxexly8eWz+XaNnDWitwcwYx9EeGqy1trHb7eYstzlbqyeMQJIkyLLM2TZJktjbnef52zac53zSA56T0PsgcrL+aYXHyPscCAaCgWDAu4E7BRIsOWFByT4AAAAASUVORK5CYII=',
    muse: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAMAAABEpIrGAAAAulBMVEX///8AVucAWOcAcfIAU+YAb/EAZugAYegAauwAc/QAUeYAZOgAXOcAZukAZe0Aff0ATuYAafEAd/uit/QxaelJeuvr8f11le8AQeVjjO7v9f3V4fqPqfLF1fgrdeq+zffi6fwASOZdj+3S3/oNdfC1zvmuw/U/fuvi7PwUbep1pPRqkO51p/KQrvL1+/9ah+1imvMsifqvzf2QtfNIjPKXvvoAcfohh/1oovoxjft/tP4AZPTH3P1+sv43XZbuAAABp0lEQVQ4jdVSYVPiMBDdJE2T0KYlUbCCp2BbhIocpTTiif//b92mrd6M3tzncz/t5L3Z995mAb5PXVxOpv/Cr7LR+LrrZvO/4TcZIeTSdz+C4PYrfpcFhBIPTImIyJcZi2VAkOAl7mMdxvlnQjQi9IqQJ4Cc6DCMF97KfVF+GFiS5eqaBiuABxGGUqwBdoWRZtfj04wEExBxkMMdDTdSJzOAynBmhtyPIzpez4ggaygisdVSAswTzpib9QRCx0+QB4LCKtYyj3WBUpIxxgeJn9kEYEXFLWy0aEuhazgkjCum3k362DexqMpYJ9Akeg+cmxNXhd9bfRjGCNHggAbdmaYxvDgbVeOGjE17wiaKHrRE/0dptpwlZenUEeDFpi/9DwktEcdVFRzVeQ2ts3s4uNT1EvNYYuGAHedMMZPDm7PbnU3T516h9AQ/YGqYUnwPcLK2PdnUDf9yITwBcy8SpZTBXR9R3ab215C0ihBvsEHzyvlXRLHq91XskSA7LSR0wTqC/bjClhraqS1e3evZN41LrT3/OYm2Gs6orIbXt+fT+vPh/L/1Gw5rJHSBfl6XAAAAAElFTkSuQmCC',
  };

  const AI_SERVICES = [
    { name: 'ChatGPT', short: 'GPT', url: 'https://chatgpt.com/cdn-cgi/trace', provider: 'openai' , icon: 'chatgpt' },
    { name: 'OpenAI API', short: 'OpenAI', url: 'https://api.openai.com/cdn-cgi/trace', provider: 'openai' , icon: 'openai' },
    { name: 'Claude', short: 'Claude', url: 'https://claude.ai/cdn-cgi/trace', provider: 'anthropic' , icon: 'claude' },
    { name: 'Anthropic API', short: 'Anthropic', url: 'https://api.anthropic.com/cdn-cgi/trace', provider: 'anthropic' , icon: 'anthropic' },
    { name: 'Grok', short: 'Grok', url: 'https://grok.com/cdn-cgi/trace', provider: 'xai' , icon: 'grok' },
    { name: 'Perplexity', short: 'Pplx', url: 'https://www.perplexity.ai/cdn-cgi/trace', provider: 'perplexity' , icon: 'perplexity' },
    { name: 'Poe', short: 'Poe', url: 'https://poe.com/cdn-cgi/trace', provider: 'poe' , icon: 'poe' },
    { name: 'Muse', short: 'Muse', url: 'meta', provider: 'meta' , icon: 'muse' },
    { name: 'Gemini', short: 'Gemini', url: 'ipinfo', provider: 'google' , icon: 'gemini' },
  ];
  const AI_BLOCKED = {
    openai: ['CN', 'HK', 'MO', 'RU', 'BY', 'IR', 'KP', 'SY', 'CU'],
    anthropic: ['CN', 'HK', 'MO', 'RU', 'BY', 'IR', 'KP', 'SY', 'CU'],
    xai: ['CN', 'RU', 'IR', 'KP', 'SY', 'CU'],
    perplexity: ['CN', 'RU', 'IR', 'KP', 'SY', 'CU'],
    poe: ['CN', 'RU', 'IR', 'KP', 'SY', 'CU'],
    google: ['CN', 'RU', 'BY', 'IR', 'KP', 'SY', 'CU'],
    meta: ['CN'],
  };
  function parseTrace(text) {
    const o = {};
    String(text || '').split('\n').forEach((l) => {
      const i = l.indexOf('=');
      if (i > 0) o[l.slice(0, i)] = l.slice(i + 1);
    });
    return o.ip ? o : null;
  }
  async function traceOne(url) {
    try {
      const r = await ctx.http.get(url, httpOpts(4000));
      if (!r || r.status < 200 || r.status >= 400) return null;
      return parseTrace(await r.text());
    } catch (e) { return null; }
  }
  async function checkAI() {
    const jobs = AI_SERVICES.map(async (s) => {
      if (s.url === 'meta') {
        // Muse: 直接请求 meta.ai 首页看通不通 (云机房打不开 meta.ai, 手机实测为准)。
        // 首页会 301/302 跳转，必须跟随跳转 (followRedirect: true) 再看正文，否则跳转会被误判成 unreachable 变红。
        // v69 只改了跳转还是红：Meta 会拦组件的请求（403/机器人检测），但浏览器能用。
        // 所以首页被机器人检测拦住、或拿不到结论时，再探 favicon：域名能通 = 不是地区封锁，判绿。
        // 地区封锁会在正文里写 not available in your region/country，那种直接判红，不走 favicon。
        const UA = { 'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1' };
        const pol = policy ? { policy } : {};
        const isRegionBlocked = (t) => /not available in your (region|country)/i.test(t || '');
        const hasMetaAI = (t) => (t || '').includes('Meta AI') || (t || '').includes('meta.ai');
        const isBotChallenge = (t) => /verify you are human|captcha|unusual traffic|are you a robot|just a moment|checking your browser/i.test(t || '');
        async function faviconOk() {
          try {
            const f = await ctx.http.get('https://www.meta.ai/favicon.ico', { timeout: 6000, followRedirect: true, headers: UA, ...pol });
            return !!(f && f.status === 200);
          } catch (e) { return false; }
        }
        let v = null; // 'ok' | 'blocked' | 'bot' | 'unknown'
        try {
          const r = await ctx.http.get('https://www.meta.ai/', { timeout: 10000, followRedirect: true, headers: UA, ...pol });
          if (r && r.status === 200) {
            try {
              const t = await r.text();
              if (t) {
                if (isRegionBlocked(t)) v = 'blocked';
                else if (hasMetaAI(t)) v = 'ok';
                else if (isBotChallenge(t)) v = 'bot';
              }
            } catch (e) {}
            if (!v) v = 'unknown';
          } else if (r && (r.status === 403 || r.status === 429)) {
            let region = false;
            try { region = isRegionBlocked(await r.text()); } catch (e) {}
            v = region ? 'blocked' : 'bot';
          }
        } catch (e) { /* 首页发不出去，走 favicon */ }
        if (v === 'ok') return { ...s, status: 'ok' };
        if (v === 'blocked') return { ...s, status: 'blocked' };
        if (await faviconOk()) return { ...s, status: 'ok' };
        if (v === 'bot') return { ...s, status: 'blocked' };
        if (v === 'unknown') return { ...s, status: 'unknown' };
        return { ...s, status: 'unreachable' };
      }
      if (s.url === 'ipinfo') {
        // Gemini 没有 trace 接口。v58 分层测, 哪个先有明确结果就用哪个:
        // 第 1 层: POST batchexecute RPC。先试 FdrFJe (Candy 给的, 据说最准最快),
        //   再试 K4WWud (MediaUnlockTest / mickeu 的做法)。
        //   回应只有几百字节, 有对应 RPC 名且不是错误 = 后端 RPC 真的通了 (绿);
        //   400/403、回应里有 [["er"、或者“异常流量” = 被拦 (红)。
        //   注意: FdrFJe 在我这边云服务器实测回 400 (RPC 无效), K4WWud 回 200 带真实位置,
        //   所以这里两个都试, 哪个先通就用哪个; 两个都发不出去才往下走。
        //   之前只试 K4WWud 是因为 FdrFJe 在我这边 400, 但我这边是云服务器 IP,
        //   跟你手机走的节点不是同一条路, 所以放进小组件里让你手机实测一次才算数。
        // 第 2 层: 如果 POST 发不出去, 退到 GET /app。
        //   v58 关键修正: 不能只看状态码就判绿。Candy 2026-12-10 09:59 的截图证明,
        //   Google 的“异常流量”拦截页本身就是 HTTP 200, 正文就是“我们的系统检测到
        //   您的计算机网络中存在异常流量”, IP 54.46.68.6 ≠ 203.10.97.121。
        //   所以 200 还要读正文: 有拦截字样判红, 有 Gemini 判绿。
        //   v59 再修正: 读正文抛错不再判绿。v58 假定“拦截页很小读得动, 读不动就是
        //   重型真 SPA”, 但 Candy 传了 v58、清了缓存还是绿, 说明这个假定在 Egern
        //   里不成立 (正文读取可能因别的原因抛错)。所以现在只有正文里明确有
        //   Gemini 才判绿; 读不动、空正文都掉回黄, 不再猜绿。
        //   302/403/429 直接判红。
        // 第 3 层: 两层都拿不到回应/超时, 才按地区推断 (黄)。
        // 注意 body 是三个括号 [[[ ... ]]] (f.req 里包一层 RPC 数组), 少一个括号会直接 400。
        let direct = null;
        const rpcs = [
          { name: 'FdrFJe', body: 'f.req=[[["FdrFJe","[\\"root\\"]",null,"generic"]]]' },
          { name: 'K4WWud', body: 'f.req=[[["K4WWud","[[0],[\\"en-US\\"]]",null,"generic"]]]' }
        ];
        for (const rpc of rpcs) {
          if (direct) break;
          try {
            const res = await ctx.http.post('https://gemini.google.com/_/BardChatUi/data/batchexecute', {
              timeout: 8000,
              headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/112.0.0.0 Safari/537.36 Edg/112.0.1722.64', 'accept-language': 'en-US', 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
              body: rpc.body,
              ...(policy ? { policy } : {})
            });
            if (res) {
              if (res.status === 400 || res.status === 403) { /* 这个 RPC 在这节点上无效, 换下一个试 */ continue; }
              const t = await res.text();
              if (t) {
                if (/unusual traffic/i.test(t) || /异常流量/.test(t)) direct = 'blocked';
                else if (t.includes('[["er"')) { /* RPC 报错, 换下一个试 */ continue; }
                else if (t.includes(rpc.name)) direct = 'ok';
              }
            }
          } catch (e) { /* POST 发不出去, 换下一个 RPC 试, 都不行就走第 2 层 */ }
        }
        if (direct) return { ...s, status: direct };
        try {
          const g = await ctx.http.get('https://gemini.google.com/app', { timeout: 8000, followRedirect: false, headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36', 'Cache-Control': 'no-cache' }, ...(policy ? { policy } : {}) });
          if (g) {
            if (g.status === 302 || g.status === 403 || g.status === 429) return { ...s, status: 'blocked' };
            if (g.status === 200) {
              try {
                const t = await g.text();
                if (t) {
                  if (/unusual traffic/i.test(t) || /异常流量/.test(t)) return { ...s, status: 'blocked' };
                  if (t.includes('Gemini')) return { ...s, status: 'ok' };
                }
              } catch (e) { /* v59: 读正文抛错不再判绿, 掉回黄 (见上面注释) */ }
            }
          }
        } catch (e) { /* 第 2 层也拿不到, 走下面地区推断 */ }
        try {
          const r = await ctx.http.get('https://ipinfo.io/json', httpOpts(4000));
          const j = r ? await r.json() : null;
          if (!j || !j.ip || !j.country) return { ...s, status: 'unknown' };
          const blocked = (AI_BLOCKED[s.provider] || []).includes(j.country);
          return { ...s, status: blocked ? 'inferred-blocked' : 'inferred-ok', ip: j.ip, loc: j.country };
        } catch (e) { return { ...s, status: 'unknown' }; }
      }
      const o = await traceOne(s.url);
      if (!o) return { ...s, status: 'unreachable' };
      const blocked = (AI_BLOCKED[s.provider] || []).includes(o.loc);
      return { ...s, status: blocked ? 'blocked' : 'ok', ip: o.ip, loc: o.loc };
    });
    return Promise.all(jobs);
  }
  const aiColor = (st) => (st === 'ok' ? GREEN : st === 'inferred-ok' ? YELLOW : st === 'unknown' ? YELLOW : RED);

  // ---- 检测: 流媒体 ----
  // 每项: {name, short, status: ok|unreachable|unknown|blocked, ms, loc, how: 实测|推断}
  // mode 'b' = 黑名单(名单内不可看), 'w' = 白名单(只有名单内可看)
  const STREAM_SERVICES = [
    { name: 'Netflix', short: 'Netflix', fav: 'https://www.netflix.com/favicon.ico', icon: 'netflix', mode: 'b', list: ['CN', 'RU', 'KP', 'SY'] },
    { name: 'YouTube', short: 'YouTube', fav: 'https://www.youtube.com/favicon.ico', icon: 'youtube', mode: 'b', list: ['CN', 'KP', 'IR', 'TM'] },
    { name: 'Disney+', short: 'Disney+', fav: 'https://www.disneyplus.com/favicon.ico', icon: 'disney', mode: 'w', list: ['US', 'CA', 'AU', 'NZ', 'JP', 'KR', 'TW', 'HK', 'SG', 'MY', 'TH', 'ID', 'PH', 'MX', 'BR', 'AR', 'CL', 'CO', 'PE', 'EC', 'UY', 'PY', 'BO', 'VE', 'CR', 'PA', 'GT', 'HN', 'SV', 'NI', 'DO', 'JM', 'TT', 'GB', 'IE', 'FR', 'DE', 'IT', 'ES', 'PT', 'NL', 'BE', 'LU', 'AT', 'CH', 'NO', 'SE', 'DK', 'FI', 'IS', 'PL', 'CZ', 'SK', 'HU', 'RO', 'BG', 'HR', 'SI', 'GR', 'TR', 'IL', 'ZA'] },
    { name: 'Prime Video', short: 'Prime', fav: 'https://www.primevideo.com/favicon.ico', icon: 'prime', mode: 'b', list: ['CN', 'RU', 'BY', 'KP', 'IR', 'SY', 'CU'] },
    { name: 'HBO Max', short: 'Max', fav: 'https://www.hbomax.com/favicon.ico', icon: 'hbomax', mode: 'w', list: ['US', 'GB', 'DE', 'FR', 'IT', 'ES', 'NL', 'SE', 'NO', 'DK', 'FI', 'PL', 'PT', 'TR', 'JP', 'KR', 'TW', 'HK', 'SG', 'AU', 'NZ', 'CA', 'MX', 'BR', 'AR', 'CL', 'CO', 'IN', 'ID', 'MY', 'PH', 'TH', 'VN'] },
    { name: 'Hulu', short: 'Hulu', fav: 'https://www.hulu.com/favicon.ico', icon: 'hulu', mode: 'w', list: ['US'] },
    { name: 'Spotify', short: 'Spotify', fav: 'https://open.spotify.com/favicon.ico', icon: 'spotify', mode: 'b', list: ['CN', 'RU', 'BY', 'KP', 'IR', 'SY', 'CU'] },
    { name: 'TikTok', short: 'TikTok', fav: 'https://www.tiktok.com/favicon.ico', icon: 'tiktok', mode: 'b', list: ['CN', 'HK', 'IN', 'AF', 'KP'] },
    { name: 'Crunchyroll', short: 'Crunchy', fav: 'https://www.crunchyroll.com/favicon.ico', icon: 'crunchyroll', mode: 'b', list: ['CN', 'RU', 'BY', 'KP'], trace: 'https://www.crunchyroll.com/cdn-cgi/trace' },
    { name: '巴哈姆特动画疯', short: '巴哈', fav: 'https://ani.gamer.com.tw/favicon.ico', icon: 'bahamut', mode: 'w', list: ['TW'], trace: 'https://ani.gamer.com.tw/cdn-cgi/trace' },
    { name: 'Abema', short: 'Abema', fav: 'https://abema.tv/favicon.ico', icon: 'abema', mode: 'w', list: ['JP'] },
    { name: 'BBC iPlayer', short: 'BBC', fav: 'https://www.bbc.co.uk/favicon.ico', icon: 'bbc', mode: 'w', list: ['GB'] },
  ];
  async function reachMs(url) {
    const t0 = Date.now();
    try {
      const r = await ctx.http.get(url + '?_=' + Math.random(), httpOpts(6000));
      if (!r) return null;
      return Date.now() - t0;
    } catch (e) { return null; }
  }
  async function checkStream(exitLoc) {
    const jobs = STREAM_SERVICES.map(async (s) => {
      const [ms, own] = await Promise.all([
        reachMs(s.fav),
        s.trace ? traceOne(s.trace) : Promise.resolve(null),
      ]);
      const loc = own ? own.loc : exitLoc;
      const how = own ? '实测' : '推断';
      if (ms == null) return { ...s, status: 'unreachable', ms: null, loc, how };
      if (!loc) return { ...s, status: 'unknown', ms, loc, how };
      const inArea = s.mode === 'b' ? !s.list.includes(loc) : s.list.includes(loc);
      return { ...s, status: inArea ? 'ok' : 'blocked', ms, loc, how };
    });
    return Promise.all(jobs);
  }
  const streamColor = (st) => (st === 'ok' ? GREEN : st === 'unknown' ? YELLOW : RED);

  // ---- 取数 ----
  let report = null, ai = null, stream = null, fromCache = false;
  try {
    const url = fixedIp
      ? 'https://ipx.al/api/report/' + encodeURIComponent(fixedIp)
      : 'https://ipx.al/api/report/self';
    const [rep, aiRes, ex] = await Promise.all([
      (async () => {
        const r = await ctx.http.get(url, httpOpts(15000));
        if (!r || r.status < 200 || r.status >= 300) throw new Error('HTTP ' + (r && r.status));
        const d = await r.json();
        if (!d || !d.ip || !d.health) throw new Error('报告为空');
        return d;
      })(),
      checkAI(),
      traceOne('https://www.cloudflare.com/cdn-cgi/trace'),
    ]);
    report = rep;
    ai = aiRes;
    // Gemini 是按地区推断的: ipinfo 没取到时, 用报告里的出口国家推断 (和网页版一个意思)
    const gem = (ai || []).find((x) => x.name === 'Gemini');
    if (gem && gem.status === 'unknown') {
      const cc2 = (rep.location && rep.location.country) || null;
      if (cc2) { gem.status = (AI_BLOCKED.google || []).includes(cc2) ? 'inferred-blocked' : 'inferred-ok'; gem.loc = cc2; }
    }
    const exitLoc = (ex && ex.loc) || (rep.location && rep.location.country) || null;
    stream = await checkStream(exitLoc);
    try { ctx.storage.setJSON('ip-health-full', { at: now.toISOString(), report, ai, stream }); } catch (e) {}
  } catch (e) {
    try {
      const last = ctx.storage.getJSON('ip-health-full');
      if (last && last.report) { report = last.report; ai = last.ai || []; stream = last.stream || []; fromCache = true; }
    } catch (e2) {}
    if (!report) {
      return {
        type: 'widget', padding: 16, gap: 6, refreshAfter,
        children: [
          row([{ type: 'image', src: 'sf-symbol:exclamationmark.triangle.fill', width: 16, height: 16, color: '#FF9500' },
            txt('加载失败', 15, 'semibold')]),
          txt(String((e && e.message) || e).slice(0, 60), 12, 'regular', GRAY),
        ],
      };
    }
  }

  const h = report.health || {};
  const score = typeof h.score === 'number' ? h.score : 0;
  const grade = h.grade || '';
  const loc = report.location || {};
  const cc = loc.country || '';
  const city = loc.city || '';
  const place = (COUNTRY[cc] || cc || '未知地区') + (city ? ' · ' + city : '');
  const ipShown = mask(report.ip);
  const asn = report.asn ? 'AS' + report.asn : '';
  const org = (report.org || '').split(' - ')[0];
  const typeLabel = TYPE_LABEL[(report.type && report.type.verdict) || 'unknown'] || '未知类型';
  const nativeLabel = NATIVE_LABEL[(report.native && report.native.verdict) || 'unknown'] || '';
  const humanPct = report.network && typeof report.network.humanPct === 'number' ? report.network.humanPct + '%' : null;
  // 风险行 (和网页版底部的 "风险: 匿名 1 · 黑名单 1 · 网络 3" 同款, 取自报告 categories 里的 anon / bl / net 三项 hits)
  const cats = Array.isArray(report.categories) ? report.categories : [];
  const catHits = (k) => { const c = cats.find((x) => x && x.key === k); return c && typeof c.hits === 'number' ? c.hits : null; };
  const riskAnon = catHits('anon'), riskBl = catHits('bl'), riskNet = catHits('net');
  const riskLine = (riskAnon !== null && riskBl !== null && riskNet !== null)
    ? '风险：匿名 ' + riskAnon + ' · 黑名单 ' + riskBl + ' · 网络 ' + riskNet : null;
  const fetchedAt = report.generatedAt || now.toISOString();
  const aiOk = (ai || []).filter((x) => x.status === 'ok' || x.status === 'inferred-ok').length;
  const streamOk = (stream || []).filter((x) => x.status === 'ok').length;

  const placeRow = row([
    txt(flag(cc) + ' ' + place, 15, 'semibold', undefined, { flex: 1, maxLines: 1, minScale: 0.8 }),
    { type: 'date', date: fetchedAt, format: 'relative', font: { size: 11 }, textColor: '#888888' },
  ]);

  // ---- 锁屏 ----
  if (family === 'accessoryCircular') {
    return { type: 'widget', children: [txt(String(score), 22, 'bold', scoreColor(score))] };
  }
  if (family === 'accessoryInline') {
    return { type: 'widget', children: [txt(label + ' ' + score + '分 ' + flag(cc) + ' ' + (COUNTRY[cc] || cc), 13, 'semibold')] };
  }
  if (family === 'accessoryRectangular') {
    return {
      type: 'widget', padding: 12, gap: 2, refreshAfter,
      children: [
        row([txt(flag(cc) + ' ' + place, 14, 'semibold', undefined, { flex: 1, maxLines: 1 }), txt(score + '分', 14, 'bold', scoreColor(score))]),
        row([txt(ipShown, 12, 'regular', GRAY, { flex: 1, maxLines: 1 }), txt(label, 11, 'regular', '#888888')]),
        row([txt('AI ' + aiOk + '/' + AI_SERVICES.length, 11, 'semibold', aiOk >= 7 ? GREEN : aiOk >= 4 ? YELLOW : RED),
          txt('流媒体 ' + streamOk + '/' + STREAM_SERVICES.length, 11, 'semibold', streamOk >= 6 ? GREEN : streamOk >= 3 ? YELLOW : RED),
          spacer(),
          checkItem('可', GREEN, 10), checkItem('未知', YELLOW, 10), checkItem('不可', RED, 10)]),
      ],
    };
  }

  // ---- 主屏幕小: 分数 + IP + 两项计数 ----
  if (family === 'systemSmall') {
    return {
      type: 'widget', padding: 14, gap: 4, refreshAfter,
      children: [
        txt(flag(cc) + ' ' + (COUNTRY[cc] || cc), 13, 'semibold', undefined, { maxLines: 1 }),
        txt(String(score), 34, 'bold', scoreColor(score)),
        txt(grade + ' · ' + typeLabel, 12, 'medium'),
        txt(ipShown, 12, 'regular', GRAY, { maxLines: 1, minScale: 0.7 }),
        txt('AI ' + aiOk + '/' + AI_SERVICES.length + '  ·  流媒体 ' + streamOk + '/' + STREAM_SERVICES.length, 12, 'semibold', undefined, { maxLines: 1, minScale: 0.8 }),
        spacer(),
        footerRow(fetchedAt, fromCache),
      ],
    };
  }

  // ---- 主屏幕中: 地点行 + 左右两栏(左: IP/ASN/类型, 右: 分数徽章+条+刻度) + AI/流媒体点点 + 底部 ----
  const mediumKids = [
    placeRow,
    {
      type: 'stack', direction: 'row', alignItems: 'start', gap: 12,
      children: [
        Object.assign(col([
          txt(ipShown, 18, 'bold', undefined, { maxLines: 1, minScale: 0.7 }),
          txt((asn ? asn + ' ' : '') + org, 11, 'regular', GRAY, { maxLines: 1, minScale: 0.7 }),
          txt(nativeLabel + ' · ' + typeLabel + (humanPct ? ' · 人类 ' + humanPct : ''), 11, 'medium', undefined, { maxLines: 1, minScale: 0.7 }),
        ], 2), { flex: 1 }),
        Object.assign(col([
          scoreBadgeRow(17),
          scoreBarRow(),
          scoreBarLabels(9),
        ], 2), { flex: 1 }),
      ],
    },
    row([txt('AI', 10, 'semibold', GRAY)].concat(ai.map((x) => checkItem(x.short === 'Anthropic' ? 'Anth.' : x.short, aiColor(x.status), 10))), 7),
    row([txt('流媒体', 10, 'semibold', GRAY)].concat(stream.slice(0, 6).map((x) => checkItem(x.short, streamColor(x.status), 10))), 7),
    row(stream.slice(6).map((x) => checkItem(x.short, streamColor(x.status), 10)), 7),
    labelFooter(),
  ];
  if (family !== 'systemLarge' && family !== 'systemExtraLarge') {
    return { type: 'widget', padding: 12, gap: 3, refreshAfter, children: mediumKids };
  }

  // ---- 主屏幕大: 地点行(更新时间) + 左右两栏(左: IP/ASN/类型/风险行, 右: 下移对齐的分数徽章+▼+小条+刻度) + 三栏表(表头一行 + 数据三栏, 行对齐) + 底部空白顶上去 ----
  // 名字直接套进椭圆胶囊: 底色和字色都跟随深浅模式 — 深色模式用深底+亮字, 浅色模式用浅底+深字 (之前写死深底, 白色模式下椭圆像黑块子)
  // 名字椭圆: 固定宽度 72, 字用左右 spacer 居中, 所有椭圆一样大
  function namePill(text, color, size, pad) {
    const bg = color; // v72: 实心椭圆
    const tc = '#FFFFFF';
    const t = txt(text, size, 'regular', tc, { maxLines: 1, minScale: 1 });
    return {
      type: 'stack', direction: 'row', alignItems: 'center',
      backgroundColor: bg, borderRadius: 10, padding: pad || [1, 6], width: 72,
      children: [spacer(), t, spacer()],
    };
  }
  // 服务名前的小图标 (官网 favicon) + 名字椭圆 (固定宽 72, 字居中); 名字不缩放 (minScale 1), 粗细统一
  function serviceLabel(x, size, useShort, color) {
    return {
      type: 'stack', direction: 'row', alignItems: 'center', gap: 4,
      children: [
        { type: 'image', src: ICONS[x.icon] || '', width: 12, height: 12, resizeMode: 'contain', borderRadius: 3 },
        namePill(useShort ? x.short : x.name, color, size),
      ],
    };
  }
  // 每行 = 图标 + 名字椭圆 (固定宽, 椭圆颜色就是状态)
  function tableRows(items, colorFn, nameSize, useShort) {
    return items.map((x) => row([
      serviceLabel(x, nameSize || 11, useShort, colorFn(x.status)),
    ], 4));
  }
  const bigKids = [
    row([
      txt(flag(cc) + ' ' + place, 14, 'semibold', undefined, { flex: 1, maxLines: 1, minScale: 0.8 }),
      txt('更新 ' + fmtUpdate(fetchedAt) + (fromCache ? ' · 缓存' : '') + ' · v72', 10, 'regular', '#888888'),
    ], 4),
    {
      type: 'stack', direction: 'row', alignItems: 'start', gap: 12,
      children: [
        Object.assign(col([
          txt(ipShown, 18, 'bold', undefined, { maxLines: 1, minScale: 0.7 }),
          txt((asn ? asn + ' ' : '') + nativeLabel + ' · ' + typeLabel + (humanPct ? ' · 人类 ' + humanPct : ''), 11, 'medium', undefined, { maxLines: 1, minScale: 0.7 }),
          ...(riskLine ? [txt(riskLine, 11, 'medium', '#FF9500', { maxLines: 1, minScale: 0.7 })] : []),
        ], 2), { flex: 1 }),
        Object.assign(col([
          spacer(6),
          scoreBadgeRow(17, true, 11),
          scoreBarRow(),
          scoreBarLabels(9),
        ], 2), { flex: 1 }),
      ],
    },
    // 两个罩子卡片: AI 一张 (标题 + 8 行), 流媒体两列拼一张 (标题 + 左右各 6 行); 卡片底色比 widget 底略深/浅一档, 圆角 12, 内边距 [6, 8]
    // 标题和数据行分开两层: 外层行距 8(标题到第一行的距离, 两张卡片一样, 所以三栏第一行上下对齐);
    // 内层数据行距 AI 7、流媒体 20.2——把左边 AI 拉下来对齐右边 (AI 9 行 gap 7 与流媒体 6 行 gap 20.2 同高), 不压缩右边
    // v40: 罩子加了内边距后整块变高, 底行被截掉, 所以 padding [10,8]->[6,8]、外层 12->8、AI 11->10、流媒体 22->20, 共收紧约 29pt 让它装进大组件
    {
      type: 'stack', direction: 'row', alignItems: 'start', gap: 10,
      children: [
        Object.assign(col([
          Object.assign(row([txt('AI 检测', 13, 'semibold', undefined, { maxLines: 1, minScale: 0.8 }), spacer(), txt(aiOk + '/' + AI_SERVICES.length + ' 可用', 10, 'regular', GRAY, { maxLines: 1, minScale: 0.8 })]), { height: 18 }),
          col(tableRows(ai.map((x) => (x.name === 'Anthropic API' ? { ...x, name: 'Anthropic' } : x.name === 'OpenAI API' ? { ...x, name: 'OpenAI' } : x)), aiColor, 11, false), 7),
        ], 8), { flex: 1, backgroundColor: CARD_BG, borderRadius: 12, padding: [6, 8] }),
        Object.assign(col([
          Object.assign(row([txt('流媒体', 11.5, 'semibold', undefined, { maxLines: 1, minScale: 0.8 }), spacer(), txt(streamOk + '/' + STREAM_SERVICES.length + ' 可看', 10, 'regular', GRAY, { maxLines: 1, minScale: 0.8 })]), { height: 18 }),
          {
            type: 'stack', direction: 'row', alignItems: 'start', gap: 10,
            children: [
              Object.assign(col(tableRows(stream.slice(0, 6), streamColor, 11, true), 20.2), { flex: 1 }),
              Object.assign(col(tableRows(stream.slice(6), streamColor, 11, true), 20.2), { flex: 1 }),
            ],
          },
        ], 8), { flex: 2, backgroundColor: CARD_BG, borderRadius: 12, padding: [6, 8] }),
      ],
    },
    { type: 'spacer', flex: 1 },
  ];
  return { type: 'widget', padding: 16, gap: 8, refreshAfter, backgroundColor: '#00000000', children: bigKids };
}