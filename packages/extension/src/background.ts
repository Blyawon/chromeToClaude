import {
  DAEMON_BASE_URL,
  TOKEN_STORAGE_KEY,
  type EnqueuePayload,
  type HealthResponse,
} from "@chrome-to-claude/shared";

// Keep screenshot payloads small enough to fit comfortably inside the daemon's
// 20 MB body cap even after base64 + JSON overhead. Above this, we downsample
// the crop rather than sending a giant blob.
const MAX_SCREENSHOT_BYTES = 3 * 1024 * 1024;
const MIN_DOWNSCALE = 0.25;

async function getToken(): Promise<string | null> {
  const obj = await chrome.storage.local.get(TOKEN_STORAGE_KEY);
  const v = obj[TOKEN_STORAGE_KEY];
  return typeof v === "string" && v.length ? v : null;
}

async function setToken(token: string): Promise<void> {
  await chrome.storage.local.set({ [TOKEN_STORAGE_KEY]: token });
}

// Single-flight pairing: concurrent enqueues during a re-pair must share one
// /pair request instead of racing each other (and potentially reading a
// half-written token from storage).
let pairingInFlight: Promise<string | null> | null = null;

async function ensurePaired(): Promise<string | null> {
  const token = await getToken();
  if (token) return token;
  if (!pairingInFlight) {
    pairingInFlight = (async () => {
      try {
        const res = await fetch(`${DAEMON_BASE_URL}/pair`, { method: "POST" });
        if (!res.ok) return null;
        const body = (await res.json()) as { token: string };
        await setToken(body.token);
        return body.token;
      } catch {
        return null;
      } finally {
        pairingInFlight = null;
      }
    })();
  }
  return pairingInFlight;
}

async function checkHealth(): Promise<{ ok: boolean; error?: string; data?: HealthResponse }> {
  try {
    const res = await fetch(`${DAEMON_BASE_URL}/health`);
    if (!res.ok) return { ok: false, error: `status ${res.status}` };
    const data = (await res.json()) as HealthResponse;
    return { ok: true, data };
  } catch (err) {
    return { ok: false, error: String(err instanceof Error ? err.message : err) };
  }
}

/** A comment pin to draw onto the cropped screenshot, in viewport CSS px. */
type PinMarker = { vx: number; vy: number; number: number };

async function captureVisibleBitmap(tabId: number): Promise<ImageBitmap | null> {
  try {
    const tab = await chrome.tabs.get(tabId);
    if (tab.windowId == null) return null;
    const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" });
    const res = await fetch(dataUrl);
    const blob = await res.blob();
    return await createImageBitmap(blob);
  } catch (err) {
    console.debug("[chrome-to-claude] screenshot capture failed:", err);
    return null;
  }
}

async function captureElementScreenshot(
  tabId: number,
  box: { x: number; y: number; w: number; h: number },
  dpr: number,
  pin?: PinMarker,
): Promise<string | null> {
  const bitmap = await captureVisibleBitmap(tabId);
  if (!bitmap) return null;
  try {
    return await cropBitmap(bitmap, box, dpr, pin);
  } finally {
    bitmap.close();
  }
}

function drawPinMarker(
  ctx: OffscreenCanvasRenderingContext2D,
  px: number,
  py: number,
  num: number,
  radius: number,
): void {
  ctx.save();
  ctx.beginPath();
  ctx.arc(px, py, radius, 0, Math.PI * 2);
  ctx.fillStyle = "#5b8cff";
  ctx.fill();
  ctx.lineWidth = Math.max(1, radius * 0.15);
  ctx.strokeStyle = "#ffffff";
  ctx.stroke();
  ctx.fillStyle = "#ffffff";
  ctx.font = `bold ${Math.round(radius * 1.1)}px sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(String(num), px, py);
  ctx.restore();
}

async function cropBitmap(
  bitmap: ImageBitmap,
  box: { x: number; y: number; w: number; h: number },
  dpr: number,
  pin?: PinMarker,
): Promise<string | null> {
  try {
    // Clamp DPR so a malicious or bogus `window.devicePixelRatio` can't blow
    // up source coords past the bitmap bounds.
    const scale = Math.max(0.1, Math.min(4, dpr > 0 ? dpr : 1));
    const sx = Math.max(0, Math.floor(box.x * scale));
    const sy = Math.max(0, Math.floor(box.y * scale));
    // Element fully outside the captured viewport — nothing to crop.
    if (sx >= bitmap.width || sy >= bitmap.height) return null;
    const sw = Math.max(1, Math.min(bitmap.width - sx, Math.floor(box.w * scale)));
    const sh = Math.max(1, Math.min(bitmap.height - sy, Math.floor(box.h * scale)));

    let downscale = 1;
    for (let attempt = 0; attempt < 4; attempt++) {
      const dw = Math.max(1, Math.round(sw * downscale));
      const dh = Math.max(1, Math.round(sh * downscale));
      const canvas = new OffscreenCanvas(dw, dh);
      const ctx = canvas.getContext("2d");
      if (!ctx) return null;
      ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, dw, dh);
      if (pin) {
        // Map viewport CSS px → bitmap px → canvas px.
        const px = (pin.vx * scale - sx) * (dw / sw);
        const py = (pin.vy * scale - sy) * (dh / sh);
        if (px >= 0 && py >= 0 && px <= dw && py <= dh) {
          const radius = Math.max(8, Math.min(16, Math.round(12 * scale * downscale)));
          drawPinMarker(ctx, px, py, pin.number, radius);
        }
      }
      const outBlob = await canvas.convertToBlob({ type: "image/png" });
      // If the PNG is small enough, return it; else shrink by half and retry.
      if (outBlob.size <= MAX_SCREENSHOT_BYTES || downscale <= MIN_DOWNSCALE) {
        const buf = await outBlob.arrayBuffer();
        return arrayBufferToBase64(buf);
      }
      downscale *= 0.5;
    }
    return null;
  } catch (err) {
    console.debug("[chrome-to-claude] screenshot crop failed:", err);
    return null;
  }
}

function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

async function postEnqueue(
  token: string,
  payload: EnqueuePayload,
): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  try {
    const res = await fetch(`${DAEMON_BASE_URL}/enqueue`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-auth-token": token,
      },
      body: JSON.stringify(payload),
    });
    if (res.status === 401) {
      await chrome.storage.local.remove(TOKEN_STORAGE_KEY);
      return {
        ok: false,
        error: "auth failed (token rotated?) — re-pair from the extension options page",
      };
    }
    if (res.status === 400) {
      const body = (await res.json().catch(() => null)) as { reason?: string } | null;
      return { ok: false, error: `bridge rejected payload${body?.reason ? `: ${body.reason}` : ""}` };
    }
    if (!res.ok) {
      return { ok: false, error: `bridge returned ${res.status}` };
    }
    const body = (await res.json()) as { id: string };
    return { ok: true, id: body.id };
  } catch (err) {
    return { ok: false, error: String(err instanceof Error ? err.message : err) };
  }
}

async function enqueue(
  tabId: number,
  incoming: EnqueuePayload,
  dpr: number,
): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const token = await ensurePaired();
  if (!token) {
    return {
      ok: false,
      error: "daemon offline or pairing failed — run `chrome-to-claude start`",
    };
  }

  // Don't mutate the caller's payload — construct a local copy and attach
  // the screenshot there.
  let screenshot = incoming.screenshotPng;
  if (!screenshot && incoming.boundingBox) {
    screenshot = await captureElementScreenshot(tabId, incoming.boundingBox, dpr);
  }
  return postEnqueue(token, { ...incoming, screenshotPng: screenshot });
}

export type BatchItem = { payload: EnqueuePayload; pinMarker?: PinMarker };
export type BatchResult = {
  ok: boolean;
  sent: number;
  failed: number;
  ids: string[];
  /** Per-item outcome, parallel to the request array. */
  results: Array<{ ok: true; id: string } | { ok: false; error: string }>;
  error?: string;
};

/**
 * Batch enqueue with a SINGLE captureVisibleTab call. captureVisibleTab is
 * rate-limited (~2/s per tab); sending N comments through the per-item path
 * would silently drop screenshots past the quota. All crops come from one
 * capture of the current viewport — items scrolled out of view get no
 * screenshot (still enqueued with full element context).
 */
async function enqueueBatch(tabId: number, items: BatchItem[], dpr: number): Promise<BatchResult> {
  const token = await ensurePaired();
  if (!token) {
    return {
      ok: false,
      sent: 0,
      failed: items.length,
      ids: [],
      results: items.map(() => ({ ok: false as const, error: "pairing failed" })),
      error: "daemon offline or pairing failed — run `chrome-to-claude start`",
    };
  }
  const bitmap = items.length > 0 ? await captureVisibleBitmap(tabId) : null;
  const results: BatchResult["results"] = [];
  const ids: string[] = [];
  try {
    for (const item of items) {
      let screenshot = item.payload.screenshotPng;
      if (!screenshot && bitmap && item.payload.boundingBox) {
        screenshot = await cropBitmap(bitmap, item.payload.boundingBox, dpr, item.pinMarker);
      }
      const res = await postEnqueue(token, { ...item.payload, screenshotPng: screenshot });
      results.push(res);
      if (res.ok) ids.push(res.id);
    }
  } finally {
    bitmap?.close();
  }
  const sent = ids.length;
  const failed = items.length - sent;
  const firstError = results.find((r) => !r.ok) as { error: string } | undefined;
  return { ok: failed === 0, sent, failed, ids, results, error: firstError?.error };
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!sender.tab?.id) {
    sendResponse({ ok: false, error: "no tab" });
    return false;
  }
  const tabId = sender.tab.id;
  if (msg?.type === "check-health") {
    checkHealth().then(sendResponse);
    return true;
  }
  if (msg?.type === "enqueue") {
    const dpr = typeof msg.dpr === "number" && msg.dpr > 0 ? msg.dpr : 1;
    enqueue(tabId, msg.payload as EnqueuePayload, dpr).then(sendResponse);
    return true;
  }
  if (msg?.type === "enqueue-batch") {
    const dpr = typeof msg.dpr === "number" && msg.dpr > 0 ? msg.dpr : 1;
    const items = Array.isArray(msg.items) ? (msg.items as BatchItem[]) : [];
    enqueueBatch(tabId, items, dpr).then(sendResponse);
    return true;
  }
  // Unknown message: answer anyway so the sender's promise settles instead
  // of timing out.
  sendResponse({ ok: false, error: "unknown message type" });
  return false;
});

async function sendToActiveTab(type: string): Promise<void> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) return;
  await chrome.tabs.sendMessage(tab.id, { type }).catch(() => {});
}

chrome.action.onClicked.addListener(() => {
  void sendToActiveTab("toggle-picker");
});

chrome.commands.onCommand.addListener((command) => {
  if (command === "toggle-picker") void sendToActiveTab("toggle-picker");
  if (command === "toggle-comment-mode") void sendToActiveTab("toggle-comment-mode");
});
