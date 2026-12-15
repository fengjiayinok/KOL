/* 页面侧：自动抓取 + 点选抓取 */
(function () {
  // 扩展被重载/更新后，旧 content script 会变成"孤儿"（chrome.* 全部报错）。
  // 这时候 __cptvInjected 仍然还在，必须放行重新执行，否则悬浮球永远出不来。
  const ctxAlive = (function () {
    try { return !!(window.chrome && chrome.runtime && chrome.runtime.id); } catch (e) { return false; }
  })();
  if (window.__cptvInjected && ctxAlive) return;
  window.__cptvInjected = true;
  // 暴露给 executeScript 兜底调用（Alt+C / 面板按钮找回悬浮球）
  window.__cptvShowBubble = function () { try { mountBubble(true); } catch (e) {} };

  const PLATFORM_HINT = /(pgy\.|xiaohongshu|xhslink|star\.|douyin|toutiao|oceanengine|qianchuan|jinritemai)/i;

  function parseNum(text) {
    if (!text) return null;
    const t = String(text).trim().replace(/[,\s]/g, '');
    const m = t.match(/(\d+(?:\.\d+)?)(亿|万|w|W|千|k|K)?\+?/);
    if (!m) return null;
    let v = parseFloat(m[1]);
    const u = m[2];
    if (u === '亿') v *= 1e8;
    else if (u === '万' || u === 'w' || u === 'W') v *= 1e4;
    else if (u === '千' || u === 'k' || u === 'K') v *= 1e3;
    return Math.round(v);
  }

  function visible(el) {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  function contextOf(el) {
    let p = el;
    let ctx = '';
    for (let i = 0; i < 5 && p; i++) {
      ctx += ' ' + (p.className && typeof p.className === 'string' ? p.className : '') + ' ' + (p.id || '');
      p = p.parentElement;
    }
    const txt = el.parentElement ? (el.parentElement.textContent || '').slice(0, 60) : '';
    return (ctx + ' ' + txt).toLowerCase();
  }

  const KW = /播放|观看|曝光|阅读|浏览|展现|互动|vv|view|play|impression|read|曝光量/i;
  const FANS_KW = /粉丝|fans|follower/i;

  function collectCandidates() {
    const all = Array.from(document.body.querySelectorAll('*'));
    const leaves = all.filter(
      (el) => el.children.length === 0 && visible(el) && (el.textContent || '').trim().length > 0 && (el.textContent || '').trim().length < 40
    );
    const seen = new Set();
    const out = [];
    for (const el of leaves) {
      const t = (el.textContent || '').trim();
      const v = parseNum(t);
      if (!v || v < 10) continue;
      const ctx = contextOf(el);
      const key = v + '|' + t;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        v: v,
        label: t,
        play: KW.test(ctx) || KW.test(t),
        fans: FANS_KW.test(ctx)
      });
    }
    // 播放类优先，其次按数值降序
    out.sort((a, b) => (b.play - a.play) || (b.v - a.v));
    return out.slice(0, 80);
  }

  function guessName() {
    const sels = [
      '.blogger-name', '.author-name', '.nickname', '.user-name', '.name-text',
      '[class*="nickname"]', '[class*="Nickname"]', '[class*="bloggerName"]',
      '[class*="authorName"]', '[class*="user-name"]', 'h1', 'h2'
    ];
    for (const s of sels) {
      const el = document.querySelector(s);
      if (el) {
        const t = (el.textContent || '').trim();
        if (t && t.length >= 1 && t.length <= 24 && !/^\d+$/.test(t)) return t;
      }
    }
    let t = (document.title || '').trim();
    t = t.replace(/\s*[-–—|]\s*(蒲公英|小红书|巨量星图|星图|抖音|douyin|xiaohongshu).*$/i, '');
    t = t.replace(/\s*[-–—|]\s*$/, '').trim();
    return t.slice(0, 24);
  }

  // 在一段文本里，取“粉丝/fans”附近紧邻的数字
  function numNearKeyword(t, kwRe) {
    // 先去掉千分位逗号，否则 "1,234粉丝" 会被切成两段数字
    const raw = String(t || '').replace(/(\d),(\d)/g, '$1$2');
    const k = raw.match(kwRe);
    if (!k) return null;
    const re = /(\d+(?:\.\d+)?)\s*(亿|万|w|W|千|k|K)?\+?/g;
    const i = raw.toLowerCase().indexOf(k[0].toLowerCase());
    const after = raw.slice(i + k[0].length, i + k[0].length + 18);
    let m = after.match(re);
    if (m) return parseNum(m[0]);
    const before = raw.slice(Math.max(0, i - 18), i);
    m = before.match(re);
    if (m) return parseNum(m[m.length - 1]);
    return null;
  }

  function guessFans() {
    try {
      const kwRe = /粉丝|fans|follower/i;
      const els = Array.from(document.body.querySelectorAll('*')).filter(
        (el) => el.children.length === 0 && kwRe.test(el.textContent || '') && visible(el)
      );
      for (const el of els) {
        let p = el.parentElement;
        for (let i = 0; i < 3 && p; i++) {
          const v = numNearKeyword((p.textContent || '').trim(), kwRe);
          if (v && v >= 100) return v;
          p = p.parentElement;
        }
      }
      const c = collectCandidates().filter((x) => x.fans);
      if (c.length) return c.reduce((m, x) => (x.v > m ? x.v : m), 0) || null;
    } catch (err) {}
    return null;
  }

  function scrape() {
    return {
      type: 'SCRAPE_RESULT',
      payload: {
        url: location.href,
        title: document.title || '',
        name: guessName(),
        fans: guessFans(),
        candidates: collectCandidates(),
        platform: detectPlatform()
      }
    };
  }

  function detectPlatform() {
    const h = location.hostname + location.href;
    if (/pgy\.xiaohongshu|xiaohongshu/.test(h)) return '蒲公英';
    if (/star\.toutiao|star\.douyin|douyin|toutiao|oceanengine/.test(h)) return '星图';
    return '';
  }

  /* ---------- 点选模式 ---------- */
  let picking = false;
  let lastEl = null;
  let hoverStyle = null;

  function onOver(e) {
    if (!picking) return;
    if (lastEl && hoverStyle !== null) {
      lastEl.style.outline = hoverStyle;
    }
    lastEl = e.target;
    hoverStyle = lastEl.style.outline;
    lastEl.style.outline = '2px solid #FF2C55';
  }

  function onClick(e) {
    if (!picking) return;
    e.preventDefault();
    e.stopPropagation();
    const el = e.target;
    const text = (el.textContent || '').trim().slice(0, 200);
    const v = parseNum(text);
    const isFans = /粉丝|fans|follower/i.test(contextOf(el) + ' ' + text);
    disablePick();
    try {
      chrome.runtime.sendMessage({
        type: 'PICK_RESULT',
        payload: {
          text: text, value: v,
          fans: isFans ? v : null,
          name: v ? '' : text.slice(0, 30),
          url: location.href
        }
      });
    } catch (err) {}
  }

  function enablePick() {
    picking = true;
    document.addEventListener('mouseover', onOver, true);
    document.addEventListener('click', onClick, true);
    document.body.style.cursor = 'crosshair';
    const tip = document.createElement('div');
    tip.id = '__cptv_pick_tip';
    tip.textContent = '点选模式：点击页面上的播放量或昵称（Esc 取消）';
    tip.style.cssText =
      'position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:2147483647;' +
      'background:#FF2C55;color:#fff;padding:8px 14px;border-radius:8px;font:13px/1.4 system-ui;' +
      'box-shadow:0 4px 16px rgba(0,0,0,.2)';
    document.body.appendChild(tip);
  }

  function disablePick() {
    if (!picking) return;
    picking = false;
    document.removeEventListener('mouseover', onOver, true);
    document.removeEventListener('click', onClick, true);
    document.body.style.cursor = '';
    if (lastEl && hoverStyle !== null) lastEl.style.outline = hoverStyle;
    lastEl = null;
    const tip = document.getElementById('__cptv_pick_tip');
    if (tip) tip.remove();
  }

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') disablePick();
  });

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg) return;
    if (msg.type === 'SCRAPE') {
      sendResponse(scrape());
    } else if (msg.type === 'PICK_ON') {
      enablePick();
      sendResponse({ ok: true });
    } else if (msg.type === 'PICK_OFF') {
      disablePick();
      sendResponse({ ok: true });
    } else if (msg.type === 'SHOW_BUBBLE') {
      applyBubble(true);
      mountBubble(true);
      sendResponse({ ok: true });
    }
  });

  /* ---------- 悬浮球（点击展开 / 再点收起） ---------- */
  const BUBBLE_SIZE = 46;
  let bubbleHost = null, bubbleEl = null, panelEl = null, badgeEl = null, iframeEl = null, shadow = null;
  let expanded = false, drag = null, pos = { x: 0, y: 0 };
  let iframeSrc = '', iframeLoaded = false, wantBubble = false;

  function clamp(v, a, b) { return Math.max(a, Math.min(v, b)); }

  function setPos(x, y) {
    pos.x = clamp(x, 6, window.innerWidth - BUBBLE_SIZE - 6);
    pos.y = clamp(y, 6, window.innerHeight - BUBBLE_SIZE - 6);
    if (bubbleEl) {
      bubbleEl.style.left = pos.x + 'px';
      bubbleEl.style.top = pos.y + 'px';
    }
    layoutPanel();
  }

  function savePos() {
    try { chrome.storage.local.set({ cptv_bubble: { x: pos.x, y: pos.y } }); } catch (e) {}
  }

  function layoutPanel() {
    if (!panelEl) return;
    const vw = window.innerWidth, vh = window.innerHeight;
    const w = Math.min(360, vw - 20);
    const h = Math.min(640, vh - 24);
    panelEl.style.width = w + 'px';
    panelEl.style.height = h + 'px';
    const rightSide = pos.x + BUBBLE_SIZE / 2 > vw / 2;
    const left = rightSide ? pos.x + BUBBLE_SIZE - w : pos.x;
    // 垂直方向优先避开小球，让球始终露在外面（方便再点一次收起）
    const above = pos.y - 20;
    const below = vh - (pos.y + BUBBLE_SIZE) - 20;
    let top;
    if (above >= h) top = pos.y - h - 10;
    else if (below >= h) top = pos.y + BUBBLE_SIZE + 10;
    else top = pos.y + BUBBLE_SIZE / 2 - h / 2;
    panelEl.style.left = clamp(left, 10, Math.max(10, vw - w - 10)) + 'px';
    panelEl.style.top = clamp(top, 10, Math.max(10, vh - h - 10)) + 'px';
  }

  function togglePanel(force) {
    if (!panelEl) return;
    expanded = typeof force === 'boolean' ? force : !expanded;
    panelEl.hidden = !expanded;
    if (bubbleEl) bubbleEl.classList.toggle('open', expanded);
    // 首次展开才加载面板，避免每个页面都白跑一次
    if (expanded && !iframeLoaded && iframeEl && iframeSrc) {
      iframeEl.src = iframeSrc;
      iframeLoaded = true;
    }
  }

  function updateBadge() {
    if (!badgeEl) return;
    try {
      chrome.storage.local.get(['cptv_records'], (s) => {
        const n = (s && s.cptv_records && s.cptv_records.length) || 0;
        badgeEl.textContent = n > 99 ? '99+' : String(n);
        badgeEl.hidden = n === 0;
      });
    } catch (e) {}
  }

  function pageTip(text) {
    if (!panelEl) return;
    const old = shadow.querySelector('.tip');
    if (old) old.remove();
    const d = document.createElement('div');
    d.className = 'tip';
    d.textContent = text;
    shadow.appendChild(d);
    setTimeout(() => { if (d.parentNode) d.remove(); }, 3200);
  }

  function mountBubble(force) {
    if (bubbleHost) {
      // 网站可能重绘过，确保还挂在文档里
      if (bubbleHost.isConnected === false || !document.documentElement.contains(bubbleHost)) {
        document.documentElement.appendChild(bubbleHost);
      }
      if (force) togglePanel(true);
      return;
    }
    let url = '';
    try { url = chrome.runtime.getURL('sidepanel.html') + '?bubble=1'; } catch (e) { url = ''; }

    bubbleHost = document.createElement('div');
    bubbleHost.id = '__cptv_bubble_host';
    bubbleHost.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;z-index:2147483646;';
    const sh = bubbleHost.attachShadow({ mode: 'open' });
    shadow = sh;
    sh.innerHTML =
      '<style>' +
      '.bubble{position:fixed;z-index:2;width:' + BUBBLE_SIZE + 'px;height:' + BUBBLE_SIZE + 'px;border-radius:50%;border:0;' +
      'cursor:grab;background:linear-gradient(145deg,#ff6a86,#ff2c55);color:#fff;font:700 17px/1 -apple-system,system-ui;' +
      'box-shadow:0 6px 18px rgba(255,44,85,.4);display:grid;place-items:center;transition:transform .16s,box-shadow .16s;' +
      'user-select:none;-webkit-user-select:none;touch-action:none;}' +
      '.bubble:hover{transform:scale(1.07);}' +
      '.bubble.open{transform:scale(.94);box-shadow:0 3px 10px rgba(255,44,85,.35);}' +
      '.badge{position:absolute;top:-3px;right:-3px;min-width:17px;height:17px;padding:0 4px;border-radius:999px;' +
      'background:#1d1d1f;color:#fff;font:600 10px/17px -apple-system,system-ui;text-align:center;}' +
      '.panel[hidden]{display:none !important;}' +
      '.panel{position:fixed;z-index:1;display:flex;flex-direction:column;overflow:hidden;border-radius:18px;' +
      'background:rgba(255,255,255,.82);backdrop-filter:blur(22px) saturate(180%);-webkit-backdrop-filter:blur(22px) saturate(180%);' +
      'border:1px solid rgba(255,255,255,.75);box-shadow:0 18px 50px rgba(0,0,0,.24);}' +
      '.ph{flex:0 0 auto;display:flex;align-items:center;justify-content:space-between;padding:7px 8px 7px 13px;' +
      'font:600 12px/1 -apple-system,system-ui;color:#1d1d1f;background:rgba(255,255,255,.45);' +
      'border-bottom:1px solid rgba(0,0,0,.06);}' +
      '.x{border:0;background:rgba(0,0,0,.05);border-radius:8px;padding:4px 9px;cursor:pointer;font-size:11px;color:#555;}' +
      '.x:hover{background:rgba(0,0,0,.1);}' +
      'iframe{flex:1 1 auto;border:0;width:100%;height:100%;background:transparent;}' +
      '.tip{position:fixed;left:50%;bottom:' + (BUBBLE_SIZE + 22) + 'px;transform:translateX(-50%);' +
      'background:rgba(29,29,31,.94);color:#fff;font:500 12px/1.5 -apple-system,system-ui;' +
      'padding:7px 12px;border-radius:9px;white-space:nowrap;box-shadow:0 6px 18px rgba(0,0,0,.25);}' +
      '</style>' +
      '<button class="bubble" title="CPTV 助手（点击展开，可拖动）">C<span class="badge" hidden>0</span></button>' +
      '<div class="panel" hidden>' +
      '<div class="ph"><span>CPTV 比价助手</span><button class="x">收起</button></div>' +
      '<iframe allow="clipboard-write"></iframe>' +
      '</div>';

    document.documentElement.appendChild(bubbleHost);
    bubbleEl = sh.querySelector('.bubble');
    panelEl = sh.querySelector('.panel');
    badgeEl = sh.querySelector('.badge');
    iframeEl = sh.querySelector('iframe');
    iframeSrc = url;
    sh.querySelector('.x').onclick = () => togglePanel(false);

    try {
      chrome.storage.local.get(['cptv_bubble'], (s) => {
        const p = (s && s.cptv_bubble) || {};
        setPos(typeof p.x === 'number' ? p.x : window.innerWidth - BUBBLE_SIZE - 14,
               typeof p.y === 'number' ? p.y : window.innerHeight - BUBBLE_SIZE - 90);
      });
    } catch (e) {
      setPos(window.innerWidth - BUBBLE_SIZE - 14, window.innerHeight - BUBBLE_SIZE - 90);
    }
    updateBadge();

    bubbleEl.addEventListener('pointerdown', (e) => {
      drag = { sx: e.clientX, sy: e.clientY, ox: pos.x, oy: pos.y, moved: false };
      try { bubbleEl.setPointerCapture(e.pointerId); } catch (err) {}
    });
    bubbleEl.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const dx = e.clientX - drag.sx, dy = e.clientY - drag.sy;
      if (!drag.moved && (Math.abs(dx) > 4 || Math.abs(dy) > 4)) {
        drag.moved = true;
        togglePanel(false);
      }
      if (drag.moved) setPos(drag.ox + dx, drag.oy + dy);
    });
    bubbleEl.addEventListener('pointerup', () => {
      if (!drag) return;
      if (drag.moved) savePos();
      else if (!iframeSrc) pageTip('扩展刚更新过，刷新一下本页面即可显示面板');
      else togglePanel();
      drag = null;
    });
    window.addEventListener('resize', () => { setPos(pos.x, pos.y); });
  }

  function unmountBubble() {
    if (bubbleHost) bubbleHost.remove();
    bubbleHost = bubbleEl = panelEl = badgeEl = iframeEl = shadow = null;
    expanded = false;
  }

  function applyBubble(want) {
    wantBubble = want;
    if (want) mountBubble(); else unmountBubble();
  }

  function syncBubble() {
    try {
      chrome.storage.local.get(['cptv_settings'], (s) => {
        const st = (s && s.cptv_settings) || {};
        applyBubble(!!st.showBubbleAll || PLATFORM_HINT.test(location.hostname + location.href));
      });
    } catch (e) {
      applyBubble(true); // 读不到设置就先显示，不要静默消失
    }
  }

  // 防御：有些网站会重建 DOM 把悬浮球清掉，这里自动恢复
  setInterval(() => {
    if (!wantBubble) return;
    if (bubbleHost && document.documentElement.contains(bubbleHost)) return;
    unmountBubble();
    mountBubble();
  }, 2500);

  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;
      if (changes.cptv_settings) syncBubble();
      if (changes.cptv_records) updateBadge();
    });
  } catch (e) {}
  syncBubble();

  // 打开页面后自动抓取一次（由侧边栏决定是否使用）
  function tryAuto(delay) {
    setTimeout(() => {
      if (!PLATFORM_HINT.test(location.hostname + location.href)) return;
      try {
        chrome.runtime.sendMessage({ type: 'AUTO_SCRAPE', payload: scrape().payload });
      } catch (err) {}
    }, delay);
  }

  window.addEventListener('load', () => tryAuto(1800));

  // 星图/蒲公英是单页应用，换博主不会触发 load，这里监听地址变化
  let lastHref = location.href;
  setInterval(() => {
    if (location.href === lastHref) return;
    lastHref = location.href;
    tryAuto(2200);
  }, 1200);
})();
