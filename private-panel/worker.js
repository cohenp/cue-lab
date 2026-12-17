chrome.action.onClicked.addListener(async tab => {
  if (!tab.id) return;
  try {
    await chrome.scripting.executeScript({
      target: {tabId: tab.id},
      files: ['panel.js']
    });
  } catch {
    console.warn('Cue Lab could not inject the panel into the active tab.');
    await chrome.action.setBadgeText({tabId: tab.id, text: '!'});
    return;
  }
  await chrome.action.setBadgeText({tabId: tab.id, text: ''});
});
