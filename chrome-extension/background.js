// Clicking the toolbar icon (or Ctrl+Q, the _execute_action command) shows
// the save panel as a card inside the page. Pages where extensions can't run
// scripts (chrome://, the Web Store, the new tab page) get the regular popup.

importScripts('panel-inject.js');

const PANEL = 'popup.html';

chrome.action.onClicked.addListener(async (tab) => {
  const params = new URLSearchParams({ embed: '1', url: tab.url || '', title: tab.title || '', icon: tab.favIconUrl || '' });
  try {
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: togglePanel,
      args: [chrome.runtime.getURL(`${PANEL}?${params}`)],
    });
  } catch {
    // No scripts allowed on this page: fall back to the popup, for this tab only.
    await chrome.action.setPopup({ tabId: tab.id, popup: PANEL });
    try {
      await chrome.action.openPopup();
    } catch {
      // Older Chrome: the next click opens the popup instead.
    }
  }
});

// A tab that needed the popup goes back to the card once it loads a normal page.
chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (info.status === 'loading') chrome.action.setPopup({ tabId, popup: '' }).catch(() => {});
});
