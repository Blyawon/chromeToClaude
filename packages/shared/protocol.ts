export const DAEMON_PORT = 47823;
export const DAEMON_HOST = "127.0.0.1";
export const DAEMON_BASE_URL = `http://${DAEMON_HOST}:${DAEMON_PORT}`;

export const TOKEN_STORAGE_KEY = "chrome-to-claude:token";

export type StyleDeltaEntry = {
  property: string;
  oldValue: string;
  newValue: string;
  important: boolean;
};

export type StyleDelta = StyleDeltaEntry[];

export type FrameworkInfo =
  | {
      type: "react" | "vue" | "svelte";
      componentName?: string;
      sourceFile?: string;
      sourceLine?: number;
      sourceColumn?: number;
      props?: Record<string, unknown>;
    }
  | { type: "none" };

export type SelectionStatus = "pending" | "delivered" | "applied" | "cancelled";

export type SelectionKind = "selection" | "comment";

/** Where a comment pin sits inside its element, as fractions of the
 * element's box (0 = left/top edge, 1 = right/bottom edge). */
export type CommentAnchor = { xPct: number; yPct: number };

export type Selection = {
  id: string;
  createdAt: number;
  url: string;
  title: string;
  selector: string;
  tagName: string;
  classes: string[];
  idAttr: string | null;
  textContent: string;
  outerHTML: string;
  boundingBox: { x: number; y: number; w: number; h: number };
  screenshotPng: string | null;
  framework: FrameworkInfo;
  computedStyles: Record<string, string>;
  styleDelta: StyleDelta;
  prompt: string;
  status: SelectionStatus;
  /** "comment" = a Figma-style feedback pin; "selection" (or absent, for
   * rows written by older clients) = a style/prompt selection. */
  kind?: SelectionKind;
  anchor?: CommentAnchor | null;
  /** 1-based pin number shown on the page when the comment was placed. */
  commentIndex?: number | null;
};

export type SelectionSummary = {
  id: string;
  createdAt: number;
  url: string;
  title: string;
  prompt: string;
  componentName?: string;
  sourceFile?: string;
  status: SelectionStatus;
  kind?: SelectionKind;
  commentIndex?: number | null;
};

export type EnqueuePayload = Omit<Selection, "id" | "createdAt" | "status">;

export type HealthResponse = {
  ok: true;
  version: string;
  queueSize: number;
};

export type PairResponse = {
  token: string;
};

// Chrome extension IDs are 32 lowercase a-p characters.
const EXTENSION_ORIGIN_RE = /^chrome-extension:\/\/[a-p]{32}\/?$/;

export function isValidExtensionOrigin(origin: string | null | undefined): boolean {
  if (!origin) return false;
  return EXTENSION_ORIGIN_RE.test(origin);
}

// RFC 4122 UUID (any version). randomUUID() in Node/browsers produces v4.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isValidSelectionId(id: string | null | undefined): boolean {
  if (!id) return false;
  return UUID_RE.test(id);
}

export interface ValidateResult {
  ok: boolean;
  error?: string;
}

function isString(v: unknown): v is string {
  return typeof v === "string";
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

// Per-field upper bounds. The extension truncates client-side (500 / 2000
// chars etc.), but the daemon can't trust that — these caps reject oversized
// payloads early with a precise reason instead of relying solely on the
// 20 MB body limit.
const MAX_FIELD_LEN: Record<string, number> = {
  url: 8_192,
  title: 2_048,
  selector: 4_096,
  tagName: 128,
  textContent: 4_096,
  outerHTML: 16_384,
  prompt: 32_768,
};
const MAX_CLASSES = 100;
const MAX_CLASS_LEN = 512;
const MAX_COMPUTED_STYLE_ENTRIES = 500;
const MAX_COMPUTED_STYLE_VALUE_LEN = 8_192;
const MAX_STYLE_DELTA_ENTRIES = 500;

export function validateEnqueuePayload(raw: unknown): ValidateResult {
  if (!raw || typeof raw !== "object") return { ok: false, error: "payload not an object" };
  const p = raw as Record<string, unknown>;

  const requiredStrings: Array<keyof EnqueuePayload> = [
    "url",
    "title",
    "selector",
    "tagName",
    "textContent",
    "outerHTML",
    "prompt",
  ];
  for (const k of requiredStrings) {
    const v = p[k as string];
    if (!isString(v)) return { ok: false, error: `${String(k)} must be string` };
    const cap = MAX_FIELD_LEN[k as string];
    if (cap && v.length > cap) return { ok: false, error: `${String(k)} too long (max ${cap})` };
  }

  if (!Array.isArray(p.classes) || !p.classes.every(isString)) {
    return { ok: false, error: "classes must be string[]" };
  }
  if (p.classes.length > MAX_CLASSES) {
    return { ok: false, error: `classes too long (max ${MAX_CLASSES})` };
  }
  if ((p.classes as string[]).some((c) => c.length > MAX_CLASS_LEN)) {
    return { ok: false, error: "class name too long" };
  }

  if (p.idAttr !== null && !isString(p.idAttr)) {
    return { ok: false, error: "idAttr must be string | null" };
  }

  const bb = p.boundingBox as Record<string, unknown> | undefined;
  if (
    !bb ||
    typeof bb !== "object" ||
    !isFiniteNumber(bb.x) ||
    !isFiniteNumber(bb.y) ||
    !isFiniteNumber(bb.w) ||
    !isFiniteNumber(bb.h)
  ) {
    return { ok: false, error: "boundingBox must be {x,y,w,h} of finite numbers" };
  }

  if (p.screenshotPng !== null && !isString(p.screenshotPng)) {
    return { ok: false, error: "screenshotPng must be string | null" };
  }

  const fw = p.framework as Record<string, unknown> | undefined;
  if (!fw || typeof fw !== "object" || !isString(fw.type)) {
    return { ok: false, error: "framework missing" };
  }
  if (!["react", "vue", "svelte", "none"].includes(fw.type)) {
    return { ok: false, error: `framework.type invalid: ${fw.type}` };
  }

  if (!p.computedStyles || typeof p.computedStyles !== "object") {
    return { ok: false, error: "computedStyles must be object" };
  }
  const styleEntries = Object.entries(p.computedStyles);
  if (styleEntries.length > MAX_COMPUTED_STYLE_ENTRIES) {
    return { ok: false, error: `computedStyles too large (max ${MAX_COMPUTED_STYLE_ENTRIES})` };
  }
  for (const [k, v] of styleEntries) {
    if (!isString(v)) return { ok: false, error: `computedStyles.${k} not string` };
    if (v.length > MAX_COMPUTED_STYLE_VALUE_LEN) {
      return { ok: false, error: `computedStyles.${k} too long` };
    }
  }

  if (!Array.isArray(p.styleDelta)) return { ok: false, error: "styleDelta must be array" };
  if (p.styleDelta.length > MAX_STYLE_DELTA_ENTRIES) {
    return { ok: false, error: `styleDelta too long (max ${MAX_STYLE_DELTA_ENTRIES})` };
  }
  for (let i = 0; i < p.styleDelta.length; i++) {
    const e = p.styleDelta[i] as Record<string, unknown>;
    if (
      !e ||
      !isString(e.property) ||
      !isString(e.oldValue) ||
      !isString(e.newValue) ||
      typeof e.important !== "boolean"
    ) {
      return { ok: false, error: `styleDelta[${i}] malformed` };
    }
  }

  // Optional comment fields (added in v0.2; absent payloads remain valid).
  if (p.kind !== undefined && p.kind !== "selection" && p.kind !== "comment") {
    return { ok: false, error: `kind invalid: ${String(p.kind)}` };
  }
  if (p.anchor !== undefined && p.anchor !== null) {
    const a = p.anchor as Record<string, unknown>;
    if (typeof a !== "object" || !isFiniteNumber(a.xPct) || !isFiniteNumber(a.yPct)) {
      return { ok: false, error: "anchor must be {xPct,yPct} of finite numbers" };
    }
    if (a.xPct < 0 || a.xPct > 1 || a.yPct < 0 || a.yPct > 1) {
      return { ok: false, error: "anchor fractions must be within [0,1]" };
    }
  }
  if (
    p.commentIndex !== undefined &&
    p.commentIndex !== null &&
    !isFiniteNumber(p.commentIndex)
  ) {
    return { ok: false, error: "commentIndex must be a number" };
  }
  if (p.kind === "comment" && !(p.prompt as string).trim()) {
    return { ok: false, error: "comment must have non-empty prompt text" };
  }

  return { ok: true };
}
