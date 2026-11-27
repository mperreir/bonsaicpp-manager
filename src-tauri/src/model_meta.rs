//! Per-model metadata, cached from the Hugging Face API.
//!
//! HF parses the GGUF header on its side (the `gguf` field of the model
//! info), so the trained context, the architecture and the parameter count
//! come straight from the repo: no local GGUF parser, and the numbers are
//! the publisher's own.
//!
//! The chat template travels with it, and it is the only authority on which
//! reasoning efforts a model accepts — the CLI flag `--reasoning-effort`
//! and the template do not agree (`--reasoning-effort` takes six values,
//! Bonsai 2's template raises on anything but `xhigh`, `medium`, `low`).
//! So the list offered in the UI is read from the template instead of being
//! hardcoded, and per-model by construction (the template is per model).
//!
//! Cache: `<appdata>/config/model-meta.json`, keyed by absolute GGUF path.

use std::collections::BTreeMap;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use tauri::AppHandle;

use crate::locale::{lang_of, msg, Lang, Msg};
use crate::router::config_dir;

/// What the UI shows about one model. `Option` everywhere: a repo can
/// publish a GGUF without the fields we ask for.
///
/// `serde(default)` is load-bearing, not laziness: the cache is a file on
/// disk that outlives the binary. Without it, **adding one field silently
/// invalidates every entry written by the previous build** — every model
/// loses its metadata at once, with no error anywhere. Same for a field
/// removed by a later version.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ModelMeta {
    /// `owner/repo`, the source of everything below and the link target.
    pub repo: String,
    pub architecture: Option<String>,
    /// Trained context (`<arch>.context_length`), not the running one.
    pub context_length: Option<u64>,
    pub bos: Option<String>,
    pub eos: Option<String>,
    pub license: Option<String>,
    /// One or several: an intermediate quant repo lists its own parent too.
    pub base_model: Vec<String>,
    pub pipeline_tag: Option<String>,
    pub tags: Vec<String>,
    /// Reasoning efforts the chat template accepts, in the order it lists
    /// them (the first is its default). Empty when it states no list.
    pub efforts: Vec<String>,
    /// The template has a reasoning switch at all. A model can reason
    /// without offering levels: Bonsai 2 9B only has `enable_thinking`
    /// (on by default), no `reasoning_effort` anywhere.
    pub reasoning: bool,
    /// The template handles OpenAI tool calls.
    pub tools: bool,
    /// The template renders images — a projector GGUF is still required.
    pub vision: bool,
    pub fetched_at: u64,
}

impl ModelMeta {
    /// Did HF parse a GGUF out of this repo? A repo can answer 200 with an
    /// empty `gguf` block (a page without any GGUF), and caching that as if
    /// it were metadata would show an empty panel forever.
    pub fn has_gguf(&self) -> bool {
        self.architecture.is_some() || self.context_length.is_some()
    }
}

// ---------------------------------------------------------------------------
// Reading the chat template (pure, no network)
// ---------------------------------------------------------------------------

/// Efforts accepted by a Jinja chat template, in the order the template
/// lists them. The guard we look for is the one a template needs to reject
/// a bad value, e.g.
////
/// ```jinja
/// {%- if resolved_reasoning_effort not in ('xhigh', 'medium', 'low') %}
/// ```
///
/// Anything else (no mention of `effort`, no tuple) yields nothing: the
/// caller then offers free text rather than a list we cannot vouch for.
pub fn efforts_from_template(tpl: &str) -> Vec<String> {
    for line in tpl.lines() {
        let lower = line.to_ascii_lowercase();
        if !lower.contains("effort") {
            continue;
        }
        let Some(open) = lower.find("in (") else {
            continue;
        };
        let after = open + "in (".len();
        let Some(close) = lower[after..].find(')') else {
            continue;
        };
        let inner = &lower[after..after + close];
        let mut out: Vec<String> = Vec::new();
        for tok in inner.split(',') {
            let v = tok.trim().trim_matches(['\'', '"']).trim();
            let plausible = !v.is_empty()
                && v.chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
            if plausible && !out.iter().any(|e| e == v) {
                out.push(v.to_string());
            }
        }
        if !out.is_empty() {
            return out;
        }
    }
    Vec::new()
}

/// The template handles OpenAI tool calls. A signal, not a proof: a
/// tool-capable template always names `tools` (the input) or
/// `tool_calls` (the output it has to emit), a text-only one names neither.
pub fn template_has_tools(tpl: &str) -> bool {
    tpl.contains("tool_calls") || tpl.contains("tools")
}

/// The template can reason at all, levels or not. `enable_thinking` is the
/// switch a template uses when it has no effort scale; `<think>` is what it
/// emits. Bonsai 2 9B (dflash) has both and no `reasoning_effort` at all.
pub fn template_has_reasoning(tpl: &str) -> bool {
    tpl.contains("enable_thinking") || tpl.contains("<think>")
}

/// The template renders images or video. Detection only: llama.cpp still
/// needs a projector GGUF, which lives outside the model file.
pub fn template_has_vision(tpl: &str) -> bool {
    ["vision_start", "image_pad", "image_url", "video_start"]
        .iter()
        .any(|m| tpl.contains(m))
}

// ---------------------------------------------------------------------------
// Hugging Face (network)
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
struct HfGguf {
    architecture: Option<String>,
    context_length: Option<u64>,
    chat_template: Option<String>,
    bos_token: Option<String>,
    eos_token: Option<String>,
    // `total` is deliberately ignored: HF fills it with the size in bytes
    // of the one GGUF it parsed, not a parameter count. Reading it as one
    // would print "26.9 billion parameters" for a 25 GB file.
}

#[derive(Debug, Deserialize)]
struct HfCard {
    license: Option<serde_json::Value>,
    base_model: Option<serde_json::Value>,
    pipeline_tag: Option<String>,
}

#[derive(Debug, Deserialize)]
struct HfInfo {
    gguf: Option<HfGguf>,
    #[serde(rename = "cardData")]
    card_data: Option<HfCard>,
    tags: Option<Vec<String>>,
}

/// HF card fields are a string for one model, a list for several.
fn first_text(v: &serde_json::Value) -> Option<String> {
    match v {
        serde_json::Value::String(s) if !s.trim().is_empty() => Some(s.clone()),
        serde_json::Value::Array(a) => a.iter().find_map(first_text),
        _ => None,
    }
}

/// Same, but keeping every entry: a quantized repo lists its own parent
/// next to the real base model, and picking one silently would mislead.
fn text_list(v: &serde_json::Value) -> Vec<String> {
    match v {
        serde_json::Value::String(s) if !s.trim().is_empty() => vec![s.clone()],
        serde_json::Value::Array(a) => a.iter().filter_map(first_text).collect(),
        _ => Vec::new(),
    }
}

fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// `https://huggingface.co/api/models/<owner>/<repo>?expand[]=…`
///
/// Pure and tested: `Url::set_path` **replaces** the whole path, so the
/// `/api/models/` prefix has to be part of what we set. Losing it answers
/// the model *web page* — HTTP 200, HTML — which only surfaces later as
/// "error decoding response body".
fn info_url(repo: &str) -> Result<reqwest::Url, String> {
    let mut url = reqwest::Url::parse("https://huggingface.co/api/models/")
        .map_err(|e| format!("URL HF: {e}"))?;
    // Tolerate a pasted page URL, not only `owner/repo`: the info panel
    // strips it too, but a command line or a future caller may not.
    let trimmed = repo.trim();
    let trimmed = trimmed
        .strip_prefix("https://")
        .or_else(|| trimmed.strip_prefix("http://"))
        .unwrap_or(trimmed);
    let trimmed = match trimmed.find("huggingface.co/") {
        Some(i) => &trimmed[i + "huggingface.co/".len()..],
        None => trimmed,
    };
    let clean: Vec<&str> = trimmed
        .split('/')
        .map(|s| s.trim().trim_start_matches('?'))
        .filter(|s| !s.is_empty())
        .collect();
    let clean = clean.join("/");
    if clean.is_empty() {
        return Err(msg(Lang::Fr, Msg::RepoNoGguf(repo.to_string())));
    }
    url.set_path(&format!("/api/models/{clean}"));
    {
        let mut q = url.query_pairs_mut();
        q.append_pair("expand[]", "gguf");
        q.append_pair("expand[]", "cardData");
        // `tags` is not returned unless asked for: without this the field
        // would silently be empty on every repo.
        q.append_pair("expand[]", "tags");
    }
    Ok(url)
}

/// Ask HF for a repo's info, GGUF header included.
pub async fn fetch_meta(repo: &str, token: Option<String>) -> Result<ModelMeta, String> {
    let url = info_url(repo)?;
    // Kept for the error message: an HTML answer means we asked the wrong
    // endpoint, and that is invisible otherwise.
    let shown = url.to_string();
    let mut req = reqwest::Client::new().get(url);
    if let Some(t) = token.filter(|t| !t.trim().is_empty()) {
        req = req.bearer_auth(t);
    }
    let info: HfInfo = req
        .send()
        .await
        .map_err(|e| format!("API Hugging Face: {e}"))?
        .error_for_status()
        .map_err(|e| format!("API Hugging Face: {e}"))?
        .json()
        .await
        .map_err(|e| format!("JSON HF ({shown}): {e}"))?;

    let card = info.card_data.unwrap_or(HfCard {
        license: None,
        base_model: None,
        pipeline_tag: None,
    });
    let g = info.gguf.unwrap_or(HfGguf {
        architecture: None,
        context_length: None,
        chat_template: None,
        bos_token: None,
        eos_token: None,
    });
    let tpl = g.chat_template.unwrap_or_default();
    Ok(ModelMeta {
        repo: repo.trim().to_string(),
        architecture: g.architecture,
        context_length: g.context_length,
        bos: g.bos_token,
        eos: g.eos_token,
        license: card.license.as_ref().and_then(first_text),
        base_model: card.base_model.as_ref().map(text_list).unwrap_or_default(),
        pipeline_tag: card.pipeline_tag,
        tags: info.tags.unwrap_or_default(),
        efforts: efforts_from_template(&tpl),
        reasoning: template_has_reasoning(&tpl),
        tools: template_has_tools(&tpl),
        vision: template_has_vision(&tpl),
        fetched_at: now_secs(),
    })
}

// ---------------------------------------------------------------------------
// Cache: <appdata>/config/model-meta.json
// ---------------------------------------------------------------------------

fn meta_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(config_dir(app)?.join("model-meta.json"))
}

/// Read the cache, entry by entry.
///
/// Parsing the whole file at once and falling back to an empty map on
/// error loses **every** model's metadata because of one bad entry: a
/// hand-edited field, a file truncated by a crash mid-write, or an array
/// written as an object. A broken entry is dropped, the others survive.
fn read_cache(app: &AppHandle) -> BTreeMap<String, ModelMeta> {
    let Ok(p) = meta_path(app) else {
        return BTreeMap::new();
    };
    let Ok(text) = std::fs::read_to_string(p) else {
        return BTreeMap::new();
    };
    parse_cache(&text)
}

/// Pure half of `read_cache`, so the tolerance is tested.
fn parse_cache(text: &str) -> BTreeMap<String, ModelMeta> {
    let Ok(obj) = serde_json::from_str::<serde_json::Value>(text) else {
        return BTreeMap::new();
    };
    let Some(entries) = obj.as_object() else {
        return BTreeMap::new();
    };
    let mut out = BTreeMap::new();
    for (path, value) in entries {
        match serde_json::from_value::<ModelMeta>(value.clone()) {
            Ok(meta) => {
                out.insert(path.clone(), meta);
            }
            Err(e) => {
                eprintln!("model_meta: entry ignorée ({path}): {e}");
            }
        }
    }
    out
}

fn write_cache(app: &AppHandle, map: &BTreeMap<String, ModelMeta>) -> Result<(), String> {
    let p = meta_path(app)?;
    if let Some(dir) = p.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let json = serde_json::to_string_pretty(map).map_err(|e| e.to_string())?;
    std::fs::write(&p, json).map_err(|e| e.to_string())
}

/// Whole cache, keyed by GGUF path. Callers that walk many files (the local
/// listing) read it once instead of once per file.
pub fn all(app: &AppHandle) -> BTreeMap<String, ModelMeta> {
    read_cache(app)
}

/// Record what we learned about a GGUF (best effort: a cache write must
/// never fail a download).
pub fn put(app: &AppHandle, path: &str, meta: &ModelMeta) {
    let mut map = read_cache(app);
    map.insert(path.to_string(), meta.clone());
    let _ = write_cache(app, &map);
}

/// Drop a deleted model's entry so the cache cannot grow stale.
pub fn forget(app: &AppHandle, path: &str) {
    let mut map = read_cache(app);
    if map.remove(path).is_some() {
        let _ = write_cache(app, &map);
    }
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

/// Attach a Hugging Face repo to a local file and cache what it says about
/// it. Used by the info panel for models downloaded before the cache
/// existed, and by any file that did not come from this app.
#[tauri::command]
pub async fn fetch_model_meta(
    app: AppHandle,
    path: String,
    repo: String,
    token: Option<String>,
) -> Result<ModelMeta, String> {
    let meta = fetch_meta(&repo, token).await?;
    if !meta.has_gguf() {
        return Err(msg(lang_of(&app), Msg::RepoNoGguf(repo)));
    }
    put(&app, &path, &meta);
    Ok(meta)
}

/// Whole cache, keyed by GGUF path: the Router editor and the Server tab
/// need the efforts of a model they did not list themselves.
#[tauri::command]
pub fn model_meta_map(app: AppHandle) -> BTreeMap<String, ModelMeta> {
    read_cache(&app)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The real guard of Bonsai 2 (prism-ml/Ternary-Bonsai-2-27B-gguf).
    const BONSAI: &str = r#"{%- set reasoning_instructions = '' %}
{%- if enable_thinking is undefined or enable_thinking is true %}
    {%- set resolved_reasoning_effort = reasoning_effort|default('xhigh') %}
    {%- if resolved_reasoning_effort not in ('xhigh', 'medium', 'low') %}
      {{- raise_exception('Unexpected reasoning effort ' ~ reasoning_effort ~ '. Supported types are xhigh (default), medium, and low.') }}
    {%- endif %}
{%- endif %}
{%- if tools and tools is iterable and tools is not mapping %}
{%- if message.tool_calls and message.tool_calls is iterable and message.tool_calls is not mapping %}
{%- endif %}
{%- endif %}
{%- for tool in tools %}"#;

    #[test]
    fn efforts_read_from_the_guard_in_template_order() {
        assert_eq!(efforts_from_template(BONSAI), ["xhigh", "medium", "low"]);
    }

    #[test]
    fn default_declaration_is_not_a_list() {
        // `reasoning_effort|default('xhigh')` mentions effort but states no
        // accepted set: only the guard counts.
        assert!(efforts_from_template("{%- set e = reasoning_effort|default('xhigh') %}").is_empty());
    }

    #[test]
    fn plain_template_yields_nothing() {
        assert!(efforts_from_template("Hello {{ messages }}").is_empty());
        assert!(efforts_from_template("").is_empty());
    }

    #[test]
    fn double_quoted_guard_also_reads() {
        let tpl = r#"{% if effort not in ("low", "high") %}{% endif %}"#;
        assert_eq!(efforts_from_template(tpl), ["low", "high"]);
    }

    #[test]
    fn duplicates_collapse() {
        let tpl = "{% if effort not in ('low', 'low', 'high') %}";
        assert_eq!(efforts_from_template(tpl), ["low", "high"]);
    }

    #[test]
    fn tools_and_vision_read_from_the_template() {
        assert!(template_has_tools(BONSAI));
        assert!(!template_has_vision(BONSAI));
        let vision = "{% if 'image_url' in item %}<|vision_start|>{% endif %}";
        assert!(template_has_vision(vision));
        assert!(!template_has_tools(vision));
    }

    /// The real reasoning part of Bonsai 2 9B (prism-ml/Ternary-Bonsai-2-9B-gguf,
    /// arch `dflash`): reasoning exists, as a switch, with no levels.
    const NINE_B: &str = r#"{%- set reasoning_content = '' %}
{%- if message.reasoning_content is string %}
{%- set reasoning_content = message.reasoning_content %}
{%- if '</think>' in content %}
{%- set content = content.split('</think>')[-1].lstrip('\n') %}
{%- endif %}
{%- if enable_thinking is defined and enable_thinking is false %}
{{- '<think>\n\n</think>\n\n' }}
{%- else %}
{{- '<think>\n' }}
{%- endif %}"#;

    #[test]
    fn reasoning_without_levels_is_still_reasoning() {
        assert!(template_has_reasoning(NINE_B));
        // No scale to read: the template never names `reasoning_effort`.
        assert!(efforts_from_template(NINE_B).is_empty());
        assert!(template_has_reasoning(BONSAI));
        assert!(!template_has_reasoning("Hello {{ messages }}"));
    }

    #[test]
    fn first_text_handles_string_and_list() {
        use serde_json::json;
        assert_eq!(first_text(&json!("apache-2.0")), Some("apache-2.0".into()));
        assert_eq!(
            first_text(&json!(["a", "b"])),
            Some("a".to_string())
        );
        assert_eq!(first_text(&json!(null)), None);
        assert_eq!(first_text(&json!(7)), None);
    }

    #[test]
    fn text_list_keeps_every_base_model() {
        use serde_json::json;
        // A quant repo lists its own parent next to the real base model:
        // taking one would be arbitrary.
        assert_eq!(
            text_list(&json!(["BoldingBuilds/x-GGUF", "Qwen/Qwen3.8-27B"])),
            ["BoldingBuilds/x-GGUF", "Qwen/Qwen3.8-27B"]
        );
        assert_eq!(text_list(&json!("Qwen/Qwen3.5-9B")), ["Qwen/Qwen3.5-9B"]);
        assert!(text_list(&json!(null)).is_empty());
    }

    #[test]
    fn has_gguf_needs_the_parsed_header() {
        let mut m = ModelMeta::default();
        assert!(!m.has_gguf(), "tags alone are not a GGUF header");
        m.architecture = Some("qwen35".into());
        assert!(m.has_gguf());
    }

    /// Regression: `set_path` replaces the whole path, so dropping the
    /// `/api/models/` prefix answered the HTML model page with a 200 and
    /// surfaced as "error decoding response body".
    #[test]
    fn one_broken_entry_does_not_take_the_others_down() {
        // The real failure: PowerShell wrote an empty array as `{}`, serde
        // refused the whole file, and every model lost its metadata.
        let text = r#"{
            "a.gguf": { "repo": "o/a", "contextLength": 262144, "efforts": ["low"], "tags": [], "baseModel": [], "reasoning": true },
            "b.gguf": { "repo": "o/b", "efforts": {}, "tags": [], "baseModel": [], "reasoning": false }
        }"#;
        let m = parse_cache(text);
        assert_eq!(m.len(), 1, "only the valid entry survives");
        assert_eq!(m["a.gguf"].repo, "o/a");
        assert_eq!(m["a.gguf"].context_length, Some(262144));
    }

    #[test]
    fn cache_survives_garbage_and_empty_objects() {
        assert!(parse_cache("").is_empty());
        assert!(parse_cache("not json").is_empty());
        assert!(parse_cache("[]").is_empty(), "a JSON array is not a cache");
        assert!(parse_cache("{}").is_empty());
        let m = parse_cache(r#"{ "a.gguf": { "repo": "o/a" } }"#);
        assert_eq!(m["a.gguf"].tools, false, "defaults, not an error");
    }

    /// The cache file outlives the binary that wrote it: an entry from a
    /// build that did not know `reasoning` (or `vision`, added later) must
    /// still load, with defaults, instead of vanishing.
    #[test]
    fn an_entry_from_an_older_build_still_loads() {
        let text = r#"{
            "a.gguf": {
              "repo": "o/a", "architecture": "qwen35", "contextLength": 262144,
              "bos": "<|endoftext|>", "eos": "<|im_end|>", "license": "apache-2.0",
              "baseModel": ["Qwen/Qwen3.8-27B"], "pipelineTag": "text-generation",
              "tags": ["gguf"], "efforts": ["xhigh", "medium", "low"],
              "tools": true, "fetchedAt": 1792322888
            }
        }"#;
        let m = parse_cache(text);
        assert_eq!(m.len(), 1, "a missing field is not a broken entry");
        let a = &m["a.gguf"];
        assert_eq!(a.efforts, ["xhigh", "medium", "low"]);
        assert!(a.tools);
        assert!(!a.reasoning, "absent field falls back to the default");
        assert!(!a.vision);
        assert_eq!(a.fetched_at, 1792322888);
    }

    /// An entry the app never wrote, hand-edited into shape.
    #[test]
    fn unknown_fields_are_ignored() {
        let m = parse_cache(r#"{ "a.gguf": { "repo": "o/a", "quant": "PQ2_0" } }"#);
        assert_eq!(m["a.gguf"].repo, "o/a");
    }

    #[test]
    fn info_url_keeps_the_api_prefix() {
        let u = info_url("prism-ml/Ternary-Bonsai-2-9B-gguf").unwrap();
        assert_eq!(u.host_str(), Some("huggingface.co"));
        assert_eq!(u.path(), "/api/models/prism-ml/Ternary-Bonsai-2-9B-gguf");
    }

    #[test]
    fn info_url_asks_for_the_three_expands() {
        let q = info_url("o/r").unwrap().query().unwrap().to_string();
        assert!(q.contains("expand%5B%5D=gguf"), "{q}");
        assert!(q.contains("expand%5B%5D=cardData"), "{q}");
        // Without this one, `tags` comes back absent instead of empty.
        assert!(q.contains("expand%5B%5D=tags"), "{q}");
    }

    #[test]
    fn info_url_accepts_a_full_page_url_and_odd_input() {
        // A pasted page URL is the shape the info panel receives.
        assert_eq!(
            info_url("https://huggingface.co/hotdogs/x-y").unwrap().path(),
            "/api/models/hotdogs/x-y"
        );
        assert_eq!(info_url(" o/r ").unwrap().path(), "/api/models/o/r");
        assert!(info_url("").is_err());
        assert!(info_url("///").is_err());
    }
}
