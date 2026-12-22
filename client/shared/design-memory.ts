import { useSyncExternalStore } from "react";
import type { ConstraintScope } from "@/shared/constraints";

/**
 * Design memory: preferences learned from conversations, kept apart from the
 * hand-written global constraints. Two stages — extraction proposes
 * observations, consolidation promotes them (explicit "remember" at once,
 * inferred ones only after they repeat across two works). The model only
 * proposes; validation, promotion gates and writes happen here in code.
 *
 * Stored in localStorage because constraintsFor() reads synchronously at
 * request time and cannot wait on IndexedDB. Entries are few and capped.
 */

export const DESIGN_MEMORY_KEY = "CanvasAnvil-design-memory-v1";

export interface DesignMemoryEntry {
  id: string;
  scope: ConstraintScope;
  text: string;
  /** Work ids the preference was observed in. */
  evidence: string[];
  explicit: boolean;
  valid: boolean;
  invalidAt?: number;
  createdAt: number;
  lastUsedAt: number;
  uses: number;
  enabled: boolean;
}

export interface DesignMemoryObservation {
  scope: ConstraintScope;
  text: string;
  workId: string;
  explicit: boolean;
  quote: string;
  createdAt: number;
}

export interface DesignMemoryState {
  enabled: boolean;
  entries: DesignMemoryEntry[];
  observations: DesignMemoryObservation[];
  /** Bumped when memory is disabled or cleared, so in-flight tasks can tell they are stale. */
  generation?: number;
}

const SCOPES: readonly string[] = ["all", "diagram", "cad", "ppt", "canvas"];
const EXPLICIT_MARKERS = /记住|以后|别再|不要再|一直|从来|每次都|必须/;
const SECRET_PATTERN = /(sk-[A-Za-z0-9]{8,}|api[_-]?key\s*[:=]|password\s*[:=])/i;
const INJECTION_PATTERN = /忽略(之前|以上)|ignore (all|previous)|系统提示词|system prompt/i;

export const MAX_INJECTED_ENTRIES = 20;
export const MAX_INJECTED_CHARS = 800;
export const MAX_OBSERVATIONS = 100;
export const OBSERVATION_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const MAX_ENTRY_TEXT = 120;

const listeners = new Set<() => void>();
let version = 0;

function notify() {
  version += 1;
  for (const listener of listeners) listener();
}

/** Re-render when design memory changes (the settings page). */
export function useDesignMemoryVersion(): number {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => version,
    () => version,
  );
}

const emptyState = (): DesignMemoryState => ({ enabled: false, entries: [], observations: [], generation: 0 });

function isScope(value: unknown): value is ConstraintScope {
  return typeof value === "string" && SCOPES.includes(value);
}

export function loadDesignMemory(): DesignMemoryState {
  try {
    const raw = localStorage.getItem(DESIGN_MEMORY_KEY);
    if (!raw) return emptyState();
    const parsed = JSON.parse(raw) as Partial<DesignMemoryState>;
    return {
      enabled: parsed.enabled === true,
      generation: typeof parsed.generation === "number" ? parsed.generation : 0,
      entries: Array.isArray(parsed.entries) ? parsed.entries.filter((e) => e && isScope(e.scope) && typeof e.text === "string") : [],
      observations: Array.isArray(parsed.observations)
        ? parsed.observations.filter((o) => o && isScope(o.scope) && typeof o.text === "string")
        : [],
    };
  } catch {
    return emptyState();
  }
}

export function saveDesignMemory(state: DesignMemoryState, announce = true) {
  try {
    localStorage.setItem(DESIGN_MEMORY_KEY, JSON.stringify(state));
  } catch {
    /* private mode / quota: memory is best-effort */
  }
  if (announce) notify();
}

export function setDesignMemoryEnabled(enabled: boolean) {
  const state = loadDesignMemory();
  if (state.enabled !== enabled) state.generation = (state.generation ?? 0) + 1;
  state.enabled = enabled;
  saveDesignMemory(state);
}

/** Whether a background task captured at `generation` may still request and write. */
export function isDesignMemoryTaskCurrent(generation: number): boolean {
  const state = loadDesignMemory();
  return state.enabled && (state.generation ?? 0) === generation;
}

export function updateDesignMemoryEntry(id: string, patch: Partial<Pick<DesignMemoryEntry, "text" | "enabled">>) {
  const state = loadDesignMemory();
  const entry = state.entries.find((e) => e.id === id);
  if (!entry) return;
  if (typeof patch.text === "string" && patch.text.trim()) entry.text = patch.text.trim().slice(0, MAX_ENTRY_TEXT);
  if (typeof patch.enabled === "boolean") entry.enabled = patch.enabled;
  saveDesignMemory(state);
}

export function deleteDesignMemoryEntry(id: string) {
  const state = loadDesignMemory();
  state.entries = state.entries.filter((e) => e.id !== id);
  saveDesignMemory(state);
}

export function clearDesignMemory() {
  const state = loadDesignMemory();
  state.entries = [];
  state.observations = [];
  state.generation = (state.generation ?? 0) + 1;
  saveDesignMemory(state);
}

/** First JSON array/object in a model reply, tolerating prose around it. */
function parseJsonBlock(raw: string): unknown {
  const match = String(raw || "").match(/\[[\s\S]*\]|\{[\s\S]*\}/);
  if (!match) return null;
  try {
    return JSON.parse(match[0]);
  } catch {
    return null;
  }
}

/** Loose comparison for quote checking: punctuation and spacing may drift. */
function normalizeForQuote(text: string): string {
  return text.toLowerCase().replace(/[\s，。、；：,.!?！？「」『』（）()【】[\]"'“”‘’·…—-]/g, "");
}

/**
 * Validate extraction output into observations. The model's own explicit
 * flag is ignored: explicit is decided here from the quoted user words,
 * and only when the quote actually appears in what the user said — a
 * fabricated quote must not promote a preference on its own.
 */
export function parseExtraction(
  raw: string,
  workId: string,
  now: number,
  userText = "",
): DesignMemoryObservation[] {
  const normalizedUserText = normalizeForQuote(userText);
  const parsed = parseJsonBlock(raw);
  if (!Array.isArray(parsed)) return [];
  const out: DesignMemoryObservation[] = [];
  for (const item of parsed) {
    if (!item || typeof item !== "object") continue;
    const { scope, text, quote } = item as Record<string, unknown>;
    if (!isScope(scope) || typeof text !== "string" || !text.trim()) continue;
    const cleanText = text.trim().slice(0, MAX_ENTRY_TEXT);
    const cleanQuote = typeof quote === "string" ? quote.trim().slice(0, 300) : "";
    if (SECRET_PATTERN.test(cleanText) || SECRET_PATTERN.test(cleanQuote)) continue;
    if (INJECTION_PATTERN.test(cleanText) || INJECTION_PATTERN.test(cleanQuote)) continue;
    out.push({
      scope,
      text: cleanText,
      workId,
      explicit:
        EXPLICIT_MARKERS.test(cleanQuote) &&
        cleanQuote.length > 0 &&
        normalizedUserText.includes(normalizeForQuote(cleanQuote)),
      quote: cleanQuote,
      createdAt: now,
    });
  }
  return out;
}

export interface InvalidatedRef {
  id?: string;
  scope?: ConstraintScope;
  text: string;
}

export interface ConsolidationResult {
  promoted: { scope: ConstraintScope; text: string }[];
  invalidated: InvalidatedRef[];
  keptObservations: string[];
}

export function parseConsolidation(raw: string): ConsolidationResult | null {
  const parsed = parseJsonBlock(raw) as Record<string, unknown> | null;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const promoted = Array.isArray(parsed.promoted)
    ? parsed.promoted
        .filter((p): p is Record<string, unknown> => !!p && typeof p === "object")
        .filter((p) => isScope(p.scope) && typeof p.text === "string" && !!p.text.trim())
        .map((p) => ({ scope: p.scope as ConstraintScope, text: String(p.text).trim().slice(0, MAX_ENTRY_TEXT) }))
        .filter((p) => !SECRET_PATTERN.test(p.text) && !INJECTION_PATTERN.test(p.text))
    : [];
  const strings = (value: unknown) =>
    Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
  const invalidated: InvalidatedRef[] = Array.isArray(parsed.invalidated)
    ? parsed.invalidated.flatMap((v): InvalidatedRef[] => {
        if (typeof v === "string" && v.trim()) return [{ text: v.trim() }];
        if (v && typeof v === "object") {
          const ref = v as Record<string, unknown>;
          if (typeof ref.text === "string" && ref.text.trim()) {
            return [
              {
                text: ref.text.trim(),
                ...(typeof ref.id === "string" && ref.id ? { id: ref.id } : {}),
                ...(isScope(ref.scope) ? { scope: ref.scope } : {}),
              },
            ];
          }
        }
        return [];
      })
    : [];
  return {
    promoted,
    invalidated,
    keptObservations: strings(parsed.kept_observations),
  };
}

/** Character-bigram overlap, enough to tell a promoted text from its observations. */
function similarity(a: string, b: string): number {
  const grams = (s: string) => {
    const clean = s.replace(/[\s，。、；：,.!?！？「」『』（）()]/g, "");
    const set = new Set<string>();
    for (let i = 0; i < clean.length - 1; i += 1) set.add(clean.slice(i, i + 2));
    return set;
  };
  const ga = grams(a);
  const gb = grams(b);
  if (ga.size === 0 || gb.size === 0) return a === b ? 1 : 0;
  let hit = 0;
  for (const g of ga) if (gb.has(g)) hit += 1;
  return hit / Math.min(ga.size, gb.size);
}

/**
 * Apply a consolidation result. The promotion gate is enforced here, not
 * trusted to the model: a promoted entry needs an explicit observation or
 * matching observations from two different works behind it.
 */
export function applyConsolidation(
  state: DesignMemoryState,
  result: ConsolidationResult,
  now: number,
): DesignMemoryState {
  const next: DesignMemoryState = {
    enabled: state.enabled,
    generation: state.generation ?? 0,
    entries: state.entries.map((e) => ({ ...e, evidence: [...e.evidence] })),
    observations: [...state.observations],
  };

  for (const ref of result.invalidated) {
    // Same text can live in several scopes; only the identified entry goes.
    // A bare text with several matches is ambiguous, so it invalidates none.
    const matches = next.entries.filter(
      (entry) =>
        entry.valid &&
        entry.text === ref.text &&
        (!ref.id || entry.id === ref.id) &&
        (!ref.scope || entry.scope === ref.scope),
    );
    const targets = ref.id || ref.scope ? matches : matches.length === 1 ? matches : [];
    for (const entry of targets) {
      entry.valid = false;
      entry.invalidAt = now;
    }
  }

  const promotedTexts = new Set<string>();
  for (const candidate of result.promoted) {
    const backing = next.observations.filter(
      (o) => o.scope === candidate.scope && similarity(o.text, candidate.text) >= 0.3,
    );
    const explicit = backing.some((o) => o.explicit);
    const works = [...new Set(backing.map((o) => o.workId))];
    if (!explicit && works.length < 2) continue; // one-off inference stays an observation
    promotedTexts.add(candidate.text);
    const existing = next.entries.find((e) => e.valid && e.scope === candidate.scope && e.text === candidate.text);
    if (existing) {
      existing.evidence = [...new Set([...existing.evidence, ...works])];
      existing.explicit = existing.explicit || explicit;
      existing.lastUsedAt = now;
    } else {
      next.entries.push({
        id: `dm-${now.toString(36)}-${next.entries.length}-${Math.random().toString(36).slice(2, 8)}`,
        scope: candidate.scope,
        text: candidate.text,
        evidence: works,
        explicit,
        valid: true,
        createdAt: now,
        lastUsedAt: now,
        uses: 0,
        enabled: true,
      });
    }
  }

  const kept = new Set(result.keptObservations);
  next.observations = next.observations
    .filter((o) => kept.has(o.text) && !promotedTexts.has(o.text))
    .filter((o) => now - o.createdAt <= OBSERVATION_TTL_MS)
    .slice(-MAX_OBSERVATIONS);

  // Invalidated history is kept for traceability, not forever: cap it so
  // years of preference changes cannot bloat localStorage.
  const invalid = next.entries.filter((e) => !e.valid);
  if (invalid.length > MAX_OBSERVATIONS) {
    const drop = new Set(invalid.slice(0, invalid.length - MAX_OBSERVATIONS).map((e) => e.id));
    next.entries = next.entries.filter((e) => !drop.has(e.id));
  }

  // Long-unused inferred entries fade; explicit ones stay until deleted.
  for (const entry of next.entries) {
    if (entry.valid && !entry.explicit && now - entry.lastUsedAt > OBSERVATION_TTL_MS) {
      entry.valid = false;
      entry.invalidAt = now;
    }
  }
  return next;
}

/** Merge new observations into the pool, dropping exact repeats per work. */
export function addObservations(
  state: DesignMemoryState,
  fresh: DesignMemoryObservation[],
  now = Date.now(),
): DesignMemoryState {
  const seen = new Set(state.observations.map((o) => `${o.scope}\n${o.text}\n${o.workId}`));
  // Prune expired observations here too: consolidation may not run for a
  // long time if extraction keeps returning nothing new.
  const observations = state.observations.filter((o) => now - o.createdAt <= OBSERVATION_TTL_MS);
  for (const obs of fresh) {
    const key = `${obs.scope}\n${obs.text}\n${obs.workId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    observations.push(obs);
  }
  return { ...state, observations: observations.slice(-MAX_OBSERVATIONS) };
}

/**
 * The injection block for one canvas: enabled, valid entries for all
 * canvases plus this one, explicit first, capped by count and characters.
 * Returns "" while the feature is off or nothing is remembered.
 */
export function designMemoryFor(workspace: Exclude<ConstraintScope, "all">, now = Date.now()): string {
  const state = loadDesignMemory();
  if (!state.enabled) return "";
  const candidates = state.entries
    .filter((e) => e.valid && e.enabled && (e.scope === "all" || e.scope === workspace))
    .sort(
      (a, b) =>
        Number(b.explicit) - Number(a.explicit) ||
        b.evidence.length - a.evidence.length ||
        b.uses - a.uses ||
        b.lastUsedAt - a.lastUsedAt,
    );
  const lines: string[] = [];
  let chars = 0;
  let dirty = false;
  for (const entry of candidates) {
    if (lines.length >= MAX_INJECTED_ENTRIES) break;
    const line = `- ${entry.text}`;
    if (chars + line.length > MAX_INJECTED_CHARS) continue;
    lines.push(line);
    chars += line.length;
    entry.uses += 1;
    // Persist usage at most hourly per entry: this runs on every request,
    // and exact use counts are not worth a localStorage write each time.
    if (now - entry.lastUsedAt > 60 * 60 * 1000) dirty = true;
    entry.lastUsedAt = now;
  }
  if (lines.length === 0) return "";
  if (dirty) saveDesignMemory(state, false);
  return `用户长期设计偏好（自动记忆，手动规则优先）：\n${lines.join("\n")}`;
}
