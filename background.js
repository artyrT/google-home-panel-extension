// Clicking the toolbar icon opens the side panel (Chrome 114+).
chrome.sidePanel?.setPanelBehavior?.({ openPanelOnActionClick: true })?.catch?.(() => {});
