import { Picker } from "./picker";
import { Inspector } from "./inspector";

// Guard against double-injection (extension reload re-injects the content
// script into already-open tabs): the stale instance keeps its listener, so
// without this flag every toggle message would be handled twice.
declare global {
  interface Window {
    __chromeToClaudeLoaded?: boolean;
  }
}

if (!window.__chromeToClaudeLoaded) {
  window.__chromeToClaudeLoaded = true;

  const picker = new Picker();
  const inspector = new Inspector(picker);

  const onToggle = (): void => {
    // First ⌘⇧E or icon click: open panel.
    // Subsequent ⌘⇧E while panel is open: re-pick (arm picker, keep panel open).
    if (!inspector.isOpen()) {
      inspector.open(document.body);
      return;
    }
    inspector.rePick();
  };

  const onToggleComments = (): void => {
    if (!inspector.isOpen()) {
      inspector.open(document.body, { startInCommentMode: true });
      return;
    }
    inspector.toggleCommentMode();
  };

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type === "toggle-picker") {
      onToggle();
      sendResponse({ ok: true });
    } else if (msg?.type === "toggle-comment-mode") {
      onToggleComments();
      sendResponse({ ok: true });
    }
    return false;
  });
}
