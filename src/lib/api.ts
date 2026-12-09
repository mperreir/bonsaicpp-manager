import { invoke } from "@tauri-apps/api/core";
import i18n from "../i18n";

/// BCP-47 tag for number/date formatting matching the UI language.
export function numLocale(): string {
  return i18n.language?.startsWith("en") ? "en-US" : "fr-FR";
}

export interface BackendSource {
  owner: string;
  repo: string;
}

/// One entry of `llama-server --list-devices` (empty list = CPU only).
export interface GpuDevice {
  name: string;
  description: string;
  total_mib: number;
  free_mib: number;
}

export interface BackendStatus {
  installed: boolean;
  tag: string | null;
  flavor: string | null;
  server_exe: string | null;
  size_bytes: number | null;
  suggested_flavor: string;
  devices: GpuDevice[];
  source: BackendSource;
}

export interface InstalledBackend {
  source: BackendSource;
  tag: string;
  flavor: string;
  server_exe: string;
  size_bytes: number;
  is_default: boolean;
  devices: GpuDevice[];
}

export interface AssetInfo {
  name: string;
  size: number;
  download_url: string;
  flavor: string;
  /// Distinguishes several assets of one flavor (`gfx120X`, `12.4`); null when
  /// the flavor has a single asset.
  variant: string | null;
}

export interface ReleaseInfo {
  tag: string;
  name: string;
  published_at: string | null;
  assets: AssetInfo[];
}

export interface HelpOption {
  flag: string;
  aliases: string[];
  value_name: string | null;
  description: string;
  default: string | null;
  kind: { [k: string]: unknown } | string;
  section: string;
}

export interface HelpSchema {
  sections: string[];
  options: HelpOption[];
  raw_version: string | null;
  raw: string;
  parsed_at: string;
}

export interface GpuMemory {
  used_bytes: number;
  total_bytes: number;
  budget_bytes: number;
  adapter: string;
}

export interface AboutInfo {
  version: string;
  built_at: string;
}

/// What the Hugging Face repo says about a GGUF. `gguf` in the HF model
/// info is the header HF parsed server-side, so nothing here is guessed
/// locally — `efforts` is read from the model's own chat template.
export interface ModelMeta {
  repo: string;
  architecture: string | null;
  contextLength: number | null;
  bos: string | null;
  eos: string | null;
  license: string | null;
  baseModel: string[];
  pipelineTag: string | null;
  tags: string[];
  efforts: string[];
  /// Reasoning exists, levels or not: a template with only
  /// `enable_thinking` reasons without an effort scale.
  reasoning: boolean;
  tools: boolean;
  vision: boolean;
  fetchedAt: number;
}

export interface LocalModel {
  file: string;
  size_bytes: number;
  quant: string;
  meta: ModelMeta | null;
}

export interface RemoteFile {
  name: string;
  size: number | null;
  recommended: boolean;
  universal: boolean;
}

export interface ServerStatus {
  running: boolean;
  port: number | null;
  model: string | null;
  pid: number | null;
  uptime_secs: number | null;
  cmdline: string | null;
}

export interface SimplePreset {
  model_path: string;
  ctx: number;
  ngl: number;
  threads: number;
  host: string;
  port: number;
  reasoning_effort: string;
  /// Reasoning switch for a model whose template has no effort scale.
  /// null = send nothing.
  enable_thinking: boolean | null;
  /// Unload the model after this many idle seconds; -1 = never. Applies to
  /// a single-model server too, hence the preset rather than the routing
  /// config.
  sleep_idle_seconds: number;
  mmproj_path: string | null;
}

export interface PromptMetrics {
  prompt_tps: number | null;
  predicted_tps: number | null;
  requests_processing: number | null;
  requests_deferred: number | null;
  tokens_cache_used: number | null;
  raw_scrape_ok: boolean;
}

export interface SlotLive {
  id: number;
  phase: string;
  prompt_done: number;
  prompt_total: number;
  decoded: number;
  live_tps: number | null;
}

export interface Activity {
  router: boolean;
  models: ModelActivity[];
  selected_model: string | null;
  prefill_tps: number | null;
  decode_tps: number | null;
  avg_prefill_tps: number | null;
  avg_decode_tps: number | null;
  avg_prefill_polls: number;
  avg_decode_polls: number;
  cache_live: number | null;
  cache_session: number | null;
  cache_session_cached: number;
  cache_session_total: number;
  spec_accept: number | null;
  spec_accepted: number;
  spec_drafted: number;
  ttft_last: number | null;
  ttft_avg: number | null;
  ttft_n: number;
  active_slots: SlotLive[];
  ctx_used: number;
  ctx_max: number | null;
  requests_processing: number | null;
  requests_deferred: number | null;
  history: TimingSample[];
}

export interface ModelActivity {
  alias: string;
  status: string;
  active: boolean;
  prefill_tps: number | null;
  decode_tps: number | null;
  ctx_used: number;
  ctx_max: number | null;
}

export interface TimingSample {
  at: string;
  model: string | null;
  prompt_n: number | null;
  prompt_ms: number | null;
  prompt_tps: number | null;
  cache_n: number | null;
  cache_total_n: number | null;
  predicted_n: number | null;
  predicted_ms: number | null;
  predicted_tps: number | null;
  spec_drafted: number | null;
  spec_accepted: number | null;
}

/// One model known to the manager. Every downloaded GGUF has an entry:
/// `routed` decides whether it is published in the preset.
export interface RouterModel {
  alias: string;
  model_path: string;
  routed: boolean;
  /// Per-model overrides, `[key, value]` pairs (empty value = bare flag).
  overrides: [string, string][];
  load_on_startup: boolean;
}

export interface RouterConfig {
  models: RouterModel[];
  /// `[*]` section: defaults shared by every model.
  global: [string, string][];
  models_max: number;
  sleep_idle_seconds: number;
}

export type IniErrorKind = "unknownKey" | "routerControlled" | "presetOnly";

export interface IniError {
  scope: string;
  key: string;
  reason: IniErrorKind;
}

export const EMPTY_ROUTER: RouterConfig = {
  models: [],
  global: [],
  models_max: 4,
  sleep_idle_seconds: -1,
};

/// Suggested alias for a GGUF file: short, lowercase, no size/quant noise.
export function suggestAlias(file: string): string {
  const base = file.split(/[\\/]/).pop() ?? file;
  return (
    base
      .replace(/\.gguf$/i, "")
      .replace(/-?\d+(\.\d+)?\s*b\b/gi, "")   // 27B, 9B
      .replace(/[-_](pq|q)\d[\w.]*$/i, "")      // -PQ2_0, -Q8_0
      .replace(/[-_](mtp|abliterated|swift-cap|chat|it|instruct)$/i, "")
      .replace(/[-_]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .toLowerCase()
      .slice(0, 40) || "model"
  );
}

/// Normalize a hand-typed alias: the name is an INI section name and the
/// value clients send in `"model"`, so whitespace and the few characters
/// that would break either are folded to `-` rather than rejected.
export function sanitizeAlias(raw: string): string {
  return raw
    .trim()
    .replace(/\s+/g, "-")
    .replace(/[[\]\r\n]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
}

export function fmtSpec(drafted: number | null | undefined, accepted: number | null | undefined): string {
  if (drafted == null || accepted == null || drafted <= 0) return "—";
  return `${((accepted / drafted) * 100).toFixed(0)} %`;
}

export const DEFAULT_REPO = "prism-ml/Ternary-Bonsai-2-27B-gguf";

export const api = {
  detectGpu: () => invoke<string>("detect_gpu"),
  backendStatus: () => invoke<BackendStatus>("backend_status"),
  backendSource: () => invoke<BackendSource>("backend_source"),
  setBackendSource: (source: string) => invoke<BackendSource>("set_backend_source", { source }),
  listReleases: (source: string, limit = 5) => invoke<ReleaseInfo[]>("list_backend_releases", { source, limit }),
  installBackend: (source: BackendSource, tag: string, flavor: string, variant: string | null, downloadUrl: string) =>
    invoke<BackendStatus>("install_backend", { source, tag, flavor, variant, downloadUrl }),
  listInstalledBackends: () => invoke<InstalledBackend[]>("list_installed_backends"),
  setDefaultBackend: (source: BackendSource, tag: string, flavor: string) =>
    invoke<InstalledBackend[]>("set_default_backend", { source, tag, flavor }),
  deleteBackend: (source: BackendSource, tag: string, flavor: string) =>
    invoke<InstalledBackend[]>("delete_backend", { source, tag, flavor }),
  parseHelp: () => invoke<HelpSchema>("parse_server_help"),
  listLocalModels: () => invoke<LocalModel[]>("list_local_models"),
  /// One row per repo folder (the Models page); `listLocalModels` is raw.
  listModelGroups: () => invoke<LocalModel[]>("list_model_groups"),
  /// Router picker: the Models-page rows minus companion-only folders
  /// (mmproj, ngram) — a split model is offered once, under its first part.
  listRouterModels: () => invoke<LocalModel[]>("list_router_models"),
  modelMetaMap: () => invoke<Record<string, ModelMeta>>("model_meta_map"),
  fetchModelMeta: (path: string, repo: string, token?: string) =>
    invoke<ModelMeta>("fetch_model_meta", { path, repo, token: token ?? null }),
  listRemoteFiles: (repo: string, token?: string) =>
    invoke<RemoteFile[]>("list_remote_files", { repo, token: token ?? null }),
  downloadModel: (repo: string, filename: string, token?: string) =>
    invoke<string>("download_model_file", { repo, filename, token: token ?? null }),
  deleteModel: (path: string) => invoke<void>("delete_model_file", { path }),
  buildCmdline: (preset: SimplePreset, extraArgs: Record<string, string>, router: RouterConfig) =>
    invoke<string[]>("build_cmdline", { preset, extraArgs, router }),
  startServer: (preset: SimplePreset, extraArgs: Record<string, string>, router: RouterConfig) =>
    invoke<ServerStatus>("start_server", { preset, extraArgs, router }),
  routerConfig: () => invoke<RouterConfig>("router_config"),
  routerValidate: (config: RouterConfig) => invoke<IniError[]>("router_validate", { config }),
  setRouterConfig: (config: RouterConfig) => invoke<IniError[]>("set_router_config", { config }),
  reloadRouter: (port: number) => invoke<[string, string][]>("reload_router_models", { port }),
  /// `POST /models/load` — router mode: load a model now instead of
  /// waiting for the first API call that names it.
  loadModel: (port: number, model: string) => invoke<void>("load_model", { port, model }),
  /// `POST /models/unload` — free this model's VRAM, leave the others be.
  unloadModel: (port: number, model: string) => invoke<void>("unload_model", { port, model }),
  stopServer: () => invoke<ServerStatus>("stop_server"),
  serverStatus: () => invoke<ServerStatus>("server_status"),
  serverHealth: (port: number) => invoke<unknown>("server_health", { port }),
  serverLogTail: (lines = 200) => invoke<string>("server_log_tail", { lines }),
  scrapeMetrics: (port: number) => invoke<PromptMetrics>("scrape_metrics", { port }),
  pollActivity: (port: number) => invoke<Activity>("poll_activity", { port }),
  gpuMemory: () => invoke<GpuMemory>("gpu_memory"),
  aboutInfo: () => invoke<AboutInfo>("about_info"),
  recordTiming: (t: { prompt_n?: number | null; prompt_ms?: number | null; predicted_n?: number | null; predicted_ms?: number | null }) =>
    invoke<TimingSample>("record_timing", {
      promptN: t.prompt_n ?? null,
      promptMs: t.prompt_ms ?? null,
      predictedN: t.predicted_n ?? null,
      predictedMs: t.predicted_ms ?? null,
    }),
  sendTestPrompt: (port: number) => invoke<TimingSample>("send_test_prompt", { port }),
  setTrayTooltip: (text: string) => invoke<void>("set_tray_tooltip", { text }),
  getAutostart: () => invoke<boolean>("get_autostart"),
  setAutostart: (on: boolean) => invoke<boolean>("set_autostart", { on }),
  setAppLanguage: (lang: string) => invoke<string>("set_app_language", { lang }),
};

export function fmtBytes(n: number | null | undefined): string {
  if (n == null) return "—";
  if (n < 1024) return `${n} ${numLocale() === "en-US" ? "B" : "o"}`;
  const units = numLocale() === "en-US"
    ? ["B", "KB", "MB", "GB", "TB"]
    : ["o", "Ko", "Mo", "Go", "To"];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v >= 100 ? 0 : 1)} ${units[i]}`;
}

export function fmtTps(v: number | null | undefined): string {
  if (v == null || !isFinite(v)) return "—";
  return `${v.toFixed(1)} t/s`;
}

export function fmtPct(v: number | null | undefined): string {
  if (v == null || !isFinite(v)) return "—";
  return `${(v * 100).toFixed(1)} %`;
}

export function fmtPctRatio(cached: number | null | undefined, total: number | null | undefined): string {
  if (cached == null || total == null || total <= 0) return "—";
  return fmtPct(Math.min(1, Math.max(0, cached / total)));
}

export function fmtSecs(v: number | null | undefined): string {
  if (v == null || !isFinite(v)) return "—";
  return `${v.toFixed(2)} s`;
}

/// Effective host the server listens on: an expert `--host` override wins
/// over the simple preset (extra args are appended last on the cmdline).
export function serverHost(preset: SimplePreset, extraArgs: Record<string, string>): string {
  const override = extraArgs["--host"]?.trim();
  return override ? override : preset.host;
}
