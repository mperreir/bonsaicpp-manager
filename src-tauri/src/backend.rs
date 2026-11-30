//! Installation and status of the llama.cpp backend.
//!
//! Strategy: download prebuilt binaries from GitHub Releases, never build
//! from source. The source repo is configurable (any GitHub repo publishing
//! compatible Windows release assets); default is `ggml-org/llama.cpp`.
//! Layout: `<app_data>/bin/<owner>__<repo>/<tag>/<flavor>/llama-server.exe`

use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use tauri::{AppHandle, Emitter, State};

use crate::locale::{lang_of, msg, Msg};
use crate::state::{backend_root, ServerState};

pub const DEFAULT_OWNER: &str = "ggml-org";
pub const DEFAULT_REPO: &str = "llama.cpp";
pub const LEGACY_OWNER: &str = "PrismML-Eng";
pub const LEGACY_REPO: &str = "llama.cpp";

/// CREATE_NO_WINDOW: never flash a console from the release (windows-subsystem)
/// build while spawning probe executables.
#[cfg(windows)]
const NO_WINDOW: u32 = 0x08000000;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct BackendSource {
    pub owner: String,
    pub repo: String,
}

impl Default for BackendSource {
    fn default() -> Self {
        Self {
            owner: DEFAULT_OWNER.to_string(),
            repo: DEFAULT_REPO.to_string(),
        }
    }
}

impl BackendSource {
    pub fn slug(&self) -> String {
        format!("{}__{}", sanitize_component(&self.owner), sanitize_component(&self.repo))
    }
}

/// One entry of `llama-server --list-devices`.
///
/// The list is the only honest answer to "will this binary use the GPU?": a
/// backend DLL that fails to load (missing dependency, absent driver) still
/// leaves a working `llama-server.exe` that runs on the CPU, printing nothing
/// at startup. Measured on b12867: the official ROCm build answers "(none)"
/// while the Vulkan build of the same tag lists the card.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct GpuDevice {
    pub name: String,
    pub description: String,
    pub total_mib: u64,
    pub free_mib: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BackendStatus {
    pub installed: bool,
    pub tag: Option<String>,
    pub flavor: Option<String>,
    pub server_exe: Option<String>,
    pub size_bytes: Option<u64>,
    pub suggested_flavor: String,
    pub devices: Vec<GpuDevice>,
    pub source: BackendSource,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InstalledBackend {
    pub source: BackendSource,
    pub tag: String,
    pub flavor: String,
    pub server_exe: String,
    pub size_bytes: u64,
    pub is_default: bool,
    pub devices: Vec<GpuDevice>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReleaseInfo {
    pub tag: String,
    pub name: String,
    pub published_at: Option<String>,
    pub assets: Vec<AssetInfo>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AssetInfo {
    pub name: String,
    pub size: u64,
    pub download_url: String,
    pub flavor: String,
    /// Distinguishes several assets that share a flavor in one release
    /// (`gfx120x`, `gfx103x`, `12.4`…). `None` when the flavor has a single
    /// asset. It becomes part of the install directory, so a release that
    /// ships one build per GPU arch keeps them side by side instead of
    /// silently installing whichever zip GitHub lists first.
    pub variant: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
struct GhRelease {
    tag_name: String,
    name: Option<String>,
    published_at: Option<String>,
    assets: Vec<GhAsset>,
}

#[derive(Debug, Clone, Deserialize)]
struct GhAsset {
    name: String,
    size: u64,
    browser_download_url: String,
}

/// Guess the flavor from the asset name (x64 Windows full binaries only).
///
/// Excluded: non-zip archives, non-Windows builds, ARM64 builds (this app
/// ships an x64 installer), CUDA runtime-only `cudart-*` zips (no
/// `llama-server.exe` inside — installing one leaves a backend dir without
/// a binary), and unsupported flavors (SYCL, xcframework… → None).
pub fn classify_asset(name: &str) -> Option<String> {
    let lower = name.to_lowercase();
    if !lower.ends_with(".zip") {
        return None;
    }
    if !(lower.contains("win") || lower.contains("windows")) {
        return None;
    }
    // x64-only app: never pick an ARM64 binary.
    if lower.contains("arm64") || lower.contains("aarch64") {
        return None;
    }
    // Runtime DLLs only, not a runnable backend.
    if lower.starts_with("cudart-") || lower.contains("/cudart-") {
        return None;
    }
    if lower.contains("cuda") {
        Some("cuda".to_string())
    } else if lower.contains("vulkan") {
        Some("vulkan".to_string())
    } else if lower.contains("hip") || lower.contains("rocm") || lower.contains("radeon") {
        Some("hip".to_string())
    } else if lower.contains("cpu") {
        Some("cpu".to_string())
    } else {
        None
    }
}

/// The distinguishing token of one asset, when a flavor has several.
///
/// ROCm builds are published per GPU architecture (`…gfx103X…`, `…gfx120X…`);
/// CUDA builds can differ by runtime version (`…cuda-12.4…`). Everything else
/// falls back to the archive stem, so two assets never share a directory.
fn variant_from_name(name: &str, flavor: &str) -> Option<String> {
    // ASCII lowercase keeps byte offsets valid for slicing `name` below
    // (asset names are ASCII; `to_lowercase` could change lengths).
    let lower = name.to_ascii_lowercase();
    if let Some(i) = lower.find("gfx") {
        let token: String = name[i..].chars().take_while(|c| c.is_ascii_alphanumeric()).collect();
        if token.len() > 3 {
            return Some(token);
        }
    }
    if flavor == "cuda" {
        if let Some(i) = lower.find("cuda-") {
            let token: String = name[i + 5..]
                .chars()
                .take_while(|c| c.is_ascii_digit() || *c == '.')
                .collect();
            if !token.is_empty() {
                return Some(token);
            }
        }
    }
    None
}

/// Give every asset of an over-subscribed flavor its own variant.
///
/// `lemonade-sdk/llamacpp-rocm` publishes one Windows ROCm zip per GPU arch:
/// all classified `hip`, so a UI keyed on flavor alone installed whichever one
/// GitHub listed first (gfx103X on an RX 9060 XT, which needs gfx120X). The
/// variant becomes part of the install directory (`hip-gfx120x`), so builds
/// coexist and the UI can list them. A flavor with a single asset keeps
/// `None` and its plain directory — no `-x64` noise on existing sources.
pub fn assign_variants(assets: &mut [AssetInfo]) {
    let mut counts: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    for a in assets.iter() {
        *counts.entry(a.flavor.clone()).or_insert(0) += 1;
    }
    let mut used: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    for a in assets.iter_mut() {
        if counts.get(&a.flavor).copied().unwrap_or(0) < 2 {
            a.variant = None;
            continue;
        }
        let name = a.name.clone();
        let stem = name.rsplit(|c| c == '/' || c == '\\').next().unwrap_or(&name);
        let stem = if stem.len() > 4
            && stem.is_char_boundary(stem.len() - 4)
            && stem[stem.len() - 4..].eq_ignore_ascii_case(".zip")
        {
            &stem[..stem.len() - 4]
        } else {
            stem
        };
        let mut variant = variant_from_name(&name, &a.flavor)
            .unwrap_or_else(|| sanitize_component(stem));
        if variant.len() > 48 {
            variant.truncate(48);
        }
        // Two assets can yield the same token (say, a re-upload): keep both
        // installable instead of letting one overwrite the other's directory.
        let n = used.entry(format!("{}/{}", a.flavor, variant)).or_insert(0);
        *n += 1;
        if *n > 1 {
            variant = format!("{variant}-{}", *n);
        }
        a.variant = Some(variant);
    }
}

/// Natural (human) ordering for release tags: digit runs compare as numbers,
/// other chunks lexicographically. Fixes lexicographic misordering
/// (`b99` > `b100` as plain strings) for tags like `prism-b10770-…`.
fn compare_tags(a: &str, b: &str) -> std::cmp::Ordering {
    fn chunks(s: &str) -> Vec<&str> {
        let b = s.as_bytes();
        let mut out = vec![];
        let mut i = 0;
        while i < b.len() {
            let digit = b[i].is_ascii_digit();
            let mut j = i + 1;
            while j < b.len() && b[j].is_ascii_digit() == digit {
                j += 1;
            }
            out.push(&s[i..j]);
            i = j;
        }
        out
    }
    let (ca, cb) = (chunks(a), chunks(b));
    for (x, y) in ca.iter().zip(cb.iter()) {
        let ord = match (x.parse::<u64>(), y.parse::<u64>()) {
            (Ok(nx), Ok(ny)) => nx.cmp(&ny),
            _ => x.cmp(y),
        };
        if ord != std::cmp::Ordering::Equal {
            return ord;
        }
    }
    ca.len().cmp(&cb.len())
}

/// Parse `llama-server --list-devices` output:
///
/// ```text
/// Available devices:
///   Vulkan0: AMD Radeon RX 9060 XT (16304 MiB, 15419 MiB free)
///   (none)
/// ```
///
/// Header lines (`Available devices:`) carry a space in their "name" and are
/// skipped; `(none)` yields an empty list.
pub fn parse_devices(out: &str) -> Vec<GpuDevice> {
    fn leading_u64(s: &str) -> u64 {
        let digits: String = s.trim().chars().take_while(|c| c.is_ascii_digit()).collect();
        digits.parse().unwrap_or(0)
    }
    let mut devices = vec![];
    for line in out.lines() {
        let line = line.trim();
        if line.is_empty() || line.eq_ignore_ascii_case("(none)") {
            continue;
        }
        let Some((name, rest)) = line.split_once(':') else { continue };
        let name = name.trim();
        // "ROCm0", "Vulkan0", "CUDA0"… A header such as "Available devices:"
        // has spaces, and `ends_with(':')` already dropped it.
        if name.is_empty() || name.contains(' ') {
            continue;
        }
        let rest = rest.trim();
        let (description, nums) = match rest.find('(') {
            Some(i) => (rest[..i].trim(), Some(&rest[i + 1..])),
            None => (rest, None),
        };
        let (mut total_mib, mut free_mib) = (0u64, 0u64);
        if let Some(nums) = nums {
            let inside = nums.trim_end_matches(')');
            let mut parts = inside.split(',');
            total_mib = leading_u64(parts.next().unwrap_or(""));
            free_mib = leading_u64(parts.next().unwrap_or(""));
        }
        devices.push(GpuDevice {
            name: name.to_string(),
            description: description.to_string(),
            total_mib,
            free_mib,
        });
    }
    devices
}

/// Ask an installed binary which compute devices it can actually use.
///
/// Runs `llama-server --list-devices` (fast: it loads the backend DLLs and
/// stops before any model). An empty list means CPU-only — the UI says so
/// instead of letting the user discover it by watching an empty VRAM graph.
pub async fn probe_devices(exe: &std::path::Path) -> Vec<GpuDevice> {
    let mut cmd = tokio::process::Command::new(exe);
    #[cfg(windows)]
    cmd.creation_flags(NO_WINDOW);
    // The loader resolves backend DLLs next to the exe; the helper DLLs of a
    // backend live there too, so run from its directory.
    if let Some(dir) = exe.parent() {
        cmd.current_dir(dir);
    }
    cmd.arg("--list-devices");
    let Ok(Ok(out)) = tokio::time::timeout(std::time::Duration::from_secs(20), cmd.output()).await else {
        return vec![];
    };
    let mut text = String::from_utf8_lossy(&out.stdout).to_string();
    text.push_str(&String::from_utf8_lossy(&out.stderr));
    parse_devices(&text)
}

/// The flavor a fresh install should default to.
///
/// `detect_gpu` answers which vendor the machine has, not which build can use
/// it. The official `ggml-org/llama.cpp` Windows ROCm asset ships only
/// `ggml-hip.dll` plus the ROCm runtime (`amdhip64_7`, `rocm_kpack`,
/// `amd_comgr`); `ggml-hip.dll` imports `hipblas.dll`, which only a full ROCm
/// SDK provides — the Adrenalin driver does not. Without it the backend
/// silently fails to load and everything runs on the CPU. Measured on b12867
/// with an RX 9060 XT: the HIP install lists no device at all, the Vulkan
/// build of the same tag lists the card (16 GB). Forks that bundle rocBLAS
/// (PrismML-Eng) keep HIP.
pub fn suggested_flavor(gpu: &str, source: &BackendSource) -> String {
    let official = source.owner.eq_ignore_ascii_case(DEFAULT_OWNER) && source.repo.eq_ignore_ascii_case(DEFAULT_REPO);
    if gpu == "hip" && official {
        return "vulkan".to_string();
    }
    gpu.to_string()
}

/// GPU detection: nvidia-smi -> cuda, otherwise video card names (WMI):
/// AMD/Radeon -> hip, Intel Arc -> vulkan, otherwise cpu.
#[tauri::command]
pub async fn detect_gpu() -> Result<String, String> {
    // CREATE_NO_WINDOW: avoid flashing a console window from the release
    // (windows-subsystem) build when probing helper executables.
    // (tokio::process::Command exposes creation_flags() directly on Windows.)
    let mut probe_cmd = tokio::process::Command::new("nvidia-smi");
    #[cfg(windows)]
    probe_cmd.creation_flags(NO_WINDOW);
    let probe = probe_cmd.arg("-L").output().await;
    match probe {
        Ok(out) if out.status.success() && !out.stdout.is_empty() => {
            return Ok("cuda".to_string())
        }
        _ => {}
    }
    // No NVIDIA: list the cards (covers AMD without rocm-smi,
    // nonexistent on Windows, and Intel iGPUs with no specific driver).
    let wmi = tokio::time::timeout(
        std::time::Duration::from_secs(15),
        {
            let mut c = tokio::process::Command::new("powershell");
            #[cfg(windows)]
            c.creation_flags(NO_WINDOW);
            c.args([
                "-NoProfile",
                "-ExecutionPolicy",
                "Bypass",
                "-Command",
                "Get-CimInstance Win32_VideoController | Select-Object -ExpandProperty Name",
            ])
            .output()
        },
    )
    .await;
    if let Ok(Ok(out)) = wmi {
        let names = String::from_utf8_lossy(&out.stdout).to_lowercase();
        if names.contains("amd") || names.contains("radeon") {
            return Ok("hip".to_string());
        }
        if names.contains("nvidia") || names.contains("geforce") || names.contains("quadro") {
            return Ok("cuda".to_string());
        }
        if names.contains("arc") {
            return Ok("vulkan".to_string());
        }
    }
    Ok("cpu".to_string())
}

fn dir_size(path: &PathBuf) -> u64 {
    let mut total = 0u64;
    if let Ok(entries) = std::fs::read_dir(path) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_file() {
                total += entry.metadata().map(|m| m.len()).unwrap_or(0);
            } else if p.is_dir() {
                total += dir_size(&p);
            }
        }
    }
    total
}

/// File persisting the user's default backend.
const DEFAULT_FILE: &str = "default.txt";
/// File persisting the selected backend source (GitHub owner/repo).
const SOURCE_FILE: &str = "source.json";

fn sanitize_component(s: &str) -> String {
    let mut out: String = s
        .trim()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.' { c } else { '_' })
        .collect();
    if out.is_empty() {
        out.push_str("unknown");
    }
    out
}

pub fn parse_source(input: &str) -> Result<BackendSource, String> {
    let raw = input.trim();
    let raw = raw.strip_prefix("https://github.com/").or_else(|| raw.strip_prefix("http://github.com/")).unwrap_or(raw);
    let raw = raw.trim_matches('/');
    let (owner, repo) = raw.split_once('/').ok_or_else(|| "format attendu: owner/repo".to_string())?;
    let owner = owner.trim();
    let repo = repo.trim().trim_end_matches(".git");
    if owner.is_empty() || repo.is_empty() || repo.contains('/') {
        return Err("format attendu: owner/repo".to_string());
    }
    if !owner.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
        || !repo.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.')
    {
        return Err("owner/repo invalide".to_string());
    }
    Ok(BackendSource { owner: owner.to_string(), repo: repo.to_string() })
}

pub fn read_source(root: &PathBuf) -> BackendSource {
    let p = root.join(SOURCE_FILE);
    std::fs::read_to_string(p)
        .ok()
        .and_then(|t| serde_json::from_str::<BackendSource>(&t).ok())
        .filter(|s| !s.owner.trim().is_empty() && !s.repo.trim().is_empty())
        .unwrap_or_default()
}

fn write_source(root: &PathBuf, source: &BackendSource) -> Result<(), String> {
    std::fs::create_dir_all(root).map_err(|e| e.to_string())?;
    let json = serde_json::to_string_pretty(source).map_err(|e| e.to_string())?;
    std::fs::write(root.join(SOURCE_FILE), json).map_err(|e| e.to_string())
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct DefaultBackendRef {
    source: BackendSource,
    tag: String,
    flavor: String,
}

fn read_default(root: &PathBuf) -> Option<DefaultBackendRef> {
    let text = std::fs::read_to_string(root.join(DEFAULT_FILE)).ok()?;
    let t = text.trim();
    // New format: owner/repo/tag/flavor
    let parts: Vec<&str> = t.split('/').collect();
    if parts.len() == 4 {
        let source = BackendSource { owner: parts[0].trim().to_string(), repo: parts[1].trim().to_string() };
        let tag = parts[2].trim().to_string();
        let flavor = parts[3].trim().to_string();
        if !source.owner.is_empty() && !source.repo.is_empty() && !tag.is_empty() && !flavor.is_empty() {
            return Some(DefaultBackendRef { source, tag, flavor });
        }
    }
    // Legacy format: tag/flavor (assumed PrismML-Eng/llama.cpp)
    if parts.len() == 2 {
        let tag = parts[0].trim().to_string();
        let flavor = parts[1].trim().to_string();
        if !tag.is_empty() && !flavor.is_empty() {
            return Some(DefaultBackendRef {
                source: BackendSource { owner: LEGACY_OWNER.to_string(), repo: LEGACY_REPO.to_string() },
                tag,
                flavor,
            });
        }
    }
    None
}

fn write_default(root: &PathBuf, source: &BackendSource, tag: &str, flavor: &str) -> Result<(), String> {
    std::fs::create_dir_all(root).map_err(|e| e.to_string())?;
    std::fs::write(
        root.join(DEFAULT_FILE),
        format!("{}/{}/{tag}/{flavor}", source.owner, source.repo),
    )
    .map_err(|e| e.to_string())
}

fn exe_in_dir(dir: &PathBuf) -> Option<PathBuf> {
    let exe = dir.join("llama-server.exe");
    let exe2 = dir.join("bin").join("llama-server.exe");
    if exe.is_file() { Some(exe) } else if exe2.is_file() { Some(exe2) } else { None }
}

fn is_source_dir_name(name: &str) -> bool {
    name.contains("__")
}

/// All installed binaries (newest tag first within source grouping is not global; we sort by tag desc).
pub fn list_all_installed(root: &PathBuf) -> Vec<(BackendSource, String, String, PathBuf)> {
    let mut candidates: Vec<(BackendSource, String, String, PathBuf)> = vec![];
    let Ok(entries) = std::fs::read_dir(root) else { return candidates; };
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        if name == "cache" {
            continue;
        }
        if is_source_dir_name(&name) {
            let (owner, repo) = name.split_once("__").unwrap_or((&name, "unknown"));
            let source = BackendSource { owner: owner.to_string(), repo: repo.to_string() };
            if let Ok(tags) = std::fs::read_dir(&path) {
                for tag_entry in tags.flatten() {
                    if !tag_entry.path().is_dir() { continue; }
                    let tag = tag_entry.file_name().to_string_lossy().to_string();
                    if let Ok(flavors) = std::fs::read_dir(tag_entry.path()) {
                        for fl in flavors.flatten() {
                            if !fl.path().is_dir() { continue; }
                            let flavor = fl.file_name().to_string_lossy().to_string();
                            if let Some(exe) = exe_in_dir(&fl.path()) {
                                candidates.push((source.clone(), tag.clone(), flavor, exe));
                            }
                        }
                    }
                }
            }
        } else {
            // Legacy layout: <root>/<tag>/<flavor>/llama-server.exe
            let tag = name;
            if let Ok(flavors) = std::fs::read_dir(&path) {
                for fl in flavors.flatten() {
                    if !fl.path().is_dir() { continue; }
                    let flavor = fl.file_name().to_string_lossy().to_string();
                    if let Some(exe) = exe_in_dir(&fl.path()) {
                        candidates.push((BackendSource { owner: LEGACY_OWNER.to_string(), repo: LEGACY_REPO.to_string() }, tag.clone(), flavor, exe));
                    }
                }
            }
        }
    }
    candidates.sort_by(|a, b| compare_tags(&b.2, &a.2).then_with(|| a.0.owner.cmp(&b.0.owner)).then_with(|| a.0.repo.cmp(&b.0.repo)));
    candidates
}

/// Find the installed binary: the persisted default if still present,
/// otherwise the newest for the selected source, otherwise newest overall.
pub fn find_installed(root: &PathBuf) -> Option<(BackendSource, String, String, PathBuf)> {
    let all = list_all_installed(root);
    if all.is_empty() {
        return None;
    }
    if let Some(def) = read_default(root) {
        if let Some(hit) = all
            .iter()
            .find(|(s, t, f, _)| *s == def.source && *t == def.tag && *f == def.flavor)
            .cloned()
        {
            return Some(hit);
        }
    }
    let source = read_source(root);
    if let Some(hit) = all.iter().find(|(s, _, _, _)| *s == source).cloned() {
        return Some(hit);
    }
    all.into_iter().next()
}

/// All installed backends with sizes, default first-flagged.
///
/// Each binary is probed (`--list-devices`) so the UI can show whether it can
/// use a GPU. Probes run concurrently: one spawn per backend, ~0.3 s each.
#[tauri::command]
pub async fn list_installed_backends(app: AppHandle) -> Result<Vec<InstalledBackend>, String> {
    let root = backend_root(&app)?;
    let all = list_all_installed(&root);
    let def = find_installed(&root);
    let probes = futures_util::future::join_all(all.iter().map(|(_, _, _, exe)| probe_devices(exe))).await;
    Ok(all
        .into_iter()
        .zip(probes)
        .map(|((source, tag, flavor, exe), devices)| {
            let is_default = def
                .as_ref()
                .map(|(s, t, f, _)| *s == source && *t == tag && *f == flavor)
                .unwrap_or(false);
            let size = dir_size(&exe.parent().unwrap().to_path_buf());
            InstalledBackend {
                source,
                tag,
                flavor,
                server_exe: exe.to_string_lossy().to_string(),
                size_bytes: size,
                is_default,
                devices,
            }
        })
        .collect())
}

/// Set the default backend (must be installed).
#[tauri::command]
pub async fn set_default_backend(
    app: AppHandle,
    source: BackendSource,
    tag: String,
    flavor: String,
) -> Result<Vec<InstalledBackend>, String> {
    let root = backend_root(&app)?;
    let ok = list_all_installed(&root)
        .iter()
        .any(|(s, t, f, _)| *s == source && *t == tag && *f == flavor);
    if !ok {
        return Err(msg(lang_of(&app), Msg::BackendTagNotInstalled { tag, flavor }));
    }
    write_default(&root, &source, &tag, &flavor)?;
    write_source(&root, &source)?;
    // The router validates against `--help`: the new binary may know options
    // the old one did not (and vice versa).
    crate::help_parser::invalidate_schema_cache();
    list_installed_backends(app).await
}

/// Delete an installed backend. Refused while the server runs
/// (stop it first — deleting the running binary is never safe).
#[tauri::command]
pub async fn delete_backend(
    app: AppHandle,
    state: State<'_, ServerState>,
    source: BackendSource,
    tag: String,
    flavor: String,
) -> Result<Vec<InstalledBackend>, String> {
    if crate::server_cmd::is_server_running(&state).await {
        return Err(msg(lang_of(&app), Msg::ServerRunningStopFirst));
    }
    let root = backend_root(&app)?;
    let source_dir = root.join(source.slug());
    let dir = if source_dir.is_dir() {
        source_dir.join(&tag).join(&flavor)
    } else {
        // Legacy layout
        root.join(&tag).join(&flavor)
    };
    if !dir.is_dir() {
        return Err(msg(lang_of(&app), Msg::BackendNotFound { tag, flavor }));
    }
    // Safety: only delete inside our own bin dir.
    if !dir.starts_with(&root) {
        return Err(msg(lang_of(&app), Msg::BackendPathOutside));
    }
    std::fs::remove_dir_all(&dir).map_err(|e| e.to_string())?;
    // Prune empty parent dirs up to root.
    let mut cur = dir.parent();
    while let Some(d) = cur {
        if d == root { break; }
        let empty = std::fs::read_dir(d).map(|mut it| it.next().is_none()).unwrap_or(false);
        if !empty { break; }
        let _ = std::fs::remove_dir(d);
        cur = d.parent();
    }
    if read_default(&root).map(|d| d.source == source && d.tag == tag && d.flavor == flavor).unwrap_or(false) {
        let _ = std::fs::remove_file(root.join(DEFAULT_FILE));
    }
    list_installed_backends(app).await
}

#[tauri::command]
pub async fn backend_status(app: AppHandle) -> Result<BackendStatus, String> {
    let root = backend_root(&app)?;
    let source = read_source(&root);
    let suggested = suggested_flavor(&detect_gpu().await.unwrap_or_else(|_| "cpu".to_string()), &source);
    match find_installed(&root) {
        Some((src, tag, flavor, exe)) => {
            let size = dir_size(&exe.parent().unwrap().to_path_buf());
            let devices = probe_devices(&exe).await;
            Ok(BackendStatus {
                installed: true,
                tag: Some(tag),
                flavor: Some(flavor),
                server_exe: Some(exe.to_string_lossy().to_string()),
                size_bytes: Some(size),
                suggested_flavor: suggested,
                devices,
                source: src,
            })
        }
        None => Ok(BackendStatus {
            installed: false,
            tag: None,
            flavor: None,
            server_exe: None,
            size_bytes: None,
            suggested_flavor: suggested,
            devices: vec![],
            source,
        }),
    }
}

#[tauri::command]
pub async fn backend_source(app: AppHandle) -> Result<BackendSource, String> {
    let root = backend_root(&app)?;
    Ok(read_source(&root))
}

#[tauri::command]
pub async fn set_backend_source(app: AppHandle, source: String) -> Result<BackendSource, String> {
    let root = backend_root(&app)?;
    let parsed = parse_source(&source).map_err(|e| msg(lang_of(&app), Msg::BackendSourceInvalid(e)))?;
    write_source(&root, &parsed)?;
    Ok(parsed)
}

#[tauri::command]
pub async fn list_backend_releases(app: AppHandle, source: Option<String>, limit: Option<u8>) -> Result<Vec<ReleaseInfo>, String> {
    let lang = lang_of(&app);
    let limit = limit.unwrap_or(5).min(10);
    let root = backend_root(&app)?;
    let src = match source {
        Some(s) if !s.trim().is_empty() => parse_source(&s).map_err(|e| msg(lang, Msg::BackendSourceInvalid(e)))?,
        _ => read_source(&root),
    };
    let url = format!(
        "https://api.github.com/repos/{}/{}/releases?per_page={}",
        src.owner, src.repo, limit
    );
    let client = reqwest::Client::builder()
        .user_agent("bonsaicpp-manager/0.1")
        .build()
        .map_err(|e| e.to_string())?;
    let resp = client
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("GitHub API: {e}"))?;
    if !resp.status().is_success() {
        // Repo without releases or inaccessible: treat as empty, UI shows message.
        if resp.status().as_u16() == 404 {
            return Ok(vec![]);
        }
        return Err(msg(lang, Msg::GithubStatus(resp.status().to_string())));
    }
    let releases: Vec<GhRelease> = resp.json().await.map_err(|e| format!("JSON GitHub: {e}"))?;
    Ok(releases
        .into_iter()
        .map(|r| {
            let mut assets: Vec<AssetInfo> = r
                .assets
                .into_iter()
                .filter_map(|a| {
                    classify_asset(&a.name).map(|flavor| AssetInfo {
                        name: a.name,
                        size: a.size,
                        download_url: a.browser_download_url,
                        flavor,
                        variant: None,
                    })
                })
                .collect();
            assign_variants(&mut assets);
            ReleaseInfo {
                tag: r.tag_name,
                name: r.name.unwrap_or_default(),
                published_at: r.published_at,
                assets,
            }
        })
        .filter(|r: &ReleaseInfo| !r.assets.is_empty())
        .collect())
}

#[derive(Debug, Clone, Serialize)]
struct InstallProgress {
    stage: String,
    downloaded: u64,
    total: Option<u64>,
}

/// Download a release asset and unzip it into <bin>/<source>/<tag>/<flavor>/.
/// Emit `backend-install-progress` events to the frontend.
/// If a server runs, it is stopped first (never overwrite a running binary).
/// The new backend becomes the default.
#[tauri::command]
pub async fn install_backend(
    app: AppHandle,
    state: State<'_, ServerState>,
    source: BackendSource,
    tag: String,
    flavor: String,
    variant: Option<String>,
    download_url: String,
) -> Result<BackendStatus, String> {
    use futures_util::StreamExt;

    if crate::server_cmd::is_server_running(&state).await {
        crate::server_cmd::stop_server_impl(&app, &state).await?;
    }

    // `flavor` is the user-facing kind (hip, vulkan…); `variant` distinguishes
    // several assets of the same kind (gfx120X, cuda 12.4). Only a
    // discriminated flavor folds the variant into its directory name.
    let dir_flavor = match variant.as_deref().map(str::trim).filter(|v| !v.is_empty()) {
        Some(v) => format!("{flavor}-{}", sanitize_component(v)),
        None => flavor.clone(),
    };

    let root = backend_root(&app)?;
    write_source(&root, &source)?;
    let dest_dir = root.join(source.slug()).join(&tag).join(&dir_flavor);
    std::fs::create_dir_all(&dest_dir).map_err(|e| e.to_string())?;
    let zip_path = dest_dir.join("backend.zip");

    let client = reqwest::Client::builder()
        .user_agent("bonsaicpp-manager/0.1")
        .build()
        .map_err(|e| e.to_string())?;
    let resp = client
        .get(&download_url)
        .send()
        .await
        .map_err(|e| msg(lang_of(&app), Msg::Download(e.to_string())))?
        .error_for_status()
        .map_err(|e| msg(lang_of(&app), Msg::HttpStatus(e.to_string())))?;
    let total = resp.content_length();
    let mut stream = resp.bytes_stream();
    let mut file = tokio::fs::File::create(&zip_path)
        .await
        .map_err(|e| e.to_string())?;
    let mut downloaded = 0u64;
    let mut last_emit = std::time::Instant::now();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| msg(lang_of(&app), Msg::Stream(e.to_string())))?;
        tokio::io::AsyncWriteExt::write_all(&mut file, &chunk)
            .await
            .map_err(|e| e.to_string())?;
        downloaded += chunk.len() as u64;
        if last_emit.elapsed().as_millis() > 250 {
            let _ = app.emit(
                "backend-install-progress",
                InstallProgress {
                    stage: "download".to_string(),
                    downloaded,
                    total,
                },
            );
            last_emit = std::time::Instant::now();
        }
    }
    drop(file);
    let _ = app.emit(
        "backend-install-progress",
        InstallProgress {
            stage: "extract".to_string(),
            downloaded,
            total,
        },
    );

    // Unzip (blocking -> spawn_blocking).
    let zip_path_c = zip_path.clone();
    let dest_c = dest_dir.clone();
    let lang = lang_of(&app);
    tokio::task::spawn_blocking(move || -> Result<(), String> {
        let f = std::fs::File::open(&zip_path_c).map_err(|e| e.to_string())?;
        let mut archive = zip::ZipArchive::new(f).map_err(|e| format!("zip: {e}"))?;
        for i in 0..archive.len() {
            let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
            // Zip-Slip guard: `enclosed_name` rejects absolute paths and
            // `..` escapes; the `starts_with` check pins extraction inside
            // our own backend dir even on case-insensitive Windows paths.
            let safe = entry.enclosed_name().ok_or(msg(lang, Msg::ZipEntryUnsafe))?;
            let out = dest_c.join(safe);
            if !out.starts_with(&dest_c) {
                return Err(msg(lang, Msg::ZipEntryOutside));
            }
            if entry.is_dir() {
                std::fs::create_dir_all(&out).map_err(|e| e.to_string())?;
            } else {
                if let Some(parent) = out.parent() {
                    std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
                }
                let mut out_f = std::fs::File::create(&out).map_err(|e| e.to_string())?;
                std::io::copy(&mut entry, &mut out_f).map_err(|e| e.to_string())?;
            }
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())??;
    let _ = std::fs::remove_file(&zip_path);
    let _ = app.emit(
        "backend-install-progress",
        InstallProgress {
            stage: "done".to_string(),
            downloaded,
            total,
        },
    );
    // The freshly installed backend becomes the default. Store the directory
    // flavor: `find_installed` matches directories, not archive kinds.
    let _ = write_default(&root, &source, &tag, &dir_flavor);
    crate::help_parser::invalidate_schema_cache();
    backend_status(app).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tags_sort_numerically_not_lexicographically() {
        // Regression: plain string sort puts b99 before b100 ("9" > "1").
        let mut tags = vec!["prism-b99-abc", "prism-b100-abc", "prism-b10770-abc"];
        tags.sort_by(|a, b| compare_tags(b, a));
        assert_eq!(tags, vec!["prism-b10770-abc", "prism-b100-abc", "prism-b99-abc"]);
    }

    #[test]
    fn classify_real_release_assets() {
        // Names observed on PrismML-Eng and ggml-org releases.
        assert_eq!(
            classify_asset("llama-prism-b10770-6684606-bin-win-cpu-x64.zip").as_deref(),
            Some("cpu")
        );
        assert_eq!(
            classify_asset("llama-prism-b10770-6684606-bin-win-cuda-12.4-x64.zip").as_deref(),
            Some("cuda")
        );
        assert_eq!(
            classify_asset("llama-prism-b10770-6684606-bin-win-vulkan-x64.zip").as_deref(),
            Some("vulkan")
        );
        assert_eq!(
            classify_asset("llama-prism-b10770-6684606-bin-win-hip-radeon-x64.zip").as_deref(),
            Some("hip")
        );
        // Official ggml-org naming.
        assert_eq!(
            classify_asset("llama-b12849-bin-win-rocm-10.0-x64.zip").as_deref(),
            Some("hip")
        );
        assert_eq!(
            classify_asset("llama-b12849-bin-win-vulkan-x64.zip").as_deref(),
            Some("vulkan")
        );
        assert_eq!(
            classify_asset("llama-b12849-bin-win-cpu-x64.zip").as_deref(),
            Some("cpu")
        );
        // CUDA runtime-only zip: must NOT be picked as a backend.
        assert_eq!(classify_asset("cudart-llama-bin-win-cuda-12.4-x64.zip"), None);
        // ARM64 binaries: this app ships an x64 installer.
        assert_eq!(
            classify_asset("llama-prism-b10770-6684606-bin-win-cpu-arm64.zip"),
            None
        );
        // Other platforms / formats.
        assert_eq!(
            classify_asset("llama-prism-b10770-6684606-bin-ubuntu-x64.tar.gz"),
            None
        );
        assert_eq!(
            classify_asset("llama-prism-b10770-6684606-xcframework.zip"),
            None
        );
        // SYCL is not a supported flavor in the UI.
        assert_eq!(
            classify_asset("llama-prism-b10770-6684606-bin-win-sycl-x64.zip"),
            None
        );
    }

    #[test]
    fn parse_backend_source() {
        assert_eq!(parse_source("ggml-org/llama.cpp").unwrap(), BackendSource { owner: "ggml-org".into(), repo: "llama.cpp".into() });
        assert_eq!(parse_source("https://github.com/PrismML-Eng/llama.cpp").unwrap(), BackendSource { owner: "PrismML-Eng".into(), repo: "llama.cpp".into() });
        assert!(parse_source("invalid").is_err());
    }

    #[test]
    fn parse_list_devices_output() {
        // Real output, measured on b12867 (Vulkan and ROCm builds).
        let vulkan = "Available devices:\n  Vulkan0: AMD Radeon RX 9060 XT (16304 MiB, 15419 MiB free)\n";
        assert_eq!(
            parse_devices(vulkan),
            vec![GpuDevice {
                name: "Vulkan0".into(),
                description: "AMD Radeon RX 9060 XT".into(),
                total_mib: 16304,
                free_mib: 15419,
            }]
        );
        let rocm = "Available devices:\n  ROCm0: AMD Radeon RX 9060 XT (16304 MiB, 16158 MiB free)\n";
        assert_eq!(parse_devices(rocm)[0].name, "ROCm0");

        // The official HIP build with no hipblas.dll: backend never loads, so
        // the binary answers "(none)" and the server would silently run on CPU.
        assert!(parse_devices("Available devices:\n  (none)\n").is_empty());
        assert!(parse_devices("").is_empty());
        // Header lines must not become devices.
        assert!(parse_devices("Available devices:\n").is_empty());
    }

    #[test]
    fn same_flavor_assets_get_distinct_variants() {
        let mk = |name: &str, flavor: &str| AssetInfo {
            name: name.into(),
            size: 1,
            download_url: String::new(),
            flavor: flavor.into(),
            variant: None,
        };
        // lemonade-sdk/llamacpp-rocm b1393: ten Windows zips, all `hip`.
        let mut assets = vec![
            mk("llama-b1393-windows-rocm-gfx103X-x64.zip", "hip"),
            mk("llama-b1393-windows-rocm-gfx110X-x64.zip", "hip"),
            mk("llama-b1393-windows-rocm-gfx120X-x64.zip", "hip"),
        ];
        assign_variants(&mut assets);
        assert_eq!(assets[0].variant.as_deref(), Some("gfx103X"));
        assert_eq!(assets[2].variant.as_deref(), Some("gfx120X"));

        // A flavor with one asset keeps its plain directory (no `-x64` noise).
        let mut one = vec![mk("llama-b12867-bin-win-vulkan-x64.zip", "vulkan")];
        assign_variants(&mut one);
        assert_eq!(one[0].variant, None);

        // Two CUDA runtime builds differ by version, not by flavor.
        let mut cuda = vec![
            mk("llama-b12867-bin-win-cuda-12.4-x64.zip", "cuda"),
            mk("llama-b12867-bin-win-cuda-13.0-x64.zip", "cuda"),
        ];
        assign_variants(&mut cuda);
        assert_eq!(cuda[0].variant.as_deref(), Some("12.4"));
        assert_eq!(cuda[1].variant.as_deref(), Some("13.0"));
    }

    #[test]
    fn amd_on_official_repo_gets_vulkan_not_hip() {
        let official = BackendSource { owner: "ggml-org".into(), repo: "llama.cpp".into() };
        let fork = BackendSource { owner: "PrismML-Eng".into(), repo: "llama.cpp".into() };
        // ggml-org's Windows ROCm asset needs hipblas.dll from a ROCm SDK.
        assert_eq!(suggested_flavor("hip", &official), "vulkan");
        // A fork shipping rocBLAS keeps HIP.
        assert_eq!(suggested_flavor("hip", &fork), "hip");
        // Vendor detection is untouched otherwise.
        assert_eq!(suggested_flavor("cuda", &official), "cuda");
        assert_eq!(suggested_flavor("cpu", &official), "cpu");
    }
}
