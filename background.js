// 点击插件图标直接打开右侧边栏
chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
});

chrome.runtime.onStartup &&
  chrome.runtime.onStartup.addListener(() => {
    chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  });

// 侧边栏请求打开（备用入口）
chrome.runtime.onMessage.addListener((msg) => {
  if (msg && msg.type === 'OPEN_PANEL' && msg.tabId) {
    chrome.sidePanel.open({ tabId: msg.tabId }).catch(() => {});
  }
});

// 记录当前激活 tab，供侧边栏读取
chrome.tabs.onActivated.addListener(({ tabId }) => {
  chrome.storage.local.set({ __activeTabId: tabId }).catch(() => {});
});

/* ---------- 悬浮球兜底：无论如何都要能调出来 ---------- */
async function showBubble(tabId) {
  const ping = () =>
    new Promise((resolve, reject) => {
      chrome.tabs.sendMessage(tabId, { type: 'SHOW_BUBBLE' }, (res) => {
        if (chrome.runtime.lastError) reject(new Error('no receiver'));
        else resolve(res);
      });
    });
  try {
    await ping();
    return;
  } catch (e) {}
  // 页面没有 content script（扩展刚装/刚更新/页面卡住），主动注入后再喊一次
  try {
    await chrome.scripting.executeScript({ target: { tabId: tabId }, files: ['content.js'] });
    await ping();
  } catch (e2) {}
}

// Alt+C 快捷键
chrome.commands.onCommand.addListener(async (cmd) => {
  if (cmd !== 'show-bubble') return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !tab.id) return;
  if (!/^https?:/i.test(tab.url || '')) return; // chrome:// 等页面无法注入
  await showBubble(tab.id);
});

// 面板上的「找回悬浮球」按钮
chrome.runtime.onMessage.addListener((msg) => {
  if (msg && msg.type === 'PIN_BUBBLE' && msg.tabId) {
    showBubble(msg.tabId).catch(() => {});
  }
});
