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