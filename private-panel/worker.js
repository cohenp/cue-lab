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

let creatingCapture;
async function captureMessage(operation, tabId, payload = {}) {
  const getContexts = () => chrome.runtime.getContexts({contextTypes: ['OFFSCREEN_DOCUMENT']});
  if (operation === 'arm') {
    if (!(await getContexts()).length) {
      creatingCapture ??= chrome.offscreen.createDocument({
        url: 'offscreen.html', reasons: ['USER_MEDIA', 'WORKERS'],
        justification: 'Keep a short local tab-audio buffer and estimate subtitle timing.'
      }).finally(() => { creatingCapture = undefined; });
      await creatingCapture;
    }
    payload.streamId = await chrome.tabCapture.getMediaStreamId({targetTabId: tabId});
  } else if (!(await getContexts()).length) {
    return operation === 'stop' ? {} : {error: 'Arm audio capture first.'};
  }
  return chrome.runtime.sendMessage({...payload, target: 'cue-capture', operation, tabId});
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message.target !== 'cue-worker' || sender.frameId !== 0 || !sender.tab?.id ||
      !['arm', 'stop', 'sync', 'status'].includes(message.operation)) return;
  captureMessage(message.operation, sender.tab.id,
    {cues: message.cues, mediaTime: message.mediaTime, measuredAt: message.measuredAt})
    .then(respond, error => respond({error: error.message}));
  return true;
});
chrome.tabs.onRemoved.addListener(tabId => { void captureMessage('stop', tabId).catch(() => {}); });
chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (change.status === 'loading' || change.url) void captureMessage('stop', tabId).catch(() => {});
});
