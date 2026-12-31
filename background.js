async function flashBadge(tabId, text, color) {
  await chrome.action.setBadgeBackgroundColor({ tabId, color });
  await chrome.action.setBadgeText({ tabId, text });
  setTimeout(() => {
    chrome.action.setBadgeText({ tabId, text: '' }).catch(() => {});
  }, 2500);
}

chrome.action.onClicked.addListener(async (tab) => {
  if (!tab.id || !tab.url) return;

  let url;
  try {
    url = new URL(tab.url);
  } catch {
    return;
  }

  const isChatGptConversation =
    (url.hostname === 'chatgpt.com' || url.hostname === 'chat.openai.com') &&
    /\/c\/[a-zA-Z0-9-]+/.test(url.pathname);

  if (!isChatGptConversation) {
    await flashBadge(tab.id, '!', '#dc2626');
    return;
  }

  try {
    await chrome.action.setBadgeBackgroundColor({ tabId: tab.id, color: '#2563eb' });
    await chrome.action.setBadgeText({ tabId: tab.id, text: '...' });

    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      world: 'MAIN',
      files: ['export.js']
    });

    const outcome = results?.[0]?.result;
    if (outcome?.ok) {
      await flashBadge(tab.id, 'OK', '#16a34a');
    } else {
      console.error('Web Log Dumper for ChatGPT error:', outcome?.error || 'Unknown error');
      await flashBadge(tab.id, 'ERR', '#dc2626');
    }
  } catch (err) {
    console.error('Web Log Dumper for ChatGPT executeScript failed:', err);
    await flashBadge(tab.id, 'ERR', '#dc2626');
  }
});
