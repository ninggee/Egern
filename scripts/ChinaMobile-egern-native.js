// 中国移动去广告 — Egern 原生版（2026-12-07）
// 为什么要原生版：Surge 兼容层不把响应正文/响应头交给脚本，
// 7 条 http-response 规则全部静默失败（只有 http-request 的开屏拦截能用）。
// 已验证：MITM 正常、AES 密钥正确、x-pen: 14 和 x-nonce 都在、
// 过滤逻辑会把首页从 12 个区段减到 8 个。问题只在兼容层不传 body/headers。
// 本文件改用 Egern 原生 ctx API（body_required: true 保证传正文，
// ctx.response.headers.get() 直接读响应头），再把同一份 Surge 逻辑包进来跑。
// 原脚本：muktsoen/SurgeRules 的 Surge 移植版，源自 ccyykk666 的 Loon 插件。
// 8 个开关通过 scriptings 的 env 传入（见下方 Egern.yaml 片段），默认与模块一致。

// ---- TextEncoder / TextDecoder 垫片（仅在平台缺失时定义，写到 globalThis） ----
if (typeof globalThis.TextEncoder === "undefined") {
  globalThis.TextEncoder = function () {};
  globalThis.TextEncoder.prototype.encode = function (str) {
    str = String(str);
    var out = [];
    for (var i = 0; i < str.length; i++) {
      var c = str.charCodeAt(i);
      if (c < 0x80) { out.push(c); }
      else if (c < 0x800) { out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f)); }
      else if (c >= 0xd800 && c < 0xdc00 && i + 1 < str.length) {
        var c2 = str.charCodeAt(i + 1);
        if (c2 >= 0xdc00 && c2 < 0xe000) {
          var cp = 0x10000 + ((c - 0xd800) << 10) + (c2 - 0xdc00);
          out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
          i++;
        } else { out.push(0xef, 0xbf, 0xbd); }
      }
      else if (c >= 0xdc00 && c < 0xe000) { out.push(0xef, 0xbf, 0xbd); }
      else { out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f)); }
    }
    return new Uint8Array(out);
  };
}
if (typeof globalThis.TextDecoder === "undefined") {
  globalThis.TextDecoder = function () {};
  globalThis.TextDecoder.prototype.decode = function (bytes) {
    var out = "";
    var i = 0;
    while (i < bytes.length) {
      var b = bytes[i];
      var cp, len;
      if (b < 0x80) { cp = b; len = 1; }
      else if ((b & 0xe0) === 0xc0) { cp = b & 0x1f; len = 2; }
      else if ((b & 0xf0) === 0xe0) { cp = b & 0x0f; len = 3; }
      else { cp = b & 0x07; len = 4; }
      for (var j = 1; j < len && i + j < bytes.length; j++) { cp = (cp << 6) | (bytes[i + j] & 0x3f); }
      i += len;
      if (cp < 0x10000) { out += String.fromCharCode(cp); }
      else { cp -= 0x10000; out += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff)); }
    }
    return out;
  };
}


// ---- Surge 逻辑（原封不动），$request / $response / $argument / $done 由调用方传入 ----
function runChinaMobile($request, $response, $argument, $done) {
// 中国移动去广告（Surge 移植版）
// 原作者：ccyykk666（Loon 插件，2026-10-24）
// 来源：https://raw.githubusercontent.com/ccyykk666/Loon-Plugin/main/plugins/china-mobile/remove_ads.js
// 移植改动：
//   1. 前置纯 JS AES-128-CBC 垫片，模拟 Loon 的 $crypto.aes（Surge 没有该 API）。
//   2. $argument 由对象改为分号分隔字符串解析，模块 #!arguments 保留 8 个开关。
//   3. 补 Loon Rewrite 两条：支付弹窗 data=null、广告过滤接口 body=[]。
// 其余逻辑与原脚本一致。
// Surge 移植垫片：模拟 Loon 的 $crypto.aes（AES-CBC + PKCS7）。
// S-box 由 GF(2^8) 逆元 + 仿射变换程序生成，不依赖硬编码大表。
// 所有辅助函数带 __cm_ 前缀，置于文件顶层，原脚本 IIFE 内可直接访问。
// $crypto 只在平台未提供时定义（即 Surge 环境），Loon 下用平台实现。
function __cm_gfMul(a, b) {
  var p = 0;
  for (var i = 0; i < 8; i++) {
    if (b & 1) p ^= a;
    var hi = a & 0x80;
    a = (a << 1) & 0xff;
    if (hi) a ^= 0x1b;
    b >>= 1;
  }
  return p;
}
function __cm_gfPow(a, e) {
  var r = 1;
  while (e) {
    if (e & 1) r = __cm_gfMul(r, a);
    a = __cm_gfMul(a, a);
    e >>= 1;
  }
  return r;
}
function __cm_rotl8(x, n) {
  return ((x << n) | (x >> (8 - n))) & 0xff;
}
var __cm_SBOX = new Array(256);
var __cm_INV_SBOX = new Array(256);
for (var __cm_i = 0; __cm_i < 256; __cm_i++) {
  var __cm_inv = __cm_i === 0 ? 0 : __cm_gfPow(__cm_i, 254);
  var __cm_s = (__cm_inv ^ __cm_rotl8(__cm_inv, 1) ^ __cm_rotl8(__cm_inv, 2) ^ __cm_rotl8(__cm_inv, 3) ^ __cm_rotl8(__cm_inv, 4) ^ 0x63) & 0xff;
  __cm_SBOX[__cm_i] = __cm_s;
  __cm_INV_SBOX[__cm_s] = __cm_i;
}
function __cm_expandKey(keyBytes) {
  var Nk = keyBytes.length / 4;
  var Nr = Nk + 6;
  var w = new Array(4 * (Nr + 1));
  for (var i = 0; i < Nk; i++) {
    w[i] = ((keyBytes[4 * i] << 24) | (keyBytes[4 * i + 1] << 16) | (keyBytes[4 * i + 2] << 8) | keyBytes[4 * i + 3]) >>> 0;
  }
  var rcon = 1;
  for (i = Nk; i < 4 * (Nr + 1); i++) {
    var t = w[i - 1];
    if (i % Nk === 0) {
      t = (((__cm_SBOX[(t >> 16) & 0xff] << 24) | (__cm_SBOX[(t >> 8) & 0xff] << 16) | (__cm_SBOX[t & 0xff] << 8) | __cm_SBOX[(t >> 24) & 0xff]) ^ (rcon << 24)) >>> 0;
      rcon = __cm_gfMul(rcon, 2);
    } else if (Nk > 6 && i % Nk === 4) {
      t = ((__cm_SBOX[(t >> 24) & 0xff] << 24) | (__cm_SBOX[(t >> 16) & 0xff] << 16) | (__cm_SBOX[(t >> 8) & 0xff] << 8) | __cm_SBOX[t & 0xff]) >>> 0;
    }
    w[i] = (w[i - Nk] ^ t) >>> 0;
  }
  return { w: w, Nr: Nr };
}
function __cm_addRoundKey(s, w, round) {
  for (var c = 0; c < 4; c++) {
    var word = w[round * 4 + c];
    s[4 * c] ^= (word >>> 24) & 0xff;
    s[4 * c + 1] ^= (word >>> 16) & 0xff;
    s[4 * c + 2] ^= (word >>> 8) & 0xff;
    s[4 * c + 3] ^= word & 0xff;
  }
}
function __cm_subBytes(s) {
  for (var i = 0; i < 16; i++) s[i] = __cm_SBOX[s[i]];
}
function __cm_invSubBytes(s) {
  for (var i = 0; i < 16; i++) s[i] = __cm_INV_SBOX[s[i]];
}
function __cm_shiftRows(s) {
  var t = s.slice();
  for (var r = 1; r < 4; r++) for (var c = 0; c < 4; c++) s[4 * c + r] = t[4 * ((c + r) % 4) + r];
}
function __cm_invShiftRows(s) {
  var t = s.slice();
  for (var r = 1; r < 4; r++) for (var c = 0; c < 4; c++) s[4 * c + r] = t[4 * ((c - r + 4) % 4) + r];
}
function __cm_mixColumns(s) {
  for (var c = 0; c < 4; c++) {
    var i = 4 * c;
    var a0 = s[i], a1 = s[i + 1], a2 = s[i + 2], a3 = s[i + 3];
    s[i] = __cm_gfMul(a0, 2) ^ __cm_gfMul(a1, 3) ^ a2 ^ a3;
    s[i + 1] = a0 ^ __cm_gfMul(a1, 2) ^ __cm_gfMul(a2, 3) ^ a3;
    s[i + 2] = a0 ^ a1 ^ __cm_gfMul(a2, 2) ^ __cm_gfMul(a3, 3);
    s[i + 3] = __cm_gfMul(a0, 3) ^ a1 ^ a2 ^ __cm_gfMul(a3, 2);
  }
}
function __cm_invMixColumns(s) {
  for (var c = 0; c < 4; c++) {
    var i = 4 * c;
    var a0 = s[i], a1 = s[i + 1], a2 = s[i + 2], a3 = s[i + 3];
    s[i] = __cm_gfMul(a0, 14) ^ __cm_gfMul(a1, 11) ^ __cm_gfMul(a2, 13) ^ __cm_gfMul(a3, 9);
    s[i + 1] = __cm_gfMul(a0, 9) ^ __cm_gfMul(a1, 14) ^ __cm_gfMul(a2, 11) ^ __cm_gfMul(a3, 13);
    s[i + 2] = __cm_gfMul(a0, 13) ^ __cm_gfMul(a1, 9) ^ __cm_gfMul(a2, 14) ^ __cm_gfMul(a3, 11);
    s[i + 3] = __cm_gfMul(a0, 11) ^ __cm_gfMul(a1, 13) ^ __cm_gfMul(a2, 9) ^ __cm_gfMul(a3, 14);
  }
}
function __cm_encryptBlock(input, exp) {
  var s = input.slice();
  __cm_addRoundKey(s, exp.w, 0);
  for (var round = 1; round < exp.Nr; round++) {
    __cm_subBytes(s);
    __cm_shiftRows(s);
    __cm_mixColumns(s);
    __cm_addRoundKey(s, exp.w, round);
  }
  __cm_subBytes(s);
  __cm_shiftRows(s);
  __cm_addRoundKey(s, exp.w, exp.Nr);
  return s;
}
function __cm_decryptBlock(input, exp) {
  var s = input.slice();
  __cm_addRoundKey(s, exp.w, exp.Nr);
  for (var round = exp.Nr - 1; round >= 1; round--) {
    __cm_invShiftRows(s);
    __cm_invSubBytes(s);
    __cm_addRoundKey(s, exp.w, round);
    __cm_invMixColumns(s);
  }
  __cm_invShiftRows(s);
  __cm_invSubBytes(s);
  __cm_addRoundKey(s, exp.w, 0);
  return s;
}
function __cm_toArray(data) {
  var out = new Array(data.length);
  for (var i = 0; i < data.length; i++) out[i] = data[i] & 0xff;
  return out;
}
function __cm_cbcEncrypt(data, key, iv) {
  var exp = __cm_expandKey(key);
  var pad = 16 - (data.length % 16);
  var out = [];
  var prev = iv.slice();
  for (var off = 0; off < data.length + pad; off += 16) {
    var block = new Array(16);
    for (var i = 0; i < 16; i++) {
      block[i] = ((off + i < data.length ? data[off + i] : pad) ^ prev[i]) & 0xff;
    }
    var enc = __cm_encryptBlock(block, exp);
    for (var j = 0; j < 16; j++) out.push(enc[j]);
    prev = enc;
  }
  return out;
}
function __cm_cbcDecrypt(data, key, iv) {
  if (data.length === 0 || data.length % 16 !== 0) throw new Error("bad ciphertext length");
  var exp = __cm_expandKey(key);
  var out = [];
  var prev = iv.slice();
  for (var off = 0; off < data.length; off += 16) {
    var block = data.slice(off, off + 16);
    var dec = __cm_decryptBlock(block, exp);
    for (var i = 0; i < 16; i++) dec[i] ^= prev[i];
    for (var j = 0; j < 16; j++) out.push(dec[j]);
    prev = block;
  }
  var pad = out[out.length - 1];
  if (pad < 1 || pad > 16) throw new Error("bad padding");
  for (var i = 0; i < pad; i++) {
    if (out[out.length - 1 - i] !== pad) throw new Error("bad padding");
  }
  return out.slice(0, out.length - pad);
}
if (typeof $crypto === "undefined") {
  var $crypto = {
    aes: {
      encrypt: function (data, opts) {
        if (!opts || opts.mode !== "cbc" || opts.padding !== "pkcs7") throw new Error("unsupported aes options");
        return { ciphertext: __cm_cbcEncrypt(__cm_toArray(data), __cm_toArray(opts.key), __cm_toArray(opts.iv)) };
      },
      decrypt: function (data, opts) {
        if (!opts || opts.mode !== "cbc" || opts.padding !== "pkcs7") throw new Error("unsupported aes options");
        return __cm_cbcDecrypt(__cm_toArray(data), __cm_toArray(opts.key), __cm_toArray(opts.iv));
      }
    }
  };
}

// Surge 移植：$argument 解析。Loon 传对象，Surge 传字符串（模块 argument 参数）。
// 字符串格式为分号分隔的 k:v（模块里拼，不含逗号，避免 [Script] 行解析问题）。
// 无法识别的值不写入，交给脚本内 ARGUMENT_DEFAULTS 兜底（占位符未替换时也安全）。
function __parseSurgeArgs() {
  var a = (typeof $argument !== "undefined") ? $argument : undefined;
  if (a && typeof a === "object") return a;
  var o = {};
  if (typeof a === "string") {
    var parts = a.split(";");
    for (var i = 0; i < parts.length; i++) {
      var kv = parts[i].split(":");
      if (kv.length === 2) {
        if (kv[1] === "true" || kv[1] === "1") o[kv[0]] = true;
        else if (kv[1] === "false" || kv[1] === "0") o[kv[0]] = false;
      }
    }
  }
  return o;
}

(function () {
  "use strict";

  if (
    typeof $response !== "object" ||
    Number($response.status) !== 200 ||
    !$response.body ||
    typeof $request !== "object" ||
    !$request.url
  ) {
    $done({});
    return;
  }

  var responseBody = $response.body;
  var url = String($request.url);

  var AES_KEY = "RYV0hCV1lV25KYVJ";
  var AES_IV = "VjFSQ1ZtVkQxRTlQ";
  var H5_AES_KEY = "UVic06tpXgMNiApm";
  var H5_AES_IV = "9791027341711819";
  var RECHARGE_AES_KEY = "043AOQGK6ykklyZA";

  var ARGUMENTS = __parseSurgeArgs();

  var ARGUMENT_DEFAULTS = {
    HideTopFamily: false,
    HideTopAge: false,
    HideTopPhone: false,
    HideTopNearby: false,
    HideTopAI: false,
    HideTopEnterprise: false,
    BottomClean: true,
    MineClean: true
  };

  function enabled(name) {
    var value = Object.prototype.hasOwnProperty.call(ARGUMENTS, name)
      ? ARGUMENTS[name]
      : ARGUMENT_DEFAULTS[name];
    return value === true || value === "true" || value === 1 || value === "1";
  }

  // Surge 移植补充：Loon Rewrite 两条（原 response.json 改写），在解密前处理。
  if (/\/i\/v1\/pay\/popWindowQry\//.test(url)) {
    try {
      var __pop = JSON.parse(responseBody);
      if (__pop && typeof __pop === "object") __pop.data = null;
      $done({body: JSON.stringify(__pop)});
    } catch (e) { $done({}); }
    return;
  }
  if (/AdInfoFilter\/getAdInfos(?:\?|$)/.test(url) && enabled("MineClean")) {
    try {
      var __ad = JSON.parse(responseBody);
      if (__ad && typeof __ad === "object") __ad.body = [];
      $done({body: JSON.stringify(__ad)});
    } catch (e) { $done({}); }
    return;
  }

  var isNavigationRequest = /\/DN\/init\/getNavigation(?:\?|$)/.test(url);
  if (
    isNavigationRequest &&
    !enabled("HideTopFamily") &&
    !enabled("HideTopAge") &&
    !enabled("HideTopPhone") &&
    !enabled("HideTopNearby") &&
    !enabled("HideTopAI") &&
    !enabled("HideTopEnterprise") &&
    !enabled("BottomClean")
  ) {
    $done({});
    return;
  }

  var isBottomNavigationRequest = /\/DN\/bottomNavigationService\/getNavigationInfo(?:\?|$)/.test(url);
  if (isBottomNavigationRequest && !enabled("BottomClean")) {
    $done({});
    return;
  }

  var isMyPageRequest = /\/DN\/myPageNew\/getMyPageNew(?:\?|$)/.test(url);
  if (isMyPageRequest && !enabled("MineClean")) {
    $done({});
    return;
  }

  var isRechargeRequest = /\/i\/v1\/cust\/(?:aiMainQry|iopBatchQry)\//.test(url);
  var isH5ServicePageRequest = /^https:\/\/h\.app\.coc\.10086\.cn\/biz-orange\/DA\/baseServiceFunction\/getAdverList(?:\?|$)/.test(url);
  var isH5Request =
    isH5ServicePageRequest ||
    /\/(?:DH\/(?:message_query\/message\/query\/list|myCardVoucher\/getBannerList)|DA\/commonBoard\/getCommonBoard)(?:\?|$)/.test(url);
  var xPen = isRechargeRequest
    ? ""
    : String(getHeader($response.headers, "x-pen"));

  if (
    (!isRechargeRequest && isH5Request && xPen !== "1") ||
    (!isRechargeRequest && !isH5Request && xPen !== "14")
  ) {
    $done({});
    return;
  }

  var encoder = new TextEncoder();
  var decoder = new TextDecoder();
  var utf8Encode = function (text) { return encoder.encode(text); };
  var utf8Decode = function (bytes) { if (bytes && !(bytes instanceof Uint8Array) && !(bytes instanceof ArrayBuffer) && typeof bytes.length === "number") { bytes = new Uint8Array(bytes); } return decoder.decode(bytes); };

  var BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  var BASE64_DECODE = (function () {
    var map = [];
    for (var i = 0; i < 64; i++) map[BASE64.charCodeAt(i)] = i;
    return map;
  })();

  function base64Decode(text) {
    text = String(text).replace(/\s+/g, "");
    var length = text.length;
    if (!length || length % 4 !== 0) throw new Error("base64");
    var padding = text.charCodeAt(length - 1) === 61
      ? (text.charCodeAt(length - 2) === 61 ? 2 : 1)
      : 0;
    var bytes = new Uint8Array((length >>> 2) * 3 - padding);
    var output = 0;
    for (var i = 0; i < length; i += 4) {
      var c0 = BASE64_DECODE[text.charCodeAt(i)];
      var c1 = BASE64_DECODE[text.charCodeAt(i + 1)];
      var code2 = text.charCodeAt(i + 2);
      var code3 = text.charCodeAt(i + 3);
      var c2 = code2 === 61 ? 0 : BASE64_DECODE[code2];
      var c3 = code3 === 61 ? 0 : BASE64_DECODE[code3];
      if (
        c0 === undefined ||
        c1 === undefined ||
        c2 === undefined ||
        c3 === undefined
      ) throw new Error("base64");
      var value = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
      bytes[output++] = (value >>> 16) & 0xff;
      if (code2 !== 61) bytes[output++] = (value >>> 8) & 0xff;
      if (code3 !== 61) bytes[output++] = value & 0xff;
    }
    return bytes;
  }

  function base64Encode(bytes) {
    var text = "";
    for (var i = 0; i < bytes.length; i += 3) {
      var a = bytes[i];
      var b = i + 1 < bytes.length ? bytes[i + 1] : 0;
      var c = i + 2 < bytes.length ? bytes[i + 2] : 0;
      var value = (a << 16) | (b << 8) | c;
      text += BASE64.charAt((value >>> 18) & 0x3f);
      text += BASE64.charAt((value >>> 12) & 0x3f);
      text += i + 1 < bytes.length ? BASE64.charAt((value >>> 6) & 0x3f) : "=";
      text += i + 2 < bytes.length ? BASE64.charAt(value & 0x3f) : "=";
    }
    return text;
  }

  function aesCbcEncrypt(bytes, key, iv) {
    return $crypto.aes.encrypt(bytes, { mode: "cbc", key: key, iv: iv, padding: "pkcs7" }).ciphertext;
  }

  function aesCbcDecrypt(bytes, key, iv) {
    return $crypto.aes.decrypt(bytes, { mode: "cbc", key: key, iv: iv, padding: "pkcs7" });
  }

  function leftRotate(value, count) {
    return ((value << count) | (value >>> (32 - count))) >>> 0;
  }

  function md5(text) {
    var bytes = Array.from(utf8Encode(text));
    var bitLength = bytes.length * 8;
    bytes.push(0x80);
    while (bytes.length % 64 !== 56) bytes.push(0);
    var low = bitLength >>> 0;
    var high = Math.floor(bitLength / 0x100000000) >>> 0;
    for (var i = 0; i < 4; i++) bytes.push((low >>> (8 * i)) & 0xff);
    for (i = 0; i < 4; i++) bytes.push((high >>> (8 * i)) & 0xff);

    var shifts = [
      7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
      5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
      4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
      6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21
    ];
    var constants = [];
    for (i = 0; i < 64; i++) constants[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0;

    var a0 = 0x67452301;
    var b0 = 0xefcdab89;
    var c0 = 0x98badcfe;
    var d0 = 0x10325476;

    for (var offset = 0; offset < bytes.length; offset += 64) {
      var words = new Array(16);
      for (i = 0; i < 16; i++) {
        var at = offset + i * 4;
        words[i] = (bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16) | (bytes[at + 3] << 24)) >>> 0;
      }
      var a = a0;
      var b = b0;
      var c = c0;
      var d = d0;
      for (i = 0; i < 64; i++) {
        var f;
        var g;
        if (i < 16) {
          f = (b & c) | (~b & d);
          g = i;
        } else if (i < 32) {
          f = (d & b) | (~d & c);
          g = (5 * i + 1) % 16;
        } else if (i < 48) {
          f = b ^ c ^ d;
          g = (3 * i + 5) % 16;
        } else {
          f = c ^ (b | ~d);
          g = (7 * i) % 16;
        }
        var oldD = d;
        d = c;
        c = b;
        var sum = (a + (f >>> 0) + constants[i] + words[g]) >>> 0;
        b = (b + leftRotate(sum, shifts[i])) >>> 0;
        a = oldD;
      }
      a0 = (a0 + a) >>> 0;
      b0 = (b0 + b) >>> 0;
      c0 = (c0 + c) >>> 0;
      d0 = (d0 + d) >>> 0;
    }

    function littleEndianHex(value) {
      var result = "";
      for (var i = 0; i < 4; i++) result += ("0" + ((value >>> (i * 8)) & 0xff).toString(16)).slice(-2);
      return result;
    }

    return littleEndianHex(a0) + littleEndianHex(b0) + littleEndianHex(c0) + littleEndianHex(d0);
  }

  function getHeader(headers, wanted) {
    if (!headers) return undefined;
    wanted = wanted.toLowerCase();
    for (var name in headers) {
      if (Object.prototype.hasOwnProperty.call(headers, name) && name.toLowerCase() === wanted) return headers[name];
    }
    return undefined;
  }

  function setHeader(headers, wanted, value) {
    var lower = wanted.toLowerCase();
    for (var name in headers) {
      if (Object.prototype.hasOwnProperty.call(headers, name) && name.toLowerCase() === lower) {
        headers[name] = value;
        return;
      }
    }
    headers[wanted] = value;
  }

  function deleteHeader(headers, wanted) {
    var lower = wanted.toLowerCase();
    for (var name in headers) {
      if (Object.prototype.hasOwnProperty.call(headers, name) && name.toLowerCase() === lower) delete headers[name];
    }
  }

  function decryptJson(ciphertext, keyText, ivText) {
    return JSON.parse(
      utf8Decode(
        aesCbcDecrypt(
          base64Decode(ciphertext),
          utf8Encode(keyText),
          utf8Encode(ivText)
        )
      )
    );
  }

  function encryptJson(payload, keyText, ivText) {
    return base64Encode(
      aesCbcEncrypt(
        utf8Encode(JSON.stringify(payload)),
        utf8Encode(keyText),
        utf8Encode(ivText)
      )
    );
  }

  function signedResult(body) {
    var nonce = getHeader($request.headers, "x-nonce");
    if (nonce === undefined || nonce === null || nonce === "") {
      throw new Error("nonce");
    }

    var headers = {};
    var originalHeaders = $response.headers || {};
    for (var name in originalHeaders) {
      if (Object.prototype.hasOwnProperty.call(originalHeaders, name)) {
        headers[name] = originalHeaders[name];
      }
    }
    setHeader(headers, "r-token", md5(String(nonce) + "+" + body));
    deleteHeader(headers, "content-length");
    return { body: body, headers: headers };
  }

  function isWaterfallArea(area) {
    if (!area) return false;
    if (String(area.waterfall) === "1") return true;

    if (Array.isArray(area.additionInfo)) {
      for (var index = 0; index < area.additionInfo.length; index += 1) {
        var item = area.additionInfo[index];
        if (
          String(item && item.name).toLowerCase() === "waterfall" &&
          String(item && item.value) === "1"
        ) return true;
      }
    }

    return !!(
      area.additionInfoMap &&
      String(area.additionInfoMap.waterfall) === "1"
    );
  }

  function filterHomePage(payload) {
    var body = payload && payload.rspBody;
    if (!body || !Array.isArray(body.areaList)) return false;
    var changed = false;

    var removedAreas = {
      "20250923002": true,
      "20260529002": true,
      "20260508002": true,
      "20241010002": true,
      "20250609002": true,
      "20250929002": true,
      "20241115002": true,
      "20241213006": true,
      "20241115004": true,
      "20241119002": true
    };
    var before = body.areaList.length;
    body.areaList = body.areaList.filter(function (area) {
      return (
        !removedAreas[String(area && area.areaId)] &&
        !isWaterfallArea(area)
      );
    });
    changed = body.areaList.length !== before;
    var pageNo = Number(body.lastPageNo);

    if (
      (pageNo === 1 || (body.areaList.length === 0 && pageNo > 1)) &&
      body.lastPage !== true
    ) {
      body.lastPage = true;
      changed = true;
    }

    body.areaList.forEach(function (area) {
      var areaId = String(area && area.areaId);
      if (!Array.isArray(area.moduleList)) return;

      if (areaId === "20250829002") {
        var moduleCount = area.moduleList.length;
        area.moduleList = area.moduleList.filter(function (module) {
          return String(module && module.moduleId) !== "XBYYW01";
        });
        if (area.moduleList.length !== moduleCount) changed = true;

        var topSwitchByTabId = {
          "1": "HideTopFamily",
          "2": "HideTopAge",
          "3": "HideTopPhone",
          "4": "HideTopNearby",
          "5": "HideTopAI",
          "6": "HideTopEnterprise"
        };
        area.moduleList.forEach(function (module) {
          if (String(module && module.moduleId) !== "XBTB01" || !Array.isArray(module.codeTableList)) return;
          var tabCount = module.codeTableList.length;
          module.codeTableList = module.codeTableList.filter(function (tab) {
            var switchName = topSwitchByTabId[String(tab && tab.tabId)];
            return !switchName || !enabled(switchName);
          });
          if (module.codeTableList.length !== tabCount) changed = true;
        });
      }

      if (areaId === "20250829004") {
        area.moduleList.forEach(function (module) {
          if (String(module && module.moduleId) !== "XBAN01" || !Array.isArray(module.adverList)) return;
          var adCount = module.adverList.length;
          module.adverList = module.adverList.filter(function (adver) {
            return JSON.stringify(adver).indexOf("签到") < 0;
          });
          if (module.adverList.length !== adCount) changed = true;
        });
      }

      if (areaId === "20250829008") {
        area.moduleList.forEach(function (module) {
          if (String(module && module.moduleId) !== "XBZB01" || !Array.isArray(module.adverList)) return;
          module.adverList.forEach(function (adver) {
            if (
              String(adver && adver.cornerIsShow) !== "1" &&
              String(adver && adver.vCornerMarkShow) !== "1" &&
              !String(adver && adver.vCornerMark || "")
            ) return;
            adver.cornerIsShow = "0";
            adver.vCornerMarkShow = "0";
            adver.vCornerMark = "";
            changed = true;
          });
        });
      }
    });
    return changed;
  }

  function shouldHideTopTab(tab) {
    var channelId = String(tab && tab.channelId || "");
    if (channelId === "P00000063396") return enabled("HideTopFamily");
    if (channelId === "P00000063397") return enabled("HideTopAge");
    if (channelId === "P00000090722") return enabled("HideTopPhone");
    if (channelId === "P00000090723") return enabled("HideTopNearby");
    if (channelId === "P00000091556") return enabled("HideTopEnterprise");
    return false;
  }

  // 底栏 tab 的全部名字类字段值：只读名字类字段，不扫整个对象。
  // 旧版用 JSON.stringify(tab) 查「首页」/「我的」，tab 里任何嵌套字段
  // （子列表、描述、链接）带这两个词都会把 爱购/娱乐 之类错误地留下来。
  // 2026-12-08 修正：不再取第一个名字就返回——爱购/娱乐的 navigationName
  // 可能是「我的」这类上级分组名，会误留；改成收集全部名字，先排除已知
  // 不要的（爱购/娱乐/通话/通信/服务），再看有没有 首页/我的。
  function __cm_tabNames(tab) {
    var out = [];
    if (!tab || typeof tab !== "object") return out;
    var nameKeys = ["navigationName", "name", "title", "tabName", "label", "navigationTitle", "tabTitle", "text", "displayName", "navigationText"];
    var i, k, v;
    function pushName(s) {
      if (typeof s === "string") {
        s = s.replace(/^\s+|\s+$/g, "");
        if (s !== "") out.push(s);
      }
    }
    for (i = 0; i < nameKeys.length; i++) pushName(tab[nameKeys[i]]);
    // 名字可能包在一层子对象里（如 navigationInfo/tabInfo），只往下找一层名字类字段
    for (k in tab) {
      if (!Object.prototype.hasOwnProperty.call(tab, k)) continue;
      v = tab[k];
      if (v && typeof v === "object" && !Array.isArray(v)) {
        for (i = 0; i < nameKeys.length; i++) pushName(v[nameKeys[i]]);
      }
    }
    return out;
  }

  function cleanBottomNavigation(config) {
    if (!config) return false;
    // 省份配置里底栏可能包在 bnavigationService 下，先钻进去
    if (!Array.isArray(config.navigationList) && config.bnavigationService) {
      return cleanBottomNavigation(config.bnavigationService);
    }
    if (!Array.isArray(config.navigationList)) return false;
    // 白名单：底栏只保留「首页」与「我的」，其余全部去掉
    var changed = false;
    var nextList = [];
    config.navigationList.forEach(function (tab) {
      var names = __cm_tabNames(tab);
      var j, nm;
      var unwanted = false;
      var wanted = false;
      for (j = 0; j < names.length; j++) {
        nm = names[j];
        if (nm === "爱购" || nm === "娱乐" || nm === "通话" || nm === "通信" || nm === "服务") { unwanted = true; break; }
        if (nm === "首页" || nm === "我的") wanted = true;
      }
      // 名字里有不要的直接去掉；没有名字字段也不再用整对象子串兜底
      // （那是爱购/娱乐漏网的根源），只有明确是 首页/我的 才保留
      if (!unwanted && wanted) {
        if (
          String(tab && tab.navigationId) === "qw2305190519" &&
          String(tab.iconType) === "6" &&
          String(tab.lingxiFlag) === "1"
        ) {
          tab.lingxiFlag = "0";
          changed = true;
        }
        nextList.push(tab);
        return;
      }
      changed = true;
    });
    // 兜底：若白名单后一条都不剩（说明名称不在数据里），保留原列表，避免底栏全空
    if (nextList.length === 0) return changed;
    if (changed) config.navigationList = nextList;
    return changed;
  }

  function filterNavigation(payload) {
    var body = payload && payload.rspBody;
    if (!body) return false;
    var changed = false;

    var topTabs = body.labelList && body.labelList.topTabList;
    if (Array.isArray(topTabs)) {
      var topCount = topTabs.length;
      body.labelList.topTabList = topTabs.filter(function (tab) {
        return !shouldHideTopTab(tab);
      });
      if (body.labelList.topTabList.length !== topCount) changed = true;
    }

    if (enabled("BottomClean")) {
      if (cleanBottomNavigation(body.bnavigationService)) changed = true;
      // getNavigationInfo 可能把底栏直接放顶层 navigationList
      if (cleanBottomNavigation(body)) changed = true;
      if (Array.isArray(body.configProvinceList)) {
        body.configProvinceList.forEach(function (config) {
          if (cleanBottomNavigation(config)) changed = true;
        });
      }
    }

    return changed;
  }

  function filterSearchWords(payload) {
    var body = payload && payload.rspBody;
    if (!body || !Array.isArray(body.searchWordList) || body.searchWordList.length === 0) return false;
    body.searchWordList = [];
    return true;
  }

  function filterMyPage(payload) {
    if (!enabled("MineClean")) return false;
    var body = payload && payload.rspBody;
    if (!body || !Array.isArray(body.areaList)) return false;
    var removedAreas = {
      "20260610006": true,
      "20230721008": true,
      "20230721012": true,
      "20251024002": true,
      "20230721020": true,
      "20251230002": true,
      "20240624002": true,
      "20250219002": true,
      "20230721040": true,
      "20230928004": true,
      "20240708002": true,
      "20230721034": true
    };
    var before = body.areaList.length;
    body.areaList = body.areaList.filter(function (area) {
      return !removedAreas[String(area && area.areaId)];
    });
    return body.areaList.length !== before;
  }

  function filterServicePages(payload) {
    var body = payload && payload.rspBody;
    if (!body || !Array.isArray(body.areaList)) return false;
    var isRemainingPage = String(body.pageCode) === "00028";
    var isBalancePage = String(body.pageCode) === "00040";

    var waterfallAreas = {
      "20260320004": true,
      "20260320008": true,
      "20260320012": true,
      "20260320016": true,
      "20260320020": true
    };
    var waterfallFloors = {
      "20260320006": true,
      "20260320010": true,
      "20260320014": true,
      "20260320018": true,
      "20260320022": true
    };
    var clearWaterfall = !!(
      body.waterfall &&
      waterfallFloors[String(body.waterfall.floorCode)]
    );
    if (!clearWaterfall) {
      for (var areaIndex = 0; areaIndex < body.areaList.length; areaIndex += 1) {
        var areaId = String(
          body.areaList[areaIndex] && body.areaList[areaIndex].areaId
        );
        if (waterfallAreas[areaId]) {
          clearWaterfall = true;
          break;
        }
      }
    }

    var removedAreas = {
      "20230515006": true,
      "20230609002": true,
      "20230515007": true,
      "20230621006": true,
      "20230621022": true,
      "20230621026": true,
      "20230621030": true,
      "20230515017": true,
      "20230515018": true,
      "20230719002": true,
      "20240513002": true,
      "20230719004": true,
      "20260320004": true,
      "20260320008": true,
      "20260320012": true,
      "20260320016": true,
      "20260320020": true
    };
    if (enabled("MineClean")) {
      removedAreas["20230621010"] = true;
      removedAreas["20230621014"] = true;
    }
    if (isRemainingPage) {
      removedAreas["20230515019"] = true;
      removedAreas["20230612004"] = true;
    }
    if (isBalancePage) removedAreas["20230719010"] = true;

    var before = body.areaList.length;
    body.areaList = body.areaList.filter(function (area) {
      return !removedAreas[String(area && area.areaId)];
    });
    var changed = body.areaList.length !== before;

    if (
      clearWaterfall &&
      body.waterfall !== null &&
      body.waterfall !== undefined
    ) {
      body.waterfall = null;
      changed = true;
    }

    body.areaList.forEach(function (area) {
      if (!Array.isArray(area && area.moduleList)) return;
      var areaId = String(area.areaId);

      if (isRemainingPage && areaId === "20230510013") {
        area.moduleList.forEach(function (module) {
          if (!Array.isArray(module && module.adverList)) return;
          var adCount = module.adverList.length;
          module.adverList = module.adverList.filter(function (adver) {
            var markId = String(adver && adver.markId);
            return markId !== "1392480007" && markId !== "1392480008" && markId !== "1065770457";
          });
          if (module.adverList.length !== adCount) changed = true;
        });
      }

      if (areaId === "20230515002") {
        area.moduleList.forEach(function (module) {
          if (!Array.isArray(module && module.adverList)) return;
          var adCount = module.adverList.length;
          module.adverList = module.adverList.filter(function (adver) {
            return (
              String(adver && adver.markId) !== "1066197397" &&
              String(adver && adver.vSubject2) !== "领取本月红包"
            );
          });
          if (module.adverList.length !== adCount) changed = true;
        });
      }

      if (areaId === "20230515008") {
        var moduleCount = area.moduleList.length;
        area.moduleList.forEach(function (module) {
          if (!Array.isArray(module && module.adverList)) return;
          var adCount = module.adverList.length;
          module.adverList = module.adverList.filter(function (adver) {
            return String(adver && adver.markId) !== "1535899052";
          });
          if (module.adverList.length !== adCount) changed = true;
        });
        area.moduleList = area.moduleList.filter(function (module) {
          return (
            String(module && module.moduleId) !== "market-banner-1-001" &&
            (!Array.isArray(module && module.adverList) || module.adverList.length > 0)
          );
        });
        if (area.moduleList.length !== moduleCount) changed = true;
      }
    });

    return changed;
  }

  function filterMessageRecommendations(payload) {
    var body = payload && payload.rspBody;
    if (!body || typeof body !== "object") return false;
    var changed = false;

    for (var category in body) {
      if (!Object.prototype.hasOwnProperty.call(body, category) || !Array.isArray(body[category])) continue;
      var before = body[category].length;
      body[category] = body[category].filter(function (message) {
        return String(message && message.messageId) !== "1541887004";
      });
      if (body[category].length !== before) changed = true;
    }

    return changed;
  }

  function filterCouponRecommendations(payload) {
    var body = payload && payload.rspBody;
    if (!body || !Array.isArray(body.adverList) || body.adverList.length === 0) return false;
    body.adverList = [];
    return true;
  }

  function filterRechargeCommonBoard(payload) {
    var body = payload && payload.rspBody;
    if (!body || !Array.isArray(body.commonBoardDbList)) return false;
    var before = body.commonBoardDbList.length;
    body.commonBoardDbList = body.commonBoardDbList.filter(function (item) {
      return String(item && item.advLocation) !== "1";
    });
    return body.commonBoardDbList.length !== before;
  }

  function filterRechargePage(url, payload) {
    if (/\/i\/v1\/cust\/aiMainQry\//.test(url)) {
      if (!payload || String(payload.showFlag) === "0") return false;
      payload.showFlag = "0";
      return true;
    }

    if (/\/i\/v1\/cust\/iopBatchQry\//.test(url)) {
      if (
        !payload ||
        !Array.isArray(payload.specialOfferZone) ||
        payload.specialOfferZone.length === 0
      ) return false;
      payload.specialOfferZone = [];
      return true;
    }

    return false;
  }

  function filterAggregationData(payload) {
    var body = payload && payload.rspBody;
    if (!body) return false;
    var changed = false;

    if (Object.prototype.hasOwnProperty.call(body, "topPullSecond")) {
      delete body.topPullSecond;
      changed = true;
    }

    if (Object.prototype.hasOwnProperty.call(body, "notSufficientFundsAdver")) {
      delete body.notSufficientFundsAdver;
      changed = true;
    }

    if (Array.isArray(body.popUpList)) {
      var popupCount = body.popUpList.length;
      body.popUpList = body.popUpList.filter(function (item) {
        return String(item && item.isAdvert) !== "1";
      });
      if (body.popUpList.length !== popupCount) changed = true;
    }

    if (Object.prototype.hasOwnProperty.call(body, "suspensionAdver")) {
      delete body.suspensionAdver;
      changed = true;
    }

    var provinceConfig = body.provinceCodeChanage;
    if (provinceConfig && Array.isArray(provinceConfig.areaList)) {
      provinceConfig.areaList.forEach(function (area) {
        if (!Array.isArray(area.moduleList)) return;
        area.moduleList.forEach(function (module) {
          if (!Array.isArray(module.adverList)) return;
          var before = module.adverList.length;
          module.adverList = module.adverList.filter(function (adver) {
            return JSON.stringify(adver).indexOf("签到") < 0;
          });
          if (module.adverList.length !== before) changed = true;
        });
      });
    }

    return changed;
  }

  try {
    if (isRechargeRequest) {
      var rechargeEnvelope = JSON.parse(responseBody);
      var rechargeOutParam =
        rechargeEnvelope &&
        rechargeEnvelope.data &&
        rechargeEnvelope.data.outParam;
      if (typeof rechargeOutParam !== "string" || rechargeOutParam === "") {
        $done({});
        return;
      }

      var rechargeCiphertext = utf8Decode(
        base64Decode(rechargeOutParam.replace(/\s/g, ""))
      ).replace(/\s/g, "");
      var rechargePayload = decryptJson(
        rechargeCiphertext,
        RECHARGE_AES_KEY,
        RECHARGE_AES_KEY
      );
      if (!filterRechargePage(url, rechargePayload)) {
        $done({});
        return;
      }

      rechargeEnvelope.data.outParam = base64Encode(
        utf8Encode(
          encryptJson(
            rechargePayload,
            RECHARGE_AES_KEY,
            RECHARGE_AES_KEY
          )
        )
      );
      $done({ body: JSON.stringify(rechargeEnvelope) });
      return;
    }

    if (isH5Request) {
      var messageEnvelope = JSON.parse(responseBody);
      if (!messageEnvelope || typeof messageEnvelope.body !== "string") {
        $done({});
        return;
      }

      var messagePayload = decryptJson(
        messageEnvelope.body,
        H5_AES_KEY,
        H5_AES_IV
      );
      var h5Changed = isH5ServicePageRequest
        ? filterServicePages(messagePayload)
        : /\/DH\/myCardVoucher\/getBannerList(?:\?|$)/.test(url)
          ? filterCouponRecommendations(messagePayload)
          : /\/DA\/commonBoard\/getCommonBoard(?:\?|$)/.test(url)
            ? filterRechargeCommonBoard(messagePayload)
            : filterMessageRecommendations(messagePayload);
      if (!h5Changed) {
        $done({});
        return;
      }

      messageEnvelope.body = encryptJson(
        messagePayload,
        H5_AES_KEY,
        H5_AES_IV
      );
      var messageBody = JSON.stringify(messageEnvelope);
      $done(signedResult(messageBody));
      return;
    }

    var declaredLength = parseInt(getHeader($response.headers, "content-length"), 10);
    if (declaredLength > 0 && declaredLength < responseBody.length) {
      responseBody = responseBody.slice(0, declaredLength);
    }

    var payload = decryptJson(responseBody, AES_KEY, AES_IV);
    var changed = false;

    if (/\/DN\/homePage\/getTopAreaList(?:\?|$)/.test(url)) {
      changed = filterHomePage(payload);
    } else if (/\/DN\/myPageNew\/getMyPageNew(?:\?|$)/.test(url)) {
      changed = filterMyPage(payload);
    } else if (/\/DN\/multipleInterfaces\/aggregationData(?:\?|$)/.test(url)) {
      changed = filterAggregationData(payload);
    } else if (isNavigationRequest || isBottomNavigationRequest) {
      changed = filterNavigation(payload);
    } else if (/\/DN\/searchWord\/getSearchWordInfo(?:\?|$)/.test(url)) {
      changed = filterSearchWords(payload);
    } else if (/\/DA\/baseServiceFunction\/getAdverList(?:\?|$)/.test(url)) {
      changed = filterServicePages(payload);
    }

    if (!changed) {
      $done({});
      return;
    }

    $done(signedResult(encryptJson(payload, AES_KEY, AES_IV)));
  } catch (error) {
    $done({});
  }
})();

}

// ---- Egern 原生入口 ----
// 只处理中国移动的 7 个响应接口（与模块的 7 条规则一致）+ AdInfoFilter。
// 不相关的响应直接放行，且不读正文，避免动到 body 流。
const CM_URL_PATTERNS = [
  /^https:\/\/client\.app\.coc\.10086\.cn\/biz-orange\/(?:DN\/(?:homePage\/getTopAreaList|multipleInterfaces\/aggregationData|searchWord\/getSearchWordInfo)|DA\/baseServiceFunction\/getAdverList)(?:\?.*)?$/,
  /^https:\/\/client\.app\.coc\.10086\.cn\/biz-orange\/DN\/init\/getNavigation(?:\?.*)?$/,
  /^https:\/\/client\.app\.coc\.10086\.cn\/biz-orange\/DN\/bottomNavigationService\/getNavigationInfo(?:\?.*)?$/,
  /^https:\/\/client\.app\.coc\.10086\.cn\/biz-orange\/DN\/myPageNew\/getMyPageNew(?:\?.*)?$/,
  /^https:\/\/(?:h\.app\.coc\.10086\.cn\/biz-orange\/(?:DH\/(?:message_query\/message\/query\/list|myCardVoucher\/getBannerList)|DA\/baseServiceFunction\/getAdverList)|app\.10086\.cn\/biz-orange\/DA\/commonBoard\/getCommonBoard)(?:\?.*)?$/,
  /^https:\/\/touch\.10086\.cn\/i\/v1\/cust\/(?:aiMainQry|iopBatchQry)\/[^?]+(?:\?.*)?$/,
  /^https:\/\/touch\.10086\.cn\/i\/v1\/pay\/popWindowQry\/[^?]+(?:\?.*)?$/,
  /AdInfoFilter\/getAdInfos(?:\?|$)/
];

function __cm_envBool(ctx, name, def) {
  var v = ctx && ctx.env ? ctx.env[name] : undefined;
  if (v === undefined || v === null || v === "") return def;
  return String(v).toLowerCase() === "true";
}

// 把 Egern 的 Headers 转成普通对象（供 Surge 逻辑的 for...in 复制用）。
// 依次尝试 forEach / entries / keys+get，兜底读已知头。
function __cm_headersToObject(headers) {
  var out = {};
  if (!headers) return out;
  var count = 0;
  var k;
  try {
    if (typeof headers.forEach === "function") {
      headers.forEach(function (value, name) { out[name] = value; });
      for (k in out) count++;
      if (count > 0) return out;
    }
  } catch (e) {}
  try {
    if (typeof headers.entries === "function") {
      var it = headers.entries();
      var step = it.next();
      while (!step.done) { out[step.value[0]] = step.value[1]; step = it.next(); }
      count = 0; for (k in out) count++;
      if (count > 0) return out;
    }
  } catch (e) {}
  try {
    if (typeof headers.keys === "function") {
      var kit = headers.keys();
      var kstep = kit.next();
      while (!kstep.done) { out[kstep.value] = headers.get(kstep.value); kstep = kit.next(); }
      count = 0; for (k in out) count++;
      if (count > 0) return out;
    }
  } catch (e) {}
  var known = ["content-type", "content-length", "x-pen", "r-token", "x-request-id",
    "date", "server", "connection", "access-control-allow-origin",
    "access-control-expose-headers", "access-control-max-age",
    "access-control-allow-headers", "dataencoding", "v6time",
    "x-frame-options", "x-content-type-options", "x-xss-protection",
    "x-dns-located", "x-nonce", "x-qen", "x-sign", "x-time", "x-token", "xs",
    "user-agent", "cookie", "accept", "accept-encoding", "accept-language", "priority"];
  for (var i = 0; i < known.length; i++) {
    try {
      var v = headers.get(known[i]);
      if (v !== null && v !== undefined) out[known[i]] = v;
    } catch (e) {}
  }
  return out;
}

export default async function (ctx) {
  if (!ctx || !ctx.request || !ctx.response) return;
  var url = String(ctx.request.url || "");
  var known = false;
  for (var i = 0; i < CM_URL_PATTERNS.length; i++) {
    if (CM_URL_PATTERNS[i].test(url)) { known = true; break; }
  }
  if (!known) return;
  if (Number(ctx.response.status) !== 200) return;

  var bodyText;
  try {
    bodyText = await ctx.response.text();
  } catch (e) {
    return;
  }
  if (!bodyText) return;

  // Surge 逻辑只读这三个头，直接用 .get() 拿，最稳。
  var xPen = null, contentLength = null, xNonce = null;
  try { xPen = ctx.response.headers.get("x-pen"); } catch (e) {}
  try { contentLength = ctx.response.headers.get("content-length"); } catch (e) {}
  try { xNonce = ctx.request.headers.get("x-nonce"); } catch (e) {}

  var $request = { url: url, method: ctx.request.method, headers: { "x-nonce": xNonce } };
  var $response = { status: ctx.response.status, headers: { "x-pen": xPen, "content-length": contentLength }, body: bodyText };
  var $argument =
    "HideTopFamily:" + __cm_envBool(ctx, "HideTopFamily", false) + ";" +
    "HideTopAge:" + __cm_envBool(ctx, "HideTopAge", false) + ";" +
    "HideTopPhone:" + __cm_envBool(ctx, "HideTopPhone", false) + ";" +
    "HideTopNearby:" + __cm_envBool(ctx, "HideTopNearby", false) + ";" +
    "HideTopAI:" + __cm_envBool(ctx, "HideTopAI", false) + ";" +
    "HideTopEnterprise:" + __cm_envBool(ctx, "HideTopEnterprise", false) + ";" +
    "BottomClean:" + __cm_envBool(ctx, "BottomClean", true) + ";" +
    "MineClean:" + __cm_envBool(ctx, "MineClean", true);

  var captured = null;
  try {
    runChinaMobile($request, $response, $argument, function (result) { captured = result; });
  } catch (e) {
    return;
  }

  if (captured && captured.body) {
    // 取出 Surge 逻辑算好的新 r-token。
    var newRToken = null;
    if (captured.headers && typeof captured.headers === "object") {
      for (var hk in captured.headers) {
        if (String(hk).toLowerCase() === "r-token") { newRToken = captured.headers[hk]; break; }
      }
    }
    var outHeaders = __cm_headersToObject(ctx.response.headers);
    var hc = 0; for (var ck in outHeaders) hc++;
    if (hc > 0) {
      if (newRToken !== null && newRToken !== undefined) outHeaders["r-token"] = newRToken;
      for (var dk in outHeaders) {
        if (String(dk).toLowerCase() === "content-length") delete outHeaders[dk];
      }
      return { body: captured.body, headers: outHeaders };
    }
    // 枚举不到响应头时，改就地改头、只返回正文。
    try { if (newRToken !== null && newRToken !== undefined) ctx.response.headers.set("r-token", newRToken); } catch (e) {}
    try { ctx.response.headers.delete("content-length"); } catch (e) {}
    return { body: captured.body };
  }
  return;
}
