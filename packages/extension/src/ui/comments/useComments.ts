import * as React from "react";
import type { EnqueuePayload } from "@chrome-to-claude/shared";
import { buildSelector } from "../../content/selector";
import { detectFramework } from "../../content/framework";
import {
  type CommentPin,
  loadPageComments,
  newPinId,
  pageKey,
  savePageComments,
} from "../../content/comments";
import {
  checkDaemonHealth,
  sendBatchToDaemon,
  type BatchSendItem,
} from "../../content/transport";

export type PinPosition = {
  /** Viewport CSS px. */
  x: number;
  y: number;
  /** False when the anchor element exists but is off-screen / zero-sized. */
  visible: boolean;
  /** True when the selector no longer resolves (pin floats at its fallback point). */
  detached: boolean;
};

export type SendCommentsResult = {
  ok: boolean;
  sent: number;
  failed: number;
  skippedEmpty: number;
  error?: string;
};

const PERSIST_DEBOUNCE_MS = 300;
const MUTATION_THROTTLE_MS = 250;
/** Extra context around the element in the comment screenshot. */
const SCREENSHOT_PAD = 48;

function resolveElement(
  pin: CommentPin,
  cache: Map<string, HTMLElement>,
): HTMLElement | null {
  const cached = cache.get(pin.id);
  if (cached && cached.isConnected) return cached;
  cache.delete(pin.id);
  if (!pin.selector) return null;
  try {
    const el = document.querySelector(pin.selector);
    if (el instanceof HTMLElement && el.tagName.toLowerCase() === pin.tagName) {
      cache.set(pin.id, el);
      return el;
    }
  } catch {
    // Invalid selector (page markup changed in a way that broke escaping).
  }
  return null;
}

function computePosition(pin: CommentPin, el: HTMLElement | null): PinPosition {
  if (el) {
    const rect = el.getBoundingClientRect();
    const x = rect.left + pin.anchor.xPct * rect.width;
    const y = rect.top + pin.anchor.yPct * rect.height;
    const visible =
      rect.width > 0 &&
      rect.height > 0 &&
      x > -24 &&
      x < window.innerWidth + 24 &&
      y > -24 &&
      y < window.innerHeight + 24;
    return { x, y, visible, detached: false };
  }
  const x = pin.fallbackPoint.x - window.scrollX;
  const y = pin.fallbackPoint.y - window.scrollY;
  const visible = x > -24 && x < window.innerWidth + 24 && y > -24 && y < window.innerHeight + 24;
  return { x, y, visible, detached: true };
}

function positionsEqual(a: Record<string, PinPosition>, b: Record<string, PinPosition>): boolean {
  const ak = Object.keys(a);
  if (ak.length !== Object.keys(b).length) return false;
  for (const k of ak) {
    const pa = a[k];
    const pb = b[k];
    if (!pb) return false;
    if (
      Math.abs(pa.x - pb.x) > 0.5 ||
      Math.abs(pa.y - pb.y) > 0.5 ||
      pa.visible !== pb.visible ||
      pa.detached !== pb.detached
    ) {
      return false;
    }
  }
  return true;
}

export function useComments() {
  const [pins, setPins] = React.useState<CommentPin[]>([]);
  const [positions, setPositions] = React.useState<Record<string, PinPosition>>({});
  const [activePinId, setActivePinId] = React.useState<string | null>(null);
  const [sending, setSending] = React.useState(false);

  const pinsRef = React.useRef(pins);
  pinsRef.current = pins;
  const nextNumberRef = React.useRef(1);
  const pageKeyRef = React.useRef(pageKey());
  const elementCacheRef = React.useRef(new Map<string, HTMLElement>());
  const persistTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const positionsRef = React.useRef(positions);
  positionsRef.current = positions;

  // --- persistence -------------------------------------------------------

  const persistSoon = React.useCallback(() => {
    if (persistTimerRef.current) clearTimeout(persistTimerRef.current);
    persistTimerRef.current = setTimeout(() => {
      persistTimerRef.current = null;
      void savePageComments(
        { pins: pinsRef.current, nextNumber: nextNumberRef.current },
        pageKeyRef.current,
      );
    }, PERSIST_DEBOUNCE_MS);
  }, []);

  const loadForCurrentPage = React.useCallback(async () => {
    const key = pageKey();
    pageKeyRef.current = key;
    const page = await loadPageComments(key);
    elementCacheRef.current.clear();
    nextNumberRef.current = page.nextNumber;
    setPins(page.pins);
    setActivePinId(null);
  }, []);

  React.useEffect(() => {
    void loadForCurrentPage();
    return () => {
      // Flush a pending debounced save on unmount so closing the panel
      // right after typing doesn't lose the last edit.
      if (persistTimerRef.current) {
        clearTimeout(persistTimerRef.current);
        persistTimerRef.current = null;
        void savePageComments(
          { pins: pinsRef.current, nextNumber: nextNumberRef.current },
          pageKeyRef.current,
        );
      }
    };
  }, [loadForCurrentPage]);

  // --- position tracking -------------------------------------------------

  const recompute = React.useCallback(() => {
    const next: Record<string, PinPosition> = {};
    for (const pin of pinsRef.current) {
      const el = resolveElement(pin, elementCacheRef.current);
      next[pin.id] = computePosition(pin, el);
    }
    if (!positionsEqual(positionsRef.current, next)) setPositions(next);
  }, []);

  // SPA URL watcher — always on (cheap string compare): pushState fires no
  // event a content script can see, and pins for the new route must load
  // even when the current route has none.
  React.useEffect(() => {
    const checkUrl = () => {
      if (pageKey() !== pageKeyRef.current) void loadForCurrentPage();
    };
    window.addEventListener("popstate", checkUrl);
    const interval = setInterval(checkUrl, 1000);
    return () => {
      window.removeEventListener("popstate", checkUrl);
      clearInterval(interval);
    };
  }, [loadForCurrentPage]);

  // Position tracking — only while pins exist. The MutationObserver in
  // particular fires on every page mutation; keeping it disconnected on
  // pin-free pages avoids paying that cost on busy SPAs.
  const hasPins = pins.length > 0;
  React.useEffect(() => {
    recompute();
    if (!hasPins) return;
    let rafId: number | null = null;
    const schedule = () => {
      if (rafId != null) return;
      rafId = requestAnimationFrame(() => {
        rafId = null;
        recompute();
      });
    };

    window.addEventListener("scroll", schedule, { capture: true, passive: true });
    window.addEventListener("resize", schedule);

    // DOM mutations: re-resolve selectors (throttled) — this is what re-binds
    // pins after a framework re-render replaces the anchor node. The element
    // cache is NOT flushed here: resolveElement already drops entries whose
    // node left the document, so connected anchors keep their cached lookup.
    let mutationTimer: ReturnType<typeof setTimeout> | null = null;
    const observer = new MutationObserver(() => {
      if (mutationTimer) return;
      mutationTimer = setTimeout(() => {
        mutationTimer = null;
        recompute();
      }, MUTATION_THROTTLE_MS);
    });
    observer.observe(document.body, { childList: true, subtree: true, attributes: false });

    return () => {
      window.removeEventListener("scroll", schedule, { capture: true } as EventListenerOptions);
      window.removeEventListener("resize", schedule);
      observer.disconnect();
      if (rafId != null) cancelAnimationFrame(rafId);
      if (mutationTimer) clearTimeout(mutationTimer);
    };
  }, [hasPins, recompute]);

  // Pins changed (add/delete) → positions for new pins.
  React.useEffect(() => {
    recompute();
  }, [pins, recompute]);

  // --- mutations ----------------------------------------------------------

  const placePin = React.useCallback(
    (el: HTMLElement, ev?: MouseEvent): CommentPin => {
      const rect = el.getBoundingClientRect();
      const cx = ev?.clientX ?? rect.left + rect.width / 2;
      const cy = ev?.clientY ?? rect.top + rect.height / 2;
      const xPct = rect.width > 0 ? Math.min(1, Math.max(0, (cx - rect.left) / rect.width)) : 0.5;
      const yPct = rect.height > 0 ? Math.min(1, Math.max(0, (cy - rect.top) / rect.height)) : 0.5;
      const pin: CommentPin = {
        id: newPinId(),
        number: nextNumberRef.current++,
        selector: buildSelector(el),
        anchor: { xPct, yPct },
        fallbackPoint: { x: cx + window.scrollX, y: cy + window.scrollY },
        text: "",
        resolved: false,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        tagName: el.tagName.toLowerCase(),
        classes: Array.from(el.classList),
        idAttr: el.id || null,
        textContent: (el.textContent ?? "").slice(0, 500),
        outerHTML: el.outerHTML.slice(0, 2000),
        framework: detectFramework(el),
      };
      elementCacheRef.current.set(pin.id, el);
      setPins((p) => [...p, pin]);
      setActivePinId(pin.id);
      persistSoon();
      return pin;
    },
    [persistSoon],
  );

  const updateText = React.useCallback(
    (id: string, text: string) => {
      setPins((p) =>
        p.map((pin) => (pin.id === id ? { ...pin, text, updatedAt: Date.now() } : pin)),
      );
      persistSoon();
    },
    [persistSoon],
  );

  const toggleResolved = React.useCallback(
    (id: string) => {
      setPins((p) =>
        p.map((pin) =>
          pin.id === id ? { ...pin, resolved: !pin.resolved, updatedAt: Date.now() } : pin,
        ),
      );
      persistSoon();
    },
    [persistSoon],
  );

  const deletePin = React.useCallback(
    (id: string) => {
      elementCacheRef.current.delete(id);
      setPins((p) => p.filter((pin) => pin.id !== id));
      setActivePinId((cur) => (cur === id ? null : cur));
      persistSoon();
    },
    [persistSoon],
  );

  /** Close the composer; a never-saved (empty-text) pin is dropped — the
   * single owner of the cancel semantics, shared by the composer's Cancel /
   * Esc and the panel-level Escape chain. */
  const activePinIdRef = React.useRef(activePinId);
  activePinIdRef.current = activePinId;
  const cancelActivePin = React.useCallback(() => {
    const cur = activePinIdRef.current;
    const pin = cur ? pinsRef.current.find((p) => p.id === cur) : undefined;
    if (cur && pin && !pin.text.trim()) {
      deletePin(cur); // also clears activePinId
    } else {
      setActivePinId(null);
    }
  }, [deletePin]);

  const clearPage = React.useCallback(() => {
    elementCacheRef.current.clear();
    nextNumberRef.current = 1;
    setPins([]);
    setActivePinId(null);
    persistSoon();
  }, [persistSoon]);

  // --- send to Claude ------------------------------------------------------

  const buildCommentPayload = React.useCallback((pin: CommentPin): BatchSendItem => {
    const el = resolveElement(pin, elementCacheRef.current);
    let boundingBox: { x: number; y: number; w: number; h: number };
    let pinMarker: BatchSendItem["pinMarker"];
    let selector = pin.selector;
    let outerHTML = pin.outerHTML;
    let textContent = pin.textContent;
    let classes = pin.classes;
    let idAttr = pin.idAttr;
    let framework = pin.framework;

    if (el) {
      const rect = el.getBoundingClientRect();
      // Pad the crop so Claude sees the element in context, not just its box.
      const x0 = Math.max(0, rect.left - SCREENSHOT_PAD);
      const y0 = Math.max(0, rect.top - SCREENSHOT_PAD);
      const x1 = Math.min(window.innerWidth, rect.right + SCREENSHOT_PAD);
      const y1 = Math.min(window.innerHeight, rect.bottom + SCREENSHOT_PAD);
      boundingBox = { x: x0, y: y0, w: Math.max(1, x1 - x0), h: Math.max(1, y1 - y0) };
      pinMarker = {
        vx: rect.left + pin.anchor.xPct * rect.width,
        vy: rect.top + pin.anchor.yPct * rect.height,
        number: pin.number,
      };
      // Prefer live context — the snapshot may be stale.
      selector = buildSelector(el);
      outerHTML = el.outerHTML.slice(0, 2000);
      textContent = (el.textContent ?? "").slice(0, 500);
      classes = Array.from(el.classList);
      idAttr = el.id || null;
      framework = detectFramework(el);
    } else {
      // Element gone: viewport-sized crop centered on the fallback point.
      const vx = pin.fallbackPoint.x - window.scrollX;
      const vy = pin.fallbackPoint.y - window.scrollY;
      const w = Math.min(window.innerWidth, 800);
      const h = Math.min(window.innerHeight, 600);
      boundingBox = {
        x: Math.max(0, Math.min(window.innerWidth - w, vx - w / 2)),
        y: Math.max(0, Math.min(window.innerHeight - h, vy - h / 2)),
        w,
        h,
      };
      if (vx >= 0 && vy >= 0 && vx <= window.innerWidth && vy <= window.innerHeight) {
        pinMarker = { vx, vy, number: pin.number };
      }
    }

    const payload: EnqueuePayload = {
      url: location.href,
      title: document.title,
      selector,
      tagName: pin.tagName,
      classes,
      idAttr,
      textContent,
      outerHTML,
      boundingBox,
      screenshotPng: null,
      framework,
      computedStyles: {},
      styleDelta: [],
      prompt: pin.text.trim(),
      kind: "comment",
      anchor: pin.anchor,
      commentIndex: pin.number,
    };
    return { payload, pinMarker };
  }, []);

  const sendAll = React.useCallback(async (): Promise<SendCommentsResult> => {
    const snapshot = pinsRef.current.filter((p) => !p.resolved);
    const withText = snapshot.filter((p) => p.text.trim().length > 0);
    const skippedEmpty = snapshot.length - withText.length;
    if (withText.length === 0) {
      return {
        ok: false,
        sent: 0,
        failed: 0,
        skippedEmpty,
        error: skippedEmpty > 0 ? "comments are empty — write some text first" : "no comments to send",
      };
    }
    const health = await checkDaemonHealth();
    if (!health.ok) {
      return {
        ok: false,
        sent: 0,
        failed: withText.length,
        skippedEmpty,
        error: "daemon offline — run `chrome-to-claude start`",
      };
    }
    setSending(true);
    try {
      const ordered = [...withText].sort((a, b) => a.number - b.number);
      const items = ordered.map(buildCommentPayload);
      const res = await sendBatchToDaemon(items);
      const sentPinIds = new Set(
        ordered.filter((_, i) => res.results[i]?.ok).map((p) => p.id),
      );
      if (sentPinIds.size > 0) {
        setPins((p) =>
          p.map((pin) =>
            sentPinIds.has(pin.id) ? { ...pin, resolved: true, updatedAt: Date.now() } : pin,
          ),
        );
        persistSoon();
      }
      return {
        ok: res.ok,
        sent: res.sent,
        failed: res.failed,
        skippedEmpty,
        error: res.ok ? undefined : res.error ?? "some comments failed to send",
      };
    } finally {
      setSending(false);
    }
  }, [buildCommentPayload, persistSoon]);

  const unresolvedCount = React.useMemo(
    () => pins.filter((p) => !p.resolved).length,
    [pins],
  );

  const scrollToPin = React.useCallback((id: string) => {
    const pin = pinsRef.current.find((p) => p.id === id);
    if (!pin) return;
    const el = resolveElement(pin, elementCacheRef.current);
    if (el) {
      el.scrollIntoView({ block: "center", behavior: "smooth" });
    } else {
      window.scrollTo({
        top: Math.max(0, pin.fallbackPoint.y - window.innerHeight / 2),
        behavior: "smooth",
      });
    }
  }, []);

  return {
    pins,
    positions,
    activePinId,
    setActivePinId,
    sending,
    unresolvedCount,
    placePin,
    updateText,
    toggleResolved,
    deletePin,
    cancelActivePin,
    clearPage,
    sendAll,
    scrollToPin,
  };
}

export type CommentsStore = ReturnType<typeof useComments>;
