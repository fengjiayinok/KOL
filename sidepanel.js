/* CPTV 比价助手 - 侧边栏逻辑 */
(function () {
  const HAS_EXT = typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id;

  /* ---- 存储层：扩展用 chrome.storage，离线预览用 localStorage ---- */
  const Store = {
    get(keys) {
      if (HAS_EXT) return chrome.storage.local.get(keys);
      const out = {};
      try {
        (Array.isArray(keys) ? keys : [keys]).forEach((k) => {
          try { out[k] = JSON.parse(localStorage.getItem('cptv_' + k) || 'null'); } catch (e) { out[k] = null; }
        });
      } catch (e) {}
      return Promise.resolve(out);
    },
    set(obj) {
      if (HAS_EXT) return chrome.storage.local.set(obj);
      try {
        Object.keys(obj).forEach((k) => localStorage.setItem('cptv_' + k, JSON.stringify(obj[k])));
      } catch (e) {}
      return Promise.resolve();
    }
  };

  const $ = (id) => document.getElementById(id);
  const DEFAULT_SETTINGS = {
    threshold: 0.3, autoScrape: true, autoMedian: true,
    weight: '0.1', baseMode: 'median', showBubbleAll: false,
    candMode: 'fill',
    pricePresets: [3000, 5000, 8000, 10000, 15000, 20000, 30000, 50000]
  };
  const IS_BUBBLE = /(\?|&)bubble=1(&|$)/.test(location.search || '');

  let settings = Object.assign({}, DEFAULT_SETTINGS);
  let records = [];
  let cand = []; // 候选数字 [{v,label,on}]
  let curBase = 0; // 曝光基数（未乘权重）：中位数 / 合计 / 均值
  let expLocked = false; // 用户手填/点选过有效曝光后，自动抓取不再覆盖
  let expSrc = ''; // 'auto' | 'pick' | 'hand'
  let priceLocked = false; // 锁定水下价：存一条后不清空，方便按同一价位连续筛
  let pickedIdx = -1; // 当前被选为曝光值的候选下标
  let currentTabId = null;

  /* ---------- 工具 ---------- */
  function parseNum(text) {
    if (text === null || text === undefined) return null;
    const t = String(text).trim().replace(/[,\s，]/g, '');
    const m = t.match(/(\d+(?:\.\d+)?)(亿|万|w|W|千|k|K)?\+?/);
    if (!m) return null;
    let v = parseFloat(m[1]);
    const u = m[2];
    if (u === '亿') v *= 1e8;
    else if (u === '万' || u === 'w' || u === 'W') v *= 1e4;
    else if (u === '千' || u === 'k' || u === 'K') v *= 1e3;
    return Math.round(v);
  }

  function trimNum(x, d) {
    return Number(x.toFixed(d)).toString();
  }

  function fmtNum(n) {
    if (!isFinite(n)) return '—';
    if (n >= 1e8) return trimNum(n / 1e8, 2) + '亿';
    if (n >= 1e4) return trimNum(n / 1e4, 2) + '万';
    return String(Math.round(n));
  }

  function median(arr) {
    if (!arr.length) return 0;
    const a = arr.slice().sort((x, y) => x - y);
    const m = Math.floor(a.length / 2);
    return a.length % 2 ? a[m] : Math.round((a[m - 1] + a[m]) / 2);
  }

  function avg(arr) {
    if (!arr.length) return 0;
    return Math.round(arr.reduce((s, x) => s + x, 0) / arr.length);
  }

  function activeValues() {
    return cand.filter((c) => c.on).map((c) => c.v);
  }

  function platformOf(url) {
    if (!url) return '';
    if (/pgy\.xiaohongshu|xiaohongshu/.test(url)) return '蒲公英';
    if (/star\.toutiao|star\.douyin|douyin|toutiao|oceanengine/.test(url)) return '星图';
    return '';
  }

  function toast(msg) {
    const t = $('toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(t.__t);
    t.__t = setTimeout(() => (t.hidden = true), 1600);
  }

  /* ---------- 权重 ---------- */
  function getWeight() {
    const sel = $('fWeight').value;
    if (sel === 'custom') {
      const v = parseFloat($('fWeightCustom').value);
      return isFinite(v) && v > 0 ? v : 1;
    }
    return parseFloat(sel) || 1;
  }

  function weightText(w) {
    if (w === 0.1) return '抖音 0.1';
    if (w === 0.6) return '小红书 0.6';
    if (w === 1) return '不打折 1';
    return '×' + w;
  }

  function setWeightForPlatform(p) {
    if (p === '星图') { $('fWeight').value = '0.1'; }
    else if (p === '蒲公英') { $('fWeight').value = '0.6'; }
    else if (!$('fWeight').value) { $('fWeight').value = '1'; }
    toggleCustomWeight();
  }

  function toggleCustomWeight() {
    $('fWeightCustom').hidden = $('fWeight').value !== 'custom';
  }

  function baseValue() {
    const vals = activeValues();
    const mode = $('fBaseMode').value;
    if (mode === 'sum') return vals.reduce((s, x) => s + x, 0);
    if (mode === 'avg') return avg(vals);
    return median(vals);
  }

  function baseName() {
    return ({ median: '中位数', sum: '曝光总量', avg: '平均播放' })[$('fBaseMode').value] || '曝光基数';
  }

  function updateHints() {
    const w = getWeight();
    const exp = parseNum($('fExposure').value) || 0;
    const fans = parseNum($('fFans').value) || 0;
    const autoExp = curBase > 0 ? Math.round(curBase * w) : 0;
    if (expLocked) {
      const head = expSrc === 'pick' ? '手选 ' : '已手填';
      $('expHint').textContent = autoExp > 0
        ? head + ' · 自动值 ' + fmtNum(autoExp) + '（' + baseName() + ' × ' + w + '）'
        : head;
      $('btnUseAuto').hidden = autoExp <= 0;
    } else {
      $('expHint').textContent = curBase > 0
        ? '= ' + baseName() + ' ' + fmtNum(curBase) + ' × ' + w
        : '= ' + baseName() + ' × ' + w + '（可直接手填）';
      $('btnUseAuto').hidden = true;
    }
    $('fansHint').textContent = fans > 0 && exp > 0
      ? '曝粉比 ' + ((exp / fans) * 100).toFixed(0) + '%'
      : (fans > 0 ? '粉丝 ' + fmtNum(fans) : '');
  }

  /* ---------- 计算 ---------- */
  function calcCPTV() {
    updateHints();
    const exp = parseNum($('fExposure').value);
    const price = parseNum($('fPrice').value);
    const c = exp > 0 && price > 0 ? price / exp : null;
    if (c === null) {
      $('cptvVal').textContent = '—';
      $('passBadge').textContent = '待计算';
      $('passBadge').className = 'badge';
      $('calcExp').textContent = '水下价 ÷ 有效曝光';
      return null;
    }
    const good = c < settings.threshold;
    $('cptvVal').textContent = c.toFixed(3);
    $('passBadge').textContent = good ? '合格' : '偏高';
    $('passBadge').className = 'badge ' + (good ? 'ok' : 'bad');
    $('calcExp').textContent = fmtNum(price) + ' ÷ ' + fmtNum(exp) + '（阈值 ' + settings.threshold + '）';
    return { cptv: c, pass: good };
  }

  function refreshPreview() {
    updateHints();
    calcCPTV();
  }

  function candMode() { return settings.candMode === 'drop' ? 'drop' : 'fill'; }
  function candModeLabel() { return candMode() === 'fill' ? '点击填入有效曝光量（再点取消）' : '点击剔除 / 恢复这条'; }

  function renderCandMode() {
    const box = $('candMode');
    if (!box) return;
    box.querySelectorAll('.seg-b').forEach((b) => {
      b.classList.toggle('on', b.getAttribute('data-m') === candMode());
    });
  }

  /* ---------- 合格线（阈值） ---------- */
  const THR_PRESETS = [0.2, 0.25, 0.3, 0.4, 0.5];

  function renderThrPresets() {
    const box = $('thrPresets');
    if (!box) return;
    box.innerHTML = '';
    THR_PRESETS.forEach((v) => {
      const b = document.createElement('button');
      b.className = 'chip ps' + (Math.abs(settings.threshold - v) < 1e-9 ? ' on' : '');
      b.textContent = String(v);
      b.title = '合格线设为 ' + v;
      b.onclick = () => applyThreshold(v);
      box.appendChild(b);
    });
  }

  // 按当前合格线重算所有记录的合格标记，返回被改动的条数
  function rescoreRecords() {
    const t = settings.threshold;
    const changed = records.filter((r) => r.pass !== ((r.cptv || 0) < t)).length;
    if (changed) {
      records.forEach((r) => { r.pass = (r.cptv || 0) < t; });
      Store.set({ cptv_records: records });
    }
    return changed;
  }

  function applyThreshold(v, silent) {
    const n = parseFloat(v);
    if (!isFinite(n) || n <= 0) {
      toast('合格线要是大于 0 的数字');
      syncThresholdUI();
      return;
    }
    settings.threshold = n;
    // 关键：已存记录要按新合格线重新判定，否则列表里的合格标记还是老口径
    const changed = rescoreRecords();
    Store.set({ cptv_settings: settings });
    syncThresholdUI();
    calcCPTV();
    renderList();
    if (!silent) {
      toast(changed > 0
        ? '合格线 ' + n + '，' + changed + ' 条记录判定已更新'
        : '合格线已改为 ' + n);
    }
  }

  function syncThresholdUI() {
    if ($('threshold')) $('threshold').value = settings.threshold;
    if ($('thresholdQuick')) $('thresholdQuick').value = settings.threshold;
    renderThrPresets();
  }

  /* ---------- 常用价位 ---------- */
  function fmtPrice(n) {
    return n >= 10000 ? (n / 10000).toString().replace(/\.0$/, '') + 'w' : String(n);
  }

  function renderPresets() {
    const box = $('pricePresets');
    if (!box) return;
    box.innerHTML = '';
    const cur = parseNum($('fPrice').value) || 0;
    (settings.pricePresets || []).forEach((p) => {
      const b = document.createElement('button');
      b.className = 'chip ps' + (cur === p ? ' on' : '');
      b.textContent = fmtPrice(p);
      b.title = '填入 ¥' + p;
      b.onclick = () => {
        $('fPrice').value = p;
        renderPresets();
        calcCPTV();
      };
      box.appendChild(b);
    });
  }

  function togglePriceLock() {
    if (!priceLocked && !parseNum($('fPrice').value)) return toast('先填一个价格再锁定');
    priceLocked = !priceLocked;
    $('fPrice').classList.toggle('locked', priceLocked);
    const b = $('btnLockPrice');
    b.textContent = priceLocked ? '已锁定 ✓' : '锁定此价';
    b.classList.toggle('act', priceLocked);
    toast(priceLocked ? '价格已锁定：存一条后不再清空' : '价格已解锁');
  }

  function editPresets() {
    const cur = (settings.pricePresets || []).join(' ');
    const v = window.prompt('常用水下价位（元，用空格或逗号分隔）', cur);
    if (v === null) return;
    const arr = Array.from(new Set((v.match(/\d+/g) || []).map(Number).filter((n) => n > 0))).sort((a, b) => a - b);
    if (!arr.length) return toast('没识别到价位');
    settings.pricePresets = arr.slice(0, 12);
    Store.set({ cptv_settings: settings });
    renderPresets();
    toast('已保存 ' + settings.pricePresets.length + ' 个常用价位');
  }

  /* ---------- 候选区 ---------- */
  function renderChips() {
    const box = $('candBox');
    if (!cand.length) { box.hidden = true; return; }
    box.hidden = false;
    const wrap = $('chips');
    wrap.innerHTML = '';
    cand.forEach((c, i) => {
      const b = document.createElement('button');
      const drop = c.on === false;
      b.className = 'chip' + (drop ? ' off' : '') + (i === pickedIdx ? ' picked' : '');
      b.textContent = c.label;
      b.title = candModeLabel() + '：' + String(c.v);
      b.onclick = () => {
        if (candMode() === 'fill') {
          if (i === pickedIdx) { // 再点一次取消，回到自动值
            pickedIdx = -1; expLocked = false; expSrc = 'auto';
            if (curBase > 0) useBase(); else { updateHints(); calcCPTV(); }
          } else {
            pickedIdx = i;
            expLocked = true; expSrc = 'pick';
            $('fExposure').value = Math.round(c.v * getWeight());
            updateHints(); calcCPTV();
            toast('已用 ' + c.label + ' 作曝光基数 × ' + getWeight());
          }
          renderChips();
        } else {
          c.on = !c.on;
          renderChips();
          if ($('autoMedian').checked) useBase();
        }
      };
      wrap.appendChild(b);
    });
    const vals = activeValues();
    $('medianTxt').textContent = fmtNum(median(vals));
    $('sumTxt').textContent = fmtNum(vals.reduce((s, x) => s + x, 0));
    $('avgTxt').textContent = fmtNum(avg(vals));
    $('cntTxt').textContent = String(vals.length);
  }

  function useBase() {
    const v = baseValue();
    curBase = v || 0;
    // 用户手填过就不再自动覆盖，只在提示里给出自动值
    if (v > 0 && !expLocked) $('fExposure').value = Math.round(v * getWeight());
    updateHints();
    calcCPTV();
  }

  /* ---------- 抓取 ---------- */
  function sendToTab(msg) {
    return new Promise((resolve) => {
      if (!HAS_EXT || !currentTabId) return resolve(null);
      chrome.tabs.sendMessage(currentTabId, msg, (res) => {
        if (chrome.runtime.lastError) resolve(null); else resolve(res);
      });
    });
  }

  async function refreshTab() {
    if (!HAS_EXT) {
      $('platformTag').textContent = '预览模式（未安装为插件）';
      $('fUrl').value = 'https://pgy.xiaohongshu.com/solar/blogger-detail/xxx';
      return;
    }
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab) return;
    currentTabId = tab.id;
    if (tab.url) {
      $('fUrl').value = tab.url;
      const p = platformOf(tab.url);
      $('platformTag').textContent = p ? p + ' · 已就绪' : '当前页非星图/蒲公英，可手动填';
      if (p) setWeightForPlatform(p);
    }
  }

  async function scrape() {
    expLocked = false; // 主动点“抓取本页”就交还给自动值
    expSrc = 'auto'; pickedIdx = -1;
    if (!HAS_EXT) {
      // 预览模式：造一组演示数据
      cand = [{ v: 182000, label: '18.2万', on: true }, { v: 96000, label: '9.6万', on: true },
              { v: 74000, label: '7.4万', on: true }, { v: 63000, label: '6.3万', on: true },
              { v: 410000, label: '41万', on: true }, { v: 58000, label: '5.8万', on: true }];
      $('fName').value = '示例博主';
      $('fFans').value = '12.8万';
      setWeightForPlatform('蒲公英');
      renderChips(); useBase();
      return toast('预览模式：用演示数据试算');
    }
    let res = await sendToTab({ type: 'SCRAPE' });
    if (!res) {
      try {
        const out = await chrome.scripting.executeScript({
          target: { tabId: currentTabId },
          func: () => (window.__cptvScrape ? window.__cptvScrape() : null)
        });
        res = out && out[0] && out[0].result;
      } catch (e) {}
    }
    if (!res || !res.payload) {
      // 兜底：用标签页标题
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (tab) {
        $('fName').value = (tab.title || '').replace(/\s*[-–—|]\s*(蒲公英|小红书|巨量星图|抖音).*$/i, '').slice(0, 24);
        $('fUrl').value = tab.url || '';
        $('platformTag').textContent = platformOf(tab.url || '') || '手动模式';
      }
      toast('未能自动读取，可点“点选页面元素”或粘贴');
      return;
    }
    applyPayload(res.payload);
    toast('已抓取，确认后点“临时存储”');
  }

  function applyPayload(p) {
    // 换了一个博主页就解锁手填，重新按自动值填
    if (p.url && p.url !== $('fUrl').value) { expLocked = false; expSrc = 'auto'; pickedIdx = -1; }
    if (p.url) $('fUrl').value = p.url;
    if (p.name) $('fName').value = p.name;
    if (p.platform) {
      $('platformTag').textContent = p.platform + ' · 已就绪';
      setWeightForPlatform(p.platform);
    }
    if (p.fans) $('fFans').value = p.fans;
    if (p.candidates && p.candidates.length) {
      const sorted = p.candidates.slice().sort((a, b) => (b.play - a.play) || (b.v - a.v));
      // 只默认勾选“播放/阅读/曝光”类数值，避免粉丝数、点赞数污染中位数
      const hasPlay = sorted.some((c) => c.play);
      cand = sorted.slice(0, 40).map((c) => ({ v: c.v, label: c.label, on: hasPlay ? !!c.play : true }));
      renderChips();
      if (settings.autoMedian) useBase();
    } else {
      if (p.title) $('fName').value = p.title.slice(0, 24);
      // 页面没抓到播放量，但平台权重可能变了，按新权重重算
      if (curBase > 0 && settings.autoMedian) useBase();
    }
  }

  /* ---------- 记录 ---------- */
  function saveRecord() {
    const name = $('fName').value.trim();
    const exp = parseNum($('fExposure').value);
    const price = parseNum($('fPrice').value);
    if (!price) return toast('先填水下价格');
    if (!exp) return toast('先填有效曝光量');
    const cptv = price / exp;
    const rec = {
      id: 'r' + Date.now() + Math.random().toString(36).slice(2, 6),
      platform: platformOf($('fUrl').value) ||
        ($('platformTag').textContent.indexOf('已就绪') > -1 ? $('platformTag').textContent.replace(' · 已就绪', '') : ''),
      name: name || '未命名',
      url: $('fUrl').value.trim(),
      fans: parseNum($('fFans').value) || 0,
      weight: getWeight(),
      rawBase: curBase || 0,
      baseMode: $('fBaseMode').value,
      exposure: exp,
      price: price,
      cptv: cptv,
      pass: cptv < settings.threshold,
      style: $('fStyle').value.trim(),
      note: $('fNote').value.trim(),
      ts: new Date().toLocaleString('zh-CN', { hour12: false })
    };
    records.unshift(rec);
    Store.set({ cptv_records: records });
    renderList();
    // 清空备注；价格锁定则保留，方便按同一价位连续筛多个博主
    if (!priceLocked) $('fPrice').value = '';
    $('fNote').value = '';
    renderPresets();
    toast((priceLocked ? '［同价位］' : '') + '已存储：' + rec.name + ' · CPTV ' + cptv.toFixed(3));
  }

  function renderList() {
    const list = $('list');
    const empty = $('emptyTip');
    empty.hidden = records.length > 0;
    list.innerHTML = '';
    records.forEach((r) => {
      const el = document.createElement('div');
      el.className = 'item';
      el.innerHTML =
        '<div class="item-hd">' +
          '<div class="item-name">' + esc(r.name) +
            (r.platform ? '<span class="tag">' + esc(r.platform) + '</span>' : '') +
            (r.style ? '<span class="tag">' + esc(r.style) + '</span>' : '') +
          '</div>' +
          '<button class="item-del" title="删除">×</button>' +
        '</div>' +
        '<div class="item-grid">' +
          '<div><div class="mini-l">有效曝光</div><input class="mini e" value="' + r.exposure + '" /></div>' +
          '<div><div class="mini-l">水下价</div><input class="mini p" value="' + r.price + '" /></div>' +
          '<div class="cptv-cell ' + (r.pass ? 'ok' : 'bad') + '">' + (r.cptv || 0).toFixed(3) + '</div>' +
        '</div>' +
        '<div class="item-grid2">' +
          '<div><div class="mini-l">粉丝量</div><input class="mini f" value="' + (r.fans || '') + '" placeholder="0" /></div>' +
          '<div><div class="mini-l">权重</div>' +
            '<select class="mini-sel w">' +
              '<option value="0.1">抖音 ×0.1</option>' +
              '<option value="0.6">小红书 ×0.6</option>' +
              '<option value="1">不打折 ×1</option>' +
            '</select>' +
          '</div>' +
        '</div>' +
        '<input class="item-style" list="styleList" placeholder="内容风格" value="' + esc(r.style) + '" />' +
        '<div class="item-note">' +
          '<span>' + (r.fans ? '曝粉比 ' + ((r.exposure / r.fans) * 100).toFixed(0) + '%' : '粉丝未填') + '</span>' +
          '<span>' + (esc(r.note) || '') + '</span>' +
          '<a href="' + esc(r.url) + '" target="_blank">打开链接</a>' +
        '</div>';
      el.querySelector('.item-del').onclick = () => {
        records = records.filter((x) => x.id !== r.id);
        Store.set({ cptv_records: records });
        renderList();
      };
      const eI = el.querySelector('.e'), pI = el.querySelector('.p'), fI = el.querySelector('.f'), wS = el.querySelector('.w');
      const wv = String(r.weight || 1);
      wS.value = ['0.1', '0.6', '1'].indexOf(wv) > -1 ? wv : '1';
      const upd = (fromWeight) => {
        const p = parseNum(pI.value) || 0;
        if (fromWeight) {
          const w = parseFloat(wS.value) || 1;
          r.weight = w;
          const rb = r.rawBase || r.rawMedian || 0; // 兼容旧记录
          if (rb > 0) r.exposure = Math.round(rb * w);
        } else {
          r.exposure = parseNum(eI.value) || 0;
        }
        r.price = p;
        r.fans = parseNum(fI.value) || 0;
        r.cptv = r.exposure > 0 ? r.price / r.exposure : 0;
        r.pass = r.cptv < settings.threshold;
        Store.set({ cptv_records: records });
        renderList();
      };
      eI.onchange = () => upd(false);
      pI.onchange = () => upd(false);
      fI.onchange = () => upd(false);
      wS.onchange = () => upd(true);
      const sI = el.querySelector('.item-style');
      sI.onchange = () => { r.style = sI.value.trim(); Store.set({ cptv_records: records }); };
      list.appendChild(el);
    });
    const pass = records.filter((r) => r.pass).length;
    $('recCount').textContent = records.length;
    $('passCount').textContent = pass;
    $('avgCptv').textContent = records.length ? avg(records.map((r) => r.cptv || 0)).toFixed(3) : '—';
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  }

  /* ---------- 导出 ---------- */
  const HEAD = ['平台', '博主名称', '链接', '粉丝量', '曝光基数', '基数口径', '权重', '有效曝光量', '水下价格', 'CPTV', '是否合格', '内容风格', '备注', '记录时间'];

  function rows() {
    return records.map((r) => [
      r.platform || '', r.name, r.url, r.fans || '', r.rawBase || '',
      ({ median: '中位数', sum: '曝光总量', avg: '平均播放' })[r.baseMode || 'median'],
      r.weight || 1,
      r.exposure, r.price, (r.cptv || 0).toFixed(3), r.pass ? '合格' : '偏高',
      r.style || '', r.note || '', r.ts
    ]);
  }

  function copyTable() {
    if (!records.length) return toast('还没有记录');
    const txt = [HEAD.join('\t')].concat(rows().map((r) => r.join('\t'))).join('\n');
    const ta = document.createElement('textarea');
    ta.value = txt;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (e) {}
    ta.remove();
    if (!ok && navigator.clipboard) {
      navigator.clipboard.writeText(txt).then(() => toast('已复制 ' + records.length + ' 条，直接粘贴到表格'));
      return;
    }
    toast(ok ? '已复制 ' + records.length + ' 条，直接粘贴到表格' : '复制失败，请手动选择');
  }

  function downloadCSV() {
    if (!records.length) return toast('还没有记录');
    const cell = (v) => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
    const csv = '\ufeff' + [HEAD.map(cell).join(',')].concat(rows().map((r) => r.map(cell).join(','))).join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'CPTV比价_' + new Date().toISOString().slice(0, 10) + '.csv';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
    toast('CSV 已下载');
  }

  /* ---------- 备份 / 导入（换电脑用） ---------- */
  function exportBackup() {
    const data = { app: 'cptv-assistant', v: 1, exportedAt: new Date().toISOString(), settings: settings, records: records };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'CPTV备份_' + new Date().toISOString().slice(0, 10) + '.json';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
    toast('已导出 ' + records.length + ' 条记录');
  }

  function importBackup(file) {
    const fr = new FileReader();
    fr.onload = () => {
      let data;
      try { data = JSON.parse(fr.result); } catch (e) { return toast('文件不是有效备份'); }
      const incoming = Array.isArray(data.records) ? data.records : [];
      if (!incoming.length) return toast('备份里没有记录');
      const seen = new Set(records.map((r) => r.id));
      const merged = incoming.filter((r) => !seen.has(r.id));
      records = merged.concat(records);
      if (data.settings) settings = Object.assign({}, DEFAULT_SETTINGS, data.settings);
      rescoreRecords(); // 合格线可能随备份变了，按新线重新判定
      Store.set({ cptv_records: records, cptv_settings: settings });
      applySettingsToUI();
      renderList();
      refreshPreview();
      toast('已导入 ' + merged.length + ' 条（现有 ' + records.length + ' 条）');
    };
    fr.readAsText(file);
  }

  function applySettingsToUI() {
    $('autoScrape').checked = !!settings.autoScrape;
    $('autoMedian').checked = !!settings.autoMedian;
    $('showBubbleAll').checked = !!settings.showBubbleAll;
    if (settings.weight) $('fWeight').value = settings.weight;
    if (settings.baseMode) $('fBaseMode').value = settings.baseMode;
    toggleCustomWeight();
    syncThresholdUI();
    renderCandMode();
    renderPresets();
  }

  /* ---------- 事件绑定 ---------- */
  function bind() {
    $('btnScrape').onclick = scrape;
    $('btnPick').onclick = async () => {
      await sendToTab({ type: 'PICK_ON' });
      toast('在页面上点击播放量或昵称');
    };
    $('btnPastePane').onclick = () => { $('pastePane').hidden = !$('pastePane').hidden; };
    $('btnParse').onclick = () => {
      const text = $('pasteText').value;
      const nums = (text.match(/\d[\d,\.]*\s*(亿|万|w|W|千|k|K)?\+?/g) || []).map(parseNum).filter((n) => n && n >= 10);
      if (!nums.length) return toast('没解析到数字');
      cand = nums.map((n) => ({ v: n, label: fmtNum(n), on: true }));
      renderChips();
      useBase();
      toast('解析到 ' + nums.length + ' 个数值');
    };
    $('btnParseClear').onclick = () => { $('pasteText').value = ''; cand = []; renderChips(); };
    $('btnCandReset').onclick = () => { cand.forEach((c) => (c.on = true)); renderChips(); useBase(); };
    $('btnUseMedian').onclick = () => { pickedIdx = -1; expLocked = false; expSrc = 'auto'; useBase(); };
    $('btnCandReset').onclick = () => {
      cand.forEach((c) => (c.on = true));
      pickedIdx = -1; expLocked = false; expSrc = 'auto';
      renderChips(); useBase(); toast('已恢复自动值');
    };
    $('btnSave').onclick = saveRecord;
    $('btnCopy').onclick = copyTable;
    $('btnCsv').onclick = downloadCSV;
    $('btnClear').onclick = () => {
      if (!records.length) return;
      if (!confirm('清空已存的 ' + records.length + ' 条记录？建议先导出。')) return;
      records = [];
      Store.set({ cptv_records: records });
      renderList();
    };
    ['fPrice', 'fFans'].forEach((id) => ($(id).oninput = () => { refreshPreview(); renderPresets(); }));
    // 手填有效曝光后锁定，自动抓取不再覆盖
    $('fExposure').oninput = () => { expLocked = true; expSrc = 'hand'; refreshPreview(); };
    $('btnUseAuto').onclick = () => { expLocked = false; expSrc = 'auto'; pickedIdx = -1; useBase(); toast('已恢复自动值'); };
    // 候选框的点选行为：填曝光 / 剔除
    if ($('candMode')) {
      $('candMode').querySelectorAll('.seg-b').forEach((b) => {
        b.onclick = () => {
          settings.candMode = b.getAttribute('data-m') === 'drop' ? 'drop' : 'fill';
          Store.set({ cptv_settings: settings });
          renderCandMode(); renderChips();
          toast(candModeLabel());
        };
      });
    }
    $('btnLockPrice').onclick = togglePriceLock;
    $('btnEditPresets').onclick = editPresets;
    $('btnFindBubble').onclick = () => {
      if (!HAS_EXT || !currentTabId) return toast('在扩展里使用才有效');
      chrome.runtime.sendMessage({ type: 'PIN_BUBBLE', tabId: currentTabId }, () => {
        toast('已调出悬浮球（右下角）');
      });
    };
    $('fBaseMode').onchange = () => {
      settings.baseMode = $('fBaseMode').value;
      Store.set({ cptv_settings: settings });
      useBase();
    };
    $('fWeight').onchange = () => {
      toggleCustomWeight();
      settings.weight = $('fWeight').value;
      Store.set({ cptv_settings: settings });
      if (curBase > 0) useBase(); else refreshPreview();
    };
    $('fWeightCustom').oninput = () => {
      if (curBase > 0) useBase(); else refreshPreview();
    };

    $('btnSettings').onclick = () => { $('settingsBox').hidden = !$('settingsBox').hidden; };
    $('btnBackup').onclick = exportBackup;
    $('btnImport').onclick = () => $('fileInput').click();
    $('fileInput').onchange = (e) => {
      const f = e.target.files && e.target.files[0];
      if (f) importBackup(f);
      e.target.value = '';
    };
    $('thresholdQuick').onchange = () => applyThreshold($('thresholdQuick').value);
    $('threshold').onchange = () => applyThreshold($('threshold').value);
    $('autoScrape').onchange = () => { settings.autoScrape = $('autoScrape').checked; Store.set({ cptv_settings: settings }); };
    $('autoMedian').onchange = () => { settings.autoMedian = $('autoMedian').checked; Store.set({ cptv_settings: settings }); };
    $('showBubbleAll').onchange = () => {
      settings.showBubbleAll = $('showBubbleAll').checked;
      Store.set({ cptv_settings: settings });
      toast(settings.showBubbleAll ? '已开启：所有网页显示悬浮球' : '已关闭：只在星图/蒲公英显示');
    };
  }

  /* ---------- 启动 ---------- */
  let started = false;
  async function init() {
    if (started) return;
    started = true;
    if (IS_BUBBLE) document.body.classList.add('bubble-mode');
    bind();
    const s = await Store.get(['cptv_settings', 'cptv_records']);
    settings = Object.assign({}, DEFAULT_SETTINGS, s.cptv_settings || {});
    records = s.cptv_records || [];
    rescoreRecords();
    applySettingsToUI();
    renderList();
    refreshPreview();
    await refreshTab();

    if (HAS_EXT) {
      chrome.runtime.onMessage.addListener((msg) => {
        if (!msg) return;
        if (msg.type === 'AUTO_SCRAPE' && settings.autoScrape) applyPayload(msg.payload);
        if (msg.type === 'PICK_RESULT') {
          const p = msg.payload || {};
          if (p.fans) {
            $('fFans').value = p.fans;
            refreshPreview();
          } else if (p.value) {
            cand = cand.concat([{ v: p.value, label: p.text.slice(0, 14), on: true }]);
            renderChips();
            useBase();
          } else if (p.name) {
            $('fName').value = p.name;
          }
          if (p.url) $('fUrl').value = p.url;
        }
      });
      chrome.tabs.onUpdated.addListener((tabId, info) => {
        if (tabId === currentTabId && info.status === 'complete') refreshTab();
      });
    }
    if (settings.autoScrape && HAS_EXT) setTimeout(scrape, 600);
  }

  document.addEventListener('DOMContentLoaded', init);
  if (document.readyState !== 'loading') init();
})();
