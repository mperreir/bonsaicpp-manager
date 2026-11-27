/// `chat-template-kwargs` helpers.
///
/// Reasoning settings travel as chat-template kwargs, so they share one
/// INI line with whatever else the user put there (`enable_thinking`,
/// `reasoning_effort`, a model's own kwargs…). Reading or writing one knob
/// must therefore never clobber the others — hence this module, shared by
/// the Router tab's per-model rows and the Server tab's essential settings
/// (in router mode they write the same `[*]` defaults).

export type Pairs = [string, string][];

/** `reasoning_effort` / `enable_thinking` as read from the kwargs line. */
export function readReasoning(pairs: Pairs): { level: string; thinking: boolean | null; editable: boolean } {
  const raw = pairs.find(([k]) => k === "chat-template-kwargs")?.[1];
  if (raw === undefined) return { level: "", thinking: null, editable: true };
  try {
    const obj = JSON.parse(raw.trim() === "" ? "{}" : raw);
    if (typeof obj !== "object" || obj === null || Array.isArray(obj)) {
      return { level: "", thinking: null, editable: false };
    }
    const o = obj as Record<string, unknown>;
    return {
      level: typeof o.reasoning_effort === "string" ? o.reasoning_effort : "",
      thinking: typeof o.enable_thinking === "boolean" ? o.enable_thinking : null,
      editable: true,
    };
  } catch {
    return { level: "", thinking: null, editable: false };
  }
}

/**
 * Write one kwarg back, keeping the others. `null` removes the key, and the
 * line itself when nothing is left in it. Unparseable JSON is left
 * untouched rather than destroyed — the raw row still shows it.
 */
export function writeKwarg(pairs: Pairs, key: string, value: string | boolean | null): Pairs {
  const rest = pairs.filter(([k]) => k !== "chat-template-kwargs");
  const raw = pairs.find(([k]) => k === "chat-template-kwargs")?.[1] ?? "{}";
  let obj: Record<string, unknown>;
  try {
    const parsed = JSON.parse(raw.trim() === "" ? "{}" : raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return pairs;
    obj = parsed as Record<string, unknown>;
  } catch {
    return pairs;
  }
  if (value === null || value === "") delete obj[key];
  else obj[key] = value;
  return Object.keys(obj).length > 0
    ? [...rest, ["chat-template-kwargs", JSON.stringify(obj)]]
    : rest;
}
