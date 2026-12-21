// ==UserScript==
// @name         页译 · 原位翻译
// @namespace    https://ccxbhdzdwg.github.io/safari-translate/
// @version      1.2.3
// @description  页面悬浮按钮、底部翻译卡片、选中翻译、整页原位翻译。配合 Safari Userscripts 使用。
// @author       Jack工具
// @match        *://*/*
// @exclude      https://ccxbhdzdwg.github.io/safari-translate/*
// @grant        GM.xmlHttpRequest
// @grant        GM_xmlhttpRequest
// @connect      cn.bing.com
// @connect      api.deepseek.com
// @inject-into  content
// @run-at       document-idle
// @downloadURL  https://ccxbhdzdwg.github.io/safari-translate/page-inplace-translate.user.js
// @updateURL    https://ccxbhdzdwg.github.io/safari-translate/page-inplace-translate.user.js
// ==/UserScript==

(function () {
  "use strict";
  if (window.__YEYI_TRANSLATE__) return;
  window.__YEYI_TRANSLATE__ = true;

  var NS = "yeyi";
  var STORE = "yeyi-translate-settings-v3";
  var defaults = {
    targetLang: "zh-CN",
    showSelectionButton: true,
    autoSuggest: true,
    hideFabGlobal: false,
    hideFabHosts: {},
    engine: "auto",
    deepseekKey: "",
    deepseekBase: "https://api.deepseek.com"
  };

  function loadSettings() {
    try {
      return Object.assign({}, defaults, JSON.parse(localStorage.getItem(STORE) || "{}"));
    } catch (e) {
      return Object.assign({}, defaults);
    }
  }
  function saveSettings() {
    localStorage.setItem(STORE, JSON.stringify(settings));
  }
  var settings = loadSettings();

  function hostKey() {
    try { return location.hostname; } catch (e) { return ""; }
  }
  function fabHidden() {
    if (settings.hideFabGlobal) return true;
    var h = hostKey();
    return !!(settings.hideFabHosts && settings.hideFabHosts[h]);
  }

  function normalizeLang(code) {
    if (!code) return "";
    var c = String(code).replace("_", "-");
    var low = c.toLowerCase();
    if (low.indexOf("zh") === 0) {
      if (/tw|hk|hant/.test(low)) return "zh-TW";
      return "zh-CN";
    }
    return low.split("-")[0];
  }
  function langLabel(code) {
    var map = {
      "zh-CN": "中文（简体）",
      "zh-TW": "中文（繁体）",
      en: "英语",
      "en-US": "英语（美国）",
      ja: "日语",
      ko: "韩语",
      fr: "法语",
      de: "德语",
      es: "西班牙语",
      ru: "俄语"
    };
    return map[code] || map[normalizeLang(code)] || code || "未知";
  }
  function targetLabel() {
    return langLabel(settings.targetLang);
  }
  function bingTarget(lang) {
    if (lang === "zh-CN") return "zh-Hans";
    if (lang === "zh-TW") return "zh-Hant";
    return normalizeLang(lang) || "zh-Hans";
  }
  function googleTarget(lang) {
    if (lang === "zh-CN") return "zh-CN";
    if (lang === "zh-TW") return "zh-TW";
    return normalizeLang(lang) || "zh-CN";
  }

  // ---- HTTP: prefer userscript GM bridge (bypasses CORS), fall back to fetch ----
  function gmRequestFn() {
    try {
      if (typeof GM !== "undefined" && GM && typeof GM.xmlHttpRequest === "function") {
        return function (d) { return GM.xmlHttpRequest(d); };
      }
    } catch (e) {}
    try {
      if (typeof GM_xmlhttpRequest === "function") return GM_xmlhttpRequest;
    } catch (e) {}
    return null;
  }
  function hasGM() { return !!gmRequestFn(); }

  function httpRequest(opts) {
    var gm = gmRequestFn();
    if (gm) {
      return new Promise(function (resolve, reject) {
        try {
          gm({
            method: opts.method || "GET",
            url: opts.url,
            headers: opts.headers || {},
            data: opts.body,
            timeout: 25000,
            anonymous: true,
            onload: function (r) { resolve({ status: r.status, text: r.responseText || "" }); },
            onerror: function () { reject(new Error("网络请求失败")); },
            ontimeout: function () { reject(new Error("网络请求超时")); }
          });
        } catch (e) { reject(e); }
      });
    }
    return fetch(opts.url, {
      method: opts.method || "GET",
      headers: opts.headers || {},
      body: opts.body,
      credentials: "omit",
      cache: "no-store"
    }).then(function (res) {
      return res.text().then(function (txt) { return { status: res.status, text: txt }; });
    });
  }

  // ---- default engine: 必应中国翻译 (no key) ----
  var bingSession = null; // { ig, key, token, at }
  async function getBingSession(force) {
    if (!force && bingSession && Date.now() - bingSession.at < 25 * 60 * 1000) return bingSession;
    var res = await httpRequest({ method: "GET", url: "https://cn.bing.com/translator" });
    if (res.status !== 200) throw new Error("必应页面 HTTP " + res.status);
    var html = res.text;
    var igm = html.match(/IG:"([A-Z0-9]+)"/);
    var pm = html.match(/params_AbusePreventionHelper\s*=\s*\[(\d+),\s*"([^"]+)"/);
    if (!igm || !pm) throw new Error("必应页面参数解析失败");
    bingSession = { ig: igm[1], key: pm[1], token: pm[2], at: Date.now() };
    return bingSession;
  }

  async function bingPost(text, to) {
    var s = await getBingSession(false);
    var body = new URLSearchParams();
    body.set("fromLang", "auto-detect");
    body.set("to", bingTarget(to));
    body.set("text", text);
    body.set("token", s.token);
    body.set("key", s.key);
    var url = "https://cn.bing.com/ttranslatev3?isVertical=1&&IG=" + encodeURIComponent(s.ig) + "&IID=translator.5028";
    var res = await httpRequest({
      method: "POST",
      url: url,
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString()
    });
    var data = null;
    try { data = JSON.parse(res.text); } catch (e) {}
    if (res.status !== 200 || !data || data.ShowCaptcha || !Array.isArray(data) || !data[0] || !data[0].translations) {
      return null;
    }
    return (data[0].translations[0] && data[0].translations[0].text) || "";
  }

  var SEP = "\n";
  async function bingBatch(texts, to) {
    // join with newlines and split back; fall back to one-by-one if line count differs
    var safe = texts.every(function (t) { return t.indexOf("\n") < 0; });
    if (safe && texts.length > 1) {
      var joined = texts.join(SEP);
      var out = await bingPost(joined, to);
      if (out == null) { await getBingSession(true); out = await bingPost(joined, to); }
      if (out == null) throw new Error("必应翻译失败");
      var parts = out.split(/\n/).map(function (x) { return x.trim(); });
      if (parts.length === texts.length) return parts;
    }
    var res = [];
    for (var i = 0; i < texts.length; i++) {
      var one = await bingPost(texts[i].replace(/\s*\n\s*/g, " "), to);
      if (one == null) { await getBingSession(true); one = await bingPost(texts[i].replace(/\s*\n\s*/g, " "), to); }
      if (one == null) throw new Error("必应翻译失败");
      res.push(one.trim());
    }
    return res;
  }

  async function translateDeepseek(texts, to, from) {
    var key = (settings.deepseekKey || "").trim();
    if (!key) throw new Error("未填写 DeepSeek Key");
    var base = (settings.deepseekBase || "https://api.deepseek.com").replace(/\/$/, "");
    var joined = texts.map(function (t, i) { return "[" + (i + 1) + "] " + t; }).join("\n");
    var prompt = "将下列文本翻译成" + targetLabel() + "。只输出译文，保持相同的 [编号] 前缀，不要解释。\n" + joined;
    var res = await httpRequest({
      method: "POST",
      url: base + "/chat/completions",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + key },
      body: JSON.stringify({
        model: "deepseek-chat",
        temperature: 0.2,
        messages: [
          { role: "system", content: "你是翻译引擎，只输出译文。" },
          { role: "user", content: prompt }
        ]
      })
    });
    if (res.status !== 200) throw new Error("DeepSeek HTTP " + res.status);
    var data = JSON.parse(res.text);
    var content = (((data.choices || [])[0] || {}).message || {}).content || "";
    var map = {};
    content.split(/\n+/).forEach(function (line) {
      var m = line.match(/^\s*\[(\d+)\]\s*(.*)$/);
      if (m) map[Number(m[1])] = m[2];
    });
    return texts.map(function (t, i) { return map[i + 1] != null ? map[i + 1] : (i === 0 ? content.trim() : ""); });
  }

  async function translateBatch(texts, to, from) {
    var cleaned = texts.map(function (t) { return t == null ? "" : String(t); });
    if (settings.engine === "deepseek") return translateDeepseek(cleaned, to, from);
    try {
      return await bingBatch(cleaned, to);
    } catch (e) {
      if ((settings.deepseekKey || "").trim()) return translateDeepseek(cleaned, to, from);
      throw e;
    }
  }

  async function translateText(text, to, from) {
    var out = await translateBatch([text], to, from);
    return out[0];
  }

  // ---- page walk ----
  var BLOCK_SEL = "p, h1, h2, h3, h4, h5, h6, li, dd, dt, blockquote, figcaption, td, th, summary, legend, a, span, div";
  var pageState = "original";
  var originalMap = new WeakMap();
  var abortFlag = false;
  var pageLang = "";

  function visible(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.closest("script,style,noscript,svg,code,textarea,input,select,button,[" + NS + "-root],." + NS + "-ui")) return false;
    if (el.closest("[" + NS + "-skip]")) return false;
    var st = getComputedStyle(el);
    if (st.display === "none" || st.visibility === "hidden" || Number(st.opacity) === 0) return false;
    return true;
  }

  function collectBlocks(root) {
    var nodes = [];
    var seen = [];
    function hiddenByStyle(el) {
      if (!el || el.nodeType !== 1) return false;
      var st = getComputedStyle(el);
      return st.display === "none" || st.visibility === "hidden" || Number(st.opacity) === 0;
    }
    function skipElement(el) {
      if (!el || el.nodeType !== 1) return true;
      if (el.closest("script,style,noscript,svg,code,textarea,[" + NS + "-root],." + NS + "-ui")) return true;
      if (el.closest("[" + NS + "-skip]")) return true;
      var cur = el;
      while (cur && cur.nodeType === 1) {
        if (hiddenByStyle(cur)) return true;
        cur = cur.parentElement || (cur.parentNode && cur.parentNode.host) || null;
      }
      return false;
    }
    function considerText(node) {
      var text = (node.nodeValue || "").replace(/\s+/g, " ").trim();
      if (text.length < 2) return;
      if (!/[A-Za-z\u00C0-\u024F]/.test(text)) return;
      var el = node.parentElement;
      if (skipElement(el)) return;
      if (seen.indexOf(node) >= 0) return;
      seen.push(node);
      nodes.push(node);
    }
    function walk(node) {
      if (!node) return;
      if (node.nodeType === 3) {
        considerText(node);
        return;
      }
      if (node.nodeType !== 1 && node.nodeType !== 9 && node.nodeType !== 11) return;
      if (node.nodeType === 1) {
        var tag = node.tagName;
        if (tag === "SCRIPT" || tag === "STYLE" || tag === "NOSCRIPT" || tag === "SVG" || tag === "TEXTAREA" || tag === "CODE") return;
        if (node.id === NS + "-root" || (node.getAttribute && node.getAttribute(NS + "-skip") === "1")) return;
        if (node.shadowRoot) walk(node.shadowRoot);
        if (tag === "IFRAME") {
          try {
            var doc = node.contentDocument;
            if (doc && doc.body) walk(doc.body);
          } catch (e) {}
        }
        if ((tag === "INPUT" || tag === "TEXTAREA") && node.placeholder && /[A-Za-z]/.test(node.placeholder)) {
          nodes.push({ placeholderEl: node });
        }
      }
      var kids = node.childNodes;
      for (var i = 0; i < kids.length; i++) walk(kids[i]);
    }
    walk(root);
    return nodes;
  }

  function detectPageLanguage() {
    var htmlLang = normalizeLang(document.documentElement.lang || document.documentElement.getAttribute("xml:lang") || "");
    var sample = (document.body && document.body.innerText ? document.body.innerText : "").slice(0, 1200);
    var cjk = (sample.match(/[\u4e00-\u9fff]/g) || []).length;
    var latin = (sample.match(/[A-Za-z]/g) || []).length;
    if (htmlLang) {
      pageLang = htmlLang === "en" ? "en-US" : htmlLang;
      return pageLang;
    }
    if (cjk > 30 && cjk > latin * 0.4) { pageLang = "zh-CN"; return pageLang; }
    if (latin > 40) { pageLang = "en-US"; return pageLang; }
    pageLang = htmlLang || "en-US";
    return pageLang;
  }

  function needsSuggest() {
    if (!settings.autoSuggest) return false;
    var pl = normalizeLang(detectPageLanguage());
    var tl = normalizeLang(settings.targetLang);
    if (!pl) return true;
    if (pl === tl) return false;
    if (pl.indexOf("zh") === 0 && tl.indexOf("zh") === 0) return false;
    return true;
  }

  async function translatePage() {
    abortFlag = false;
    var blocks = collectBlocks(document.body);
    if (!blocks.length) {
      setCardState("idle", "没有找到可翻译的段落");
      return;
    }
    setCardState("progress", "正在翻译为" + targetLabel() + "…");
    showCard(true);
    try {
      var chunkSize = 12;
      for (var i = 0; i < blocks.length; i += chunkSize) {
        if (abortFlag) {
          setCardState("idle", "已停止");
          return;
        }
        var slice = blocks.slice(i, i + chunkSize);
        var texts = slice.map(function (el) {
          if (el && el.placeholderEl) {
            if (!originalMap.has(el.placeholderEl)) originalMap.set(el.placeholderEl, el.placeholderEl.placeholder);
            return (el.placeholderEl.placeholder || "").trim();
          }
          if (!originalMap.has(el)) originalMap.set(el, el.nodeValue);
          return (el.nodeValue || "").replace(/\s+/g, " ").trim();
        });
        var translated = await translateBatch(texts, settings.targetLang, "auto");
        if (abortFlag) {
          setCardState("idle", "已停止");
          return;
        }
        slice.forEach(function (el, idx) {
          var t = translated[idx];
          if (!t) return;
          if (el && el.placeholderEl) {
            el.placeholderEl.placeholder = t;
            el.placeholderEl.setAttribute(NS + "-done", "1");
            translatedNodes.push(el.placeholderEl);
            return;
          }
          var raw = el.nodeValue || "";
          var lead = (raw.match(/^\s*/) || [""])[0];
          var tail = (raw.match(/\s*$/) || [""])[0];
          el.nodeValue = lead + t + tail;
          if (el.parentElement) el.parentElement.setAttribute(NS + "-done", "1");
          translatedNodes.push(el);
        });
        var pct = Math.min(99, Math.round(((i + slice.length) / blocks.length) * 100));
        setProgress(pct);
      }
      pageState = "translated";
      setProgress(100);
      setCardState("done", "已翻译为" + targetLabel());
      updateFab();
    } catch (e) {
      var msg = (e && e.message) ? e.message : String(e);
      if (!hasGM() && /Failed to fetch|NetworkError|Load failed|access control|not allowed/i.test(msg)) {
        setCardState("offline", "请通过 Userscripts 扩展使用（书签方式无法跨域请求）");
      } else if (/Failed to fetch|NetworkError|Load failed|网络|超时/i.test(msg)) {
        setCardState("offline", "无网络连接");
      } else {
        setCardState("offline", "翻译失败：" + msg);
      }
    }
  }

  var translatedNodes = [];

  function showOriginal() {
    translatedNodes.forEach(function (node) {
      var prev = originalMap.get(node);
      if (prev == null) return;
      if (node.nodeType === 3) node.nodeValue = prev;
      else if (node.placeholder != null) node.placeholder = prev;
    });
    translatedNodes = [];
    document.querySelectorAll("[" + NS + "-done]").forEach(function (el) {
      el.removeAttribute(NS + "-done");
    });
    pageState = "original";
    setCardState("idle", "");
    showCard(false);
    updateFab();
  }


  function popoverOpen(root) {
    try { return root.matches(":popover-open"); } catch (e) { return false; }
  }

  function dropPopover(root) {
    if (!root || !root.hasAttribute("popover")) return;
    try { if (popoverOpen(root) && root.hidePopover) root.hidePopover(); } catch (e) {}
    root.removeAttribute("popover");
  }

  function raiseRoot(root) {
    if (!root) return;
    try {
      if (typeof root.showPopover !== "function") {
        dropPopover(root);
        return;
      }
      if (!root.hasAttribute("popover")) root.setAttribute("popover", "manual");
      root.style.margin = "0";
      root.style.border = "0";
      root.style.padding = "0";
      root.style.background = "transparent";
      root.style.inset = "auto";
      root.style.left = "0";
      root.style.top = "0";
      root.style.overflow = "visible";
      if (!popoverOpen(root)) root.showPopover();
      // A closed popover is display:none, which hides the button completely.
      if (!popoverOpen(root)) dropPopover(root);
    } catch (e) {
      dropPopover(root);
    }
  }

  function keepUiAlive() {
    var root = document.getElementById(NS + "-root");
    if (!root || !root.isConnected) {
      if (root && root.parentNode) root.parentNode.removeChild(root);
      // force rebuild if the page replaced the document contents
      var stale = document.getElementById(NS + "-root");
      if (stale && !stale.isConnected) stale.remove();
      ensureRoot();
      updateFab();
      return;
    }
    if (root.parentNode !== document.documentElement) {
      document.documentElement.appendChild(root);
    }
    raiseRoot(root);
  }

  // ---- UI ----
  function ensureRoot() {
    var root = document.getElementById(NS + "-root");
    if (root) return root;
    root = document.createElement("div");
    root.id = NS + "-root";
    root.className = NS + "-ui";
    root.setAttribute(NS + "-skip", "1");
    root.setAttribute(NS + "-root", "1");
    Object.assign(root.style, {
      all: "initial",
      position: "fixed",
      zIndex: "2147483646",
      left: "0",
      top: "0",
      width: "0",
      height: "0",
      fontFamily: "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'PingFang SC','Hiragino Sans GB','Microsoft YaHei',sans-serif"
    });
    document.documentElement.appendChild(root);
    raiseRoot(root);
    var style = document.createElement("style");
    style.textContent = [
      "." + NS + "-ui,." + NS + "-ui *{box-sizing:border-box;-webkit-tap-highlight-color:transparent}",
      "#" + NS + "-fab{position:fixed;right:10px;top:42%;z-index:2147483647;width:52px;height:52px;border-radius:26px;border:0;",
      "background:linear-gradient(145deg,#16c47a,#0aa86a);color:#fff;font-size:18px;font-weight:800;",
      "box-shadow:0 8px 22px rgba(0,0,0,.28);display:flex;align-items:center;justify-content:center}",
      "#" + NS + "-fab .mark{width:28px;height:28px;border-radius:8px;background:rgba(255,255,255,.2);display:flex;align-items:center;justify-content:center;font-size:14px}",
      "#" + NS + "-card{position:fixed;left:12px;right:12px;bottom:18px;z-index:2147483647;display:none;",
      "padding:12px;border-radius:16px;background:rgba(255,255,255,.98);color:#111;box-shadow:0 12px 36px rgba(0,0,0,.28)}",
      "#" + NS + "-card .row{display:flex;align-items:center;gap:10px}",
      "#" + NS + "-card .logo{width:28px;height:28px;border-radius:8px;background:linear-gradient(145deg,#16c47a,#0aa86a);color:#fff;",
      "display:flex;align-items:center;justify-content:center;font-size:13px;font-weight:800;flex:0 0 auto}",
      "#" + NS + "-card .title{flex:1;min-width:0;font-size:15px;font-weight:600}",
      "#" + NS + "-card .iconbtn{border:0;background:transparent;font-size:18px;line-height:1;padding:4px 6px;color:#666}",
      "#" + NS + "-card .progwrap{display:none;align-items:center;gap:8px;margin-top:10px}",
      "#" + NS + "-card .bar{flex:1;height:8px;border-radius:999px;background:#e8e8ed;overflow:hidden}",
      "#" + NS + "-card .bar > i{display:block;height:100%;width:0%;background:linear-gradient(90deg,#16c47a,#3ec6ff);border-radius:999px}",
      "#" + NS + "-card .stop{border:0;border-radius:999px;padding:6px 12px;background:#ececf0;font-size:13px;font-weight:600}",
      "#" + NS + "-card .actions{display:none;margin-top:10px;gap:8px;align-items:center}",
      "#" + NS + "-card .go{flex:1 1 auto;min-width:0;white-space:nowrap;border:0;border-radius:999px;padding:12px 14px;font-size:15px;font-weight:700;color:#fff;",
      "background:linear-gradient(90deg,#16c47a,#2ec4ff)}",
      "#" + NS + "-card .lang{border:1px solid #e5e5ea;border-radius:12px;padding:8px 10px;background:#fff;font-size:14px;flex:0 0 118px;max-width:42%}",
      "#" + NS + "-selbtn{position:fixed;z-index:2147483647;display:none;width:36px;height:36px;border-radius:18px;border:0;",
      "background:linear-gradient(145deg,#16c47a,#0aa86a);color:#fff;font-size:14px;font-weight:800;box-shadow:0 6px 18px rgba(0,0,0,.25)}",
      "#" + NS + "-panel{position:fixed;left:12px;right:12px;bottom:18px;z-index:2147483647;display:none;padding:14px;",
      "border-radius:16px;background:rgba(255,255,255,.98);color:#111;box-shadow:0 12px 36px rgba(0,0,0,.28);max-height:42vh;overflow:auto}",
      "#" + NS + "-panel .src{font-size:12px;color:#666;margin-bottom:6px;white-space:pre-wrap}",
      "#" + NS + "-panel .dst{font-size:16px;font-weight:600;white-space:pre-wrap}",
      "#" + NS + "-panel .hint{margin-top:8px;font-size:11px;color:#888}",
      "#" + NS + "-sheet{position:fixed;left:10px;right:10px;top:12vh;bottom:12px;z-index:2147483647;display:none;",
      "padding:14px 14px 18px;border-radius:18px;background:#fff;color:#111;box-shadow:0 18px 48px rgba(0,0,0,.35);overflow:auto}",
      "#" + NS + "-sheet h3{margin:0;text-align:center;font-size:17px}",
      "#" + NS + "-sheet .done{position:absolute;right:12px;top:12px;width:28px;height:28px;border-radius:14px;border:0;background:#0a84ff;color:#fff}",
      "#" + NS + "-sheet .meta{display:flex;gap:10px;align-items:flex-start;margin:16px 0 12px}",
      "#" + NS + "-sheet .meta .logo{width:34px;height:34px;border-radius:10px;background:linear-gradient(145deg,#16c47a,#0aa86a);color:#fff;",
      "display:flex;align-items:center;justify-content:center;font-weight:800}",
      "#" + NS + "-sheet .meta .pl{font-weight:700;font-size:15px}",
      "#" + NS + "-sheet .meta .url{font-size:12px;color:#888;word-break:break-all}",
      "#" + NS + "-sheet .primary{display:flex;gap:8px;align-items:center;margin-bottom:14px;width:100%}",
      "#" + NS + "-sheet .primary .go{flex:1 1 auto;min-width:0;white-space:nowrap;border:0;border-radius:999px;padding:12px 14px;font-size:15px;font-weight:700;color:#fff;",
      "background:linear-gradient(90deg,#16c47a,#2ec4ff)}",
      "#" + NS + "-sheet .sec{font-size:13px;color:#666;margin:10px 0 6px}",
      "#" + NS + "-sheet .seg{display:flex;background:#f2f2f7;border-radius:10px;padding:3px;gap:2px}",
      "#" + NS + "-sheet .seg span{flex:1;text-align:center;padding:8px 4px;border-radius:8px;font-size:13px;color:#888}",
      "#" + NS + "-sheet .seg span.on{background:#fff;color:#111;font-weight:700;box-shadow:0 1px 3px rgba(0,0,0,.08)}",
      "#" + NS + "-sheet label.row{display:flex;justify-content:space-between;align-items:center;gap:10px;padding:12px 0;border-bottom:1px solid #eee;font-size:14px}",
      "#" + NS + "-sheet input[type=password],#" + NS + "-sheet input[type=text]{width:100%;padding:8px 10px;border-radius:10px;border:1px solid #ddd;margin:4px 0 8px}",
      "#" + NS + "-sheet select[data-k=\"engine\"]{width:100%;padding:8px 10px;border-radius:10px;border:1px solid #ddd;margin:4px 0 8px}",
      "#" + NS + "-sheet .primary select{flex:0 0 118px;max-width:42%;width:auto;margin:0;padding:10px 8px;border-radius:12px;border:1px solid #e5e5ea;background:#fff}",
      "#" + NS + "-toast{position:fixed;left:50%;top:16%;transform:translateX(-50%);z-index:2147483647;display:none;max-width:80vw;",
      "padding:8px 12px;border-radius:10px;background:rgba(0,0,0,.82);color:#fff;font-size:13px}"
    ].join("");
    root.appendChild(style);

    var fab = document.createElement("button");
    fab.id = NS + "-fab";
    fab.type = "button";
    fab.innerHTML = '<span class="mark">译</span>';
    root.appendChild(fab);

    var card = document.createElement("div");
    card.id = NS + "-card";
    card.innerHTML = ""
      + '<div class="row">'
      + '<div class="logo">译</div>'
      + '<div class="title" id="' + NS + '-card-title">翻译为' + targetLabel() + '</div>'
      + '<button type="button" class="iconbtn" data-act="gear" title="设置">⚙</button>'
      + '<button type="button" class="iconbtn" data-act="close" title="关闭">×</button>'
      + "</div>"
      + '<div class="progwrap" id="' + NS + '-progwrap"><div class="bar"><i id="' + NS + '-bar"></i></div>'
      + '<button type="button" class="stop" data-act="stop">停止</button></div>'
      + '<div class="actions" id="' + NS + '-actions"><button type="button" class="go" data-act="translate">翻译为' + targetLabel() + '</button>'
      + '<select class="lang" data-k="targetLang" id="' + NS + '-card-lang">'
      + '<option value="zh-CN">中文（简体）</option><option value="zh-TW">中文（繁体）</option><option value="en">英语</option>'
      + '<option value="ja">日语</option><option value="ko">韩语</option></select></div>';
    root.appendChild(card);

    var selBtn = document.createElement("button");
    selBtn.id = NS + "-selbtn";
    selBtn.type = "button";
    selBtn.textContent = "译";
    root.appendChild(selBtn);

    var panel = document.createElement("div");
    panel.id = NS + "-panel";
    panel.innerHTML = '<div class="src"></div><div class="dst"></div><div class="hint">点面板外关闭</div>';
    root.appendChild(panel);

    var sheet = document.createElement("div");
    sheet.id = NS + "-sheet";
    sheet.innerHTML = ""
      + '<button type="button" class="done" data-act="close-sheet">✓</button>'
      + "<h3>页译</h3>"
      + '<div class="meta"><div class="logo">译</div><div><div class="pl" id="' + NS + '-pl"></div>'
      + '<div class="url" id="' + NS + '-url"></div></div></div>'
      + '<div class="primary"><button type="button" class="go" data-act="translate">翻译为' + targetLabel() + '</button>'
      + '<select class="lang" data-k="targetLang">'
      + '<option value="zh-CN">中文（简体）</option><option value="zh-TW">中文（繁体）</option><option value="en">英语</option>'
      + '<option value="ja">日语</option><option value="ko">韩语</option></select></div>'
      + '<div class="sec">翻译</div><div class="seg"><span class="on">基础</span><span>高级 🔒</span><span>AI 🔒</span></div>'
      + '<div class="sec">页面翻译选项</div>'
      + '<label class="row">随时将此页语言译为目标语言 <input type="checkbox" data-k="autoSuggest"></label>'
      + '<label class="row">选中文本上的按钮 <input type="checkbox" data-k="showSelectionButton"></label>'
      + '<div class="sec">整页翻译按钮</div>'
      + '<label class="row" id="' + NS + '-hide-host-label">在此网站上隐藏 <input type="checkbox" data-k="hideFabHost"></label>'
      + '<label class="row">在所有网站上隐藏 <input type="checkbox" data-k="hideFabGlobal"></label>'
      + '<div class="sec">引擎（默认必应中国，免 Key、国内可直连）</div>'
      + '<select data-k="engine"><option value="auto">必应中国（默认，免 Key）</option>'
      + '<option value="deepseek">DeepSeek（可选，需自备 Key）</option></select>'
      + '<div class="sec">DeepSeek API Key（只存在本机，不会上传到我们的页面）</div>'
      + '<input type="password" data-k="deepseekKey" placeholder="sk-..." autocomplete="off">'
      + '<button type="button" class="go" data-act="orig" style="width:100%;margin-top:10px;background:#444">显示原文</button>';
    root.appendChild(sheet);

    var toast = document.createElement("div");
    toast.id = NS + "-toast";
    root.appendChild(toast);
    return root;
  }

  function $(id) { return document.getElementById(id); }

  function toast(msg) {
    ensureRoot();
    var el = $(NS + "-toast");
    el.textContent = msg;
    el.style.display = "block";
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { el.style.display = "none"; }, 2200);
  }

  function showCard(on) {
    ensureRoot();
    $(NS + "-card").style.display = on ? "block" : "none";
  }
  function setProgress(pct) {
    var bar = $(NS + "-bar");
    if (bar) bar.style.width = pct + "%";
  }
  function setCardState(state, title) {
    ensureRoot();
    var t = $(NS + "-card-title");
    var prog = $(NS + "-progwrap");
    var actions = $(NS + "-actions");
    if (title) t.textContent = title;
    if (state === "progress") {
      prog.style.display = "flex";
      actions.style.display = "none";
      showCard(true);
    } else if (state === "offline" || state === "idle") {
      prog.style.display = "none";
      actions.style.display = "flex";
      if (state === "offline" && !title) t.textContent = "无网络连接";
      if (state === "idle" && !title) t.textContent = "翻译为" + targetLabel();
      var go = actions.querySelector(".go");
      if (go) go.textContent = pageState === "translated" ? "显示原文" : ("翻译为" + targetLabel());
      showCard(true);
    } else if (state === "done") {
      prog.style.display = "none";
      actions.style.display = "flex";
      var go2 = actions.querySelector(".go");
      if (go2) go2.textContent = "显示原文";
      showCard(true);
    }
  }

  function updateFab() {
    ensureRoot();
    $(NS + "-fab").style.display = fabHidden() ? "none" : "flex";
  }

  function syncSheet() {
    ensureRoot();
    detectPageLanguage();
    $(NS + "-pl").textContent = "此页面的语言为" + langLabel(pageLang);
    $(NS + "-url").textContent = location.hostname;
    var hideLabel = $(NS + "-hide-host-label");
    if (hideLabel) hideLabel.firstChild.textContent = "在 " + location.hostname + " 上隐藏 ";
    $(NS + "-sheet").querySelectorAll("[data-k]").forEach(function (el) {
      var k = el.getAttribute("data-k");
      if (k === "hideFabHost") {
        el.checked = !!(settings.hideFabHosts && settings.hideFabHosts[hostKey()]);
        return;
      }
      if (el.type === "checkbox") el.checked = !!settings[k];
      else if (k === "deepseekKey") el.value = settings.deepseekKey || "";
      else el.value = settings[k];
    });
    $(NS + "-sheet").querySelectorAll(".primary .go, #" + NS + "-card .go").forEach(function (b) {
      if (b && b.getAttribute("data-act") === "translate") b.textContent = "翻译为" + targetLabel();
    });
  }

  function openSheet(on) {
    ensureRoot();
    if (on) syncSheet();
    $(NS + "-sheet").style.display = on ? "block" : "none";
  }

  function hideSelectionUi() {
    var btn = $(NS + "-selbtn");
    var panel = $(NS + "-panel");
    if (btn) btn.style.display = "none";
    if (panel) panel.style.display = "none";
  }

  async function showSelectionPanel(text) {
    ensureRoot();
    var panel = $(NS + "-panel");
    panel.style.display = "block";
    panel.querySelector(".src").textContent = text;
    panel.querySelector(".dst").textContent = "翻译中…";
    $(NS + "-selbtn").style.display = "none";
    try {
      panel.querySelector(".dst").textContent = await translateText(text, settings.targetLang, "auto");
    } catch (e) {
      panel.querySelector(".dst").textContent = "失败：" + ((e && e.message) || e);
    }
  }

  function placeSelectionButton() {
    if (!settings.showSelectionButton) { hideSelectionUi(); return; }
    var sel = window.getSelection && window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) { $(NS + "-selbtn").style.display = "none"; return; }
    var text = String(sel).trim();
    if (!text || text.length > 2000) { $(NS + "-selbtn").style.display = "none"; return; }
    var anchor = sel.anchorNode && sel.anchorNode.parentElement;
    if (anchor && anchor.closest("#" + NS + "-root")) return;
    window.__YEYI_LAST_SELECTION = text;
    var rect = sel.getRangeAt(0).getBoundingClientRect();
    if (!rect || (rect.width === 0 && rect.height === 0)) return;
    ensureRoot();
    var btn = $(NS + "-selbtn");
    btn.style.display = "block";
    btn.style.top = Math.max(8, Math.min(window.innerHeight - 48, rect.top - 44)) + "px";
    btn.style.left = Math.max(8, Math.min(window.innerWidth - 48, rect.left + rect.width / 2 - 18)) + "px";
  }

  function bindUi() {
    ensureRoot();
    $(NS + "-fab").addEventListener("click", function () {
      if (pageState === "translated") {
        setCardState("done", "已翻译为" + targetLabel());
      } else if (needsSuggest()) {
        setCardState("idle", "翻译为" + targetLabel());
      } else {
        openSheet(true);
        return;
      }
      showCard(true);
      // also allow opening sheet via long-press alternative: second tap gear
    });

    $(NS + "-card").addEventListener("click", async function (e) {
      var btn = e.target.closest("button");
      if (!btn) return;
      var act = btn.getAttribute("data-act");
      if (act === "close") { showCard(false); return; }
      if (act === "gear") { openSheet(true); return; }
      if (act === "stop") { abortFlag = true; setCardState("idle", "已停止"); return; }
      if (act === "translate") {
        if (pageState === "translated") showOriginal();
        else await translatePage();
      }
    });
    $(NS + "-card").addEventListener("change", function (e) {
      var el = e.target;
      if (el && el.getAttribute("data-k") === "targetLang") {
        settings.targetLang = el.value;
        saveSettings();
        setCardState("idle", "翻译为" + targetLabel());
      }
    });

    $(NS + "-sheet").addEventListener("click", async function (e) {
      var btn = e.target.closest("button");
      if (!btn) return;
      var act = btn.getAttribute("data-act");
      if (act === "close-sheet") { openSheet(false); return; }
      if (act === "translate") { openSheet(false); await translatePage(); return; }
      if (act === "orig") { openSheet(false); showOriginal(); return; }
    });
    $(NS + "-sheet").addEventListener("change", function (e) {
      var el = e.target;
      var k = el.getAttribute("data-k");
      if (!k) return;
      if (k === "hideFabHost") {
        settings.hideFabHosts = settings.hideFabHosts || {};
        if (el.checked) settings.hideFabHosts[hostKey()] = true;
        else delete settings.hideFabHosts[hostKey()];
        saveSettings();
        updateFab();
        return;
      }
      if (el.type === "checkbox") settings[k] = el.checked;
      else settings[k] = el.value;
      saveSettings();
      updateFab();
    });

    $(NS + "-selbtn").addEventListener("click", async function () {
      var text = window.__YEYI_LAST_SELECTION || "";
      if (!text.trim()) return;
      await showSelectionPanel(text);
    });

    document.addEventListener("pointerdown", function (e) {
      var t = e.target;
      if (!(t instanceof Element)) return;
      if (t.closest("#" + NS + "-panel, #" + NS + "-selbtn, #" + NS + "-sheet, #" + NS + "-fab, #" + NS + "-card")) return;
      hideSelectionUi();
      // do not auto-close sheet/card on outside for iOS accidental taps near chrome; sheet has check button
    }, true);

    var selTimer;
    function onSel() {
      clearTimeout(selTimer);
      selTimer = setTimeout(placeSelectionButton, 120);
    }
    document.addEventListener("selectionchange", onSel);
    document.addEventListener("mouseup", onSel);
    document.addEventListener("touchend", onSel, { passive: true });
  }

  function boot() {
    if (!document.body) return;
    ensureRoot();
    bindUi();
    detectPageLanguage();
    updateFab();
    if (needsSuggest() && !fabHidden()) {
      setCardState("idle", "翻译为" + targetLabel());
      showCard(true);
    }
  }

  // expose for bookmarklet / tests
  window.YeyiTranslate = {
    translatePage: translatePage,
    showOriginal: showOriginal,
    openSheet: openSheet,
    settings: function () { return settings; }
  };

  function startKeepAlive() {
    try {
      var obs = new MutationObserver(function () { keepUiAlive(); });
      obs.observe(document.documentElement, { childList: true, subtree: true });
    } catch (e) {}
    setInterval(keepUiAlive, 800);
    window.addEventListener("load", keepUiAlive);
    window.addEventListener("pageshow", keepUiAlive);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", function () { boot(); startKeepAlive(); });
  else { boot(); startKeepAlive(); }
})();
