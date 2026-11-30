/// How a `--help` option is typed and named, shared by every place a
/// parameter is displayed (the defined-parameters list, the catalogue modal).
///
/// `--help` writes a whole synopsis on one column-0 line and part of it is a
/// *value* list, not a name: `--spec-type none,draft-simple,…,ngram-cache`
/// spends 139 characters of which 8 are the flag. Rendered whole it widens
/// the name column until the value editor and the description are pushed out
/// of the dialog. The values are not lost by dropping them — they are the
/// `<select>` in the very next cell, and the search still matches them — so
/// the name keeps only what actually names the parameter.
import type { HelpOption } from "./api";

/// Past this a placeholder is a wall of text, not a hint.
const MAX_PLACEHOLDER = 24;
/// Past this a short alias is not short (`-ncmoed` fits, `--ncmoe-draft` does not).
const MAX_SHORT_ALIAS = 10;

export function kindOf(o: HelpOption | null | undefined): string {
  if (!o) return "text";
  if (typeof o.kind === "string") return o.kind;
  return Object.keys(o.kind)[0] ?? "text";
}

export function enumValues(o: HelpOption): string[] {
  if (typeof o.kind === "object" && o.kind && "enum" in o.kind) {
    return (o.kind as { enum: string[] }).enum;
  }
  return [];
}

/// llama.cpp's own vocabulary: `common_arg_utils::is_truthy` / `is_falsey`
/// (`common/arg.cpp`). A word outside it says nothing about the state.
const TRUTHY = ["true", "on", "enabled", "1"];
const FALSEY = ["false", "off", "disabled", "0"];

/// The state `--help` states for a boolean switch, or `null` when it states
/// none.
///
/// The **first state word** decides, because the default is a sentence:
/// `enabled if number of slots is auto` and `prefill enabled` are on,
/// `disabled` and `false` are off. `auto`, `-1`, `unused` or no default at
/// all answer nothing — and a guess would be worse than the three-state
/// control the editor shows then: `--escape` is on in the code and silent in
/// its `--help`, while `--perf` (off) *does* state `false`.
export function boolDefault(o: HelpOption | null | undefined): boolean | null {
  const d = o?.default;
  if (!d) return null;
  // Digits stay whole (`-1` is not `1`, `1.00` is not `1`).
  for (const w of d.toLowerCase().match(/[a-z]+|[-+]?\d+(?:\.\d+)?/g) ?? []) {
    if (TRUTHY.includes(w)) return true;
    if (FALSEY.includes(w)) return false;
  }
  return null;
}

/// The long negative spelling `--help` declares (`--no-jinja`), which is the
/// one llama.cpp maps to the argument's `args_neg`. Short forms (`-nr`,
/// `-nkvo`) are deliberately ignored: we always write the long one.
///
/// A *canonical* `--no-…` flag (`--no-host`) has no negative alias: there the
/// negative word is the action itself, not a way to turn it off.
export function negAlias(o: HelpOption | null | undefined): string | null {
  return (o?.aliases ?? []).find((a) => a.startsWith("--no-")) ?? null;
}

/// A stored switch read as a state. A flag is either present or written in
/// its negative form as the key: a bare argument stores `""`, and any word
/// outside the falsey list means "on" — a value we cannot read is still a
/// flag someone asked for.
export function boolOn(raw: string | undefined): boolean {
  return !FALSEY.includes((raw ?? "").trim().toLowerCase());
}

/// Drop the leading dashes, so a command-line flag and its ini key compare
/// equal (`--ctx-size` ⇄ `ctx-size`).
export function bareKey(key: string): string {
  return key.replace(/^-+/, "");
}

/// Is a stored key one of the option's **negative** forms? (`--no-jinja`,
/// `no-jinja`.)
export function isNegKey(o: HelpOption | null | undefined, key: string): boolean {
  if (!o) return false;
  const k = bareKey(key);
  return o.aliases.some((a) => a.startsWith("--no-") && bareKey(a) === k);
}

/// The catalogue entry a stored key names: the canonical flag, its ini
/// spelling, or any alias — `--no-jinja` is `--jinja` switched off, not an
/// unknown parameter. `null` = this `--help` does not know the key.
export function optionOfKey(options: HelpOption[], key: string): HelpOption | null {
  const k = bareKey(key);
  return (
    options.find(
      (o) => bareKey(o.flag) === k || o.aliases.some((a) => bareKey(a) === k),
    ) ?? null
  );
}

/**
 * A placeholder earns its place only when it names the *shape* of the value
 * (`N`, `TYPE`, `START END`, `<user>/<model>[:quant]`). It is dropped when
 * it enumerates the accepted values or is a pattern — a comma, an enum, or
 * sheer length all say "list", and the list is already the editor beside it.
 */
export function placeholderOf(o: HelpOption | null | undefined): string {
  const v = o?.value_name?.trim();
  if (!v) return "";
  if (v.includes(",")) return "";
  if (kindOf(o) === "enum") return "";
  return v.length <= MAX_PLACEHOLDER ? v : "";
}

/** `--ctx-size N`, or plain `--spec-type` when the placeholder is a list. */
export function paramName(o: HelpOption | null | undefined): string {
  if (!o) return "";
  const p = placeholderOf(o);
  return p ? `${o.flag} ${p}` : o.flag;
}

/**
 * Only the short forms (`-hfd`, `-ngld`): they are what one actually types,
 * and a row spelling out four long alternatives is as wide as the value list
 * used to be. Every alias remains searchable and is in the raw `--help` dump.
 */
export function aliasHint(o: HelpOption | null | undefined): string {
  const shorts = (o?.aliases ?? []).filter((a) => /^-[^-]/.test(a) && a.length <= MAX_SHORT_ALIAS);
  return shorts.length > 0 ? ` (${shorts.join(", ")})` : "";
}