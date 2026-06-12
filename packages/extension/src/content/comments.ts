import type { CommentAnchor, FrameworkInfo } from "@chrome-to-claude/shared";

/** A Figma-style feedback pin dropped on a page element. */
export type CommentPin = {
  id: string;
  /** Stable 1-based display number on this page. */
  number: number;
  selector: string;
  anchor: CommentAnchor;
  /** Document (page) coordinates at placement time — used to position the
   * pin when the selector no longer resolves after a page change. */
  fallbackPoint: { x: number; y: number };
  text: string;
  resolved: boolean;
  createdAt: number;
  updatedAt: number;
  // Element context snapshot at placement time, so the comment can still be
  // sent to Claude even if the element has since disappeared.
  tagName: string;
  classes: string[];
  idAttr: string | null;
  textContent: string;
  outerHTML: string;
  framework: FrameworkInfo;
};

export type PageComments = {
  pins: CommentPin[];
  nextNumber: number;
};

const STORAGE_KEY = "chrome-to-claude:comments:v1";
const MAX_PINS_PER_PAGE = 100;
const MAX_PAGES = 50;

type StoreShape = {
  byPage: Record<string, PageComments>;
};

/** Pins are keyed by origin + path + query (hash dropped — fragment
 * navigation shouldn't orphan pins). */
export function pageKey(url = location.href): string {
  try {
    const u = new URL(url);
    return u.origin + u.pathname + u.search;
  } catch {
    return url;
  }
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function validatePin(raw: unknown): CommentPin | null {
  if (!raw || typeof raw !== "object") return null;
  const p = raw as Record<string, unknown>;
  if (typeof p.id !== "string" || !p.id) return null;
  if (!isFiniteNumber(p.number)) return null;
  if (typeof p.selector !== "string") return null;
  const anchor = p.anchor as Record<string, unknown> | undefined;
  if (!anchor || !isFiniteNumber(anchor.xPct) || !isFiniteNumber(anchor.yPct)) return null;
  const fb = p.fallbackPoint as Record<string, unknown> | undefined;
  if (!fb || !isFiniteNumber(fb.x) || !isFiniteNumber(fb.y)) return null;
  if (typeof p.text !== "string") return null;
  const fw = p.framework as FrameworkInfo | undefined;
  return {
    id: p.id,
    number: p.number,
    selector: p.selector,
    anchor: { xPct: anchor.xPct, yPct: anchor.yPct },
    fallbackPoint: { x: fb.x, y: fb.y },
    text: p.text,
    resolved: p.resolved === true,
    createdAt: isFiniteNumber(p.createdAt) ? p.createdAt : Date.now(),
    updatedAt: isFiniteNumber(p.updatedAt) ? p.updatedAt : Date.now(),
    tagName: typeof p.tagName === "string" ? p.tagName : "div",
    classes: Array.isArray(p.classes) ? p.classes.filter((c): c is string => typeof c === "string") : [],
    idAttr: typeof p.idAttr === "string" ? p.idAttr : null,
    textContent: typeof p.textContent === "string" ? p.textContent : "",
    outerHTML: typeof p.outerHTML === "string" ? p.outerHTML : "",
    framework: fw && typeof fw === "object" && typeof fw.type === "string" ? fw : { type: "none" },
  };
}

function validateStore(raw: unknown): StoreShape {
  const out: StoreShape = { byPage: {} };
  if (!raw || typeof raw !== "object") return out;
  const byPage = (raw as Record<string, unknown>).byPage;
  if (!byPage || typeof byPage !== "object") return out;
  for (const [key, val] of Object.entries(byPage as Record<string, unknown>)) {
    if (!val || typeof val !== "object") continue;
    const page = val as Record<string, unknown>;
    const pins = Array.isArray(page.pins)
      ? page.pins.map(validatePin).filter((p): p is CommentPin => p !== null)
      : [];
    const maxNum = pins.reduce((m, p) => Math.max(m, p.number), 0);
    out.byPage[key] = {
      pins: pins.slice(0, MAX_PINS_PER_PAGE),
      nextNumber: isFiniteNumber(page.nextNumber)
        ? Math.max(page.nextNumber, maxNum + 1)
        : maxNum + 1,
    };
  }
  return out;
}

async function readStore(): Promise<StoreShape> {
  try {
    const obj = await chrome.storage.local.get(STORAGE_KEY);
    return validateStore(obj[STORAGE_KEY]);
  } catch {
    return { byPage: {} };
  }
}

async function writeStore(s: StoreShape): Promise<void> {
  try {
    await chrome.storage.local.set({ [STORAGE_KEY]: s });
  } catch (err) {
    console.debug("[chrome-to-claude] failed to persist comments:", err);
  }
}

export async function loadPageComments(key = pageKey()): Promise<PageComments> {
  const s = await readStore();
  return s.byPage[key] ?? { pins: [], nextNumber: 1 };
}

export async function savePageComments(page: PageComments, key = pageKey()): Promise<void> {
  const s = await readStore();
  if (page.pins.length === 0) {
    delete s.byPage[key];
  } else {
    // Truncate snapshots defensively so many pages × many pins stay well
    // under the chrome.storage.local quota.
    s.byPage[key] = {
      nextNumber: page.nextNumber,
      pins: page.pins.slice(0, MAX_PINS_PER_PAGE).map((p) => ({
        ...p,
        textContent: p.textContent.slice(0, 500),
        outerHTML: p.outerHTML.slice(0, 2000),
      })),
    };
  }
  // Evict the oldest pages once over the cap. Timestamps are precomputed so
  // the sort comparator doesn't rescan every page's pin list (O(n log n)
  // instead of O(n² · pins)).
  const keys = Object.keys(s.byPage);
  if (keys.length > MAX_PAGES) {
    const lastTouched = new Map(
      keys.map((k) => [k, Math.max(0, ...s.byPage[k].pins.map((p) => p.updatedAt))]),
    );
    const oldestFirst = keys.sort((a, b) => lastTouched.get(a)! - lastTouched.get(b)!);
    for (const k of oldestFirst.slice(0, keys.length - MAX_PAGES)) {
      delete s.byPage[k];
    }
  }
  await writeStore(s);
}

export function newPinId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return Math.random().toString(36).slice(2) + Date.now().toString(36);
}
