//! Hugging Face models: local catalog + download.
//!
//! Default: `prism-ml/Ternary-Bonsai-2-27B-gguf` (`*PQ2_0.gguf` files for
//! speed, `*Q2_0_g64.gguf` for compatibility). Any public repo can be used
//! via the free-form field; optional HF token for private repos.

use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

use crate::locale::{lang_of, msg, Lang, Msg};
use crate::state::models_root;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LocalModel {
    pub file: String,
    pub size_bytes: u64,
    pub quant: String,
    /// What the Hugging Face repo says about it, when we know the repo
    /// (cached at download time, or attached from the info panel).
    pub meta: Option<crate::model_meta::ModelMeta>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RemoteFile {
    pub name: String,
    pub size: Option<u64>,
    pub recommended: bool,
    pub universal: bool,
}

#[derive(Debug, Clone, Deserialize)]
struct HfSibling {
    rfilename: String,
}

#[derive(Debug, Clone, Deserialize)]
struct HfModelInfo {
    siblings: Option<Vec<HfSibling>>,
}

#[derive(Debug, Clone, Deserialize)]
struct HfTreeEntry {
    path: String,
    /// `null` for directories — that is how they are filtered out.
    size: Option<u64>,
}

/// Per-file sizes from the repo tree: the `siblings` list only carries
/// names. Best effort — a failure leaves every size `None` and the list
/// still works (same philosophy as the metadata cache).
async fn tree_sizes(repo: &str, token: Option<String>) -> std::collections::HashMap<String, u64> {
    // `recursive=1` is required: the tree endpoint is non-recursive by
    // default and only lists top-level entries, so files inside a repo
    // subdirectory (`ngram/…`) would have no size.
    let url = format!(
        "https://huggingface.co/api/models/{}/tree/main?recursive=1",
        repo
    );
    let mut req = reqwest::Client::new().get(&url);
    if let Some(t) = token.filter(|t| !t.trim().is_empty()) {
        req = req.bearer_auth(t);
    }
    match req.send().await.and_then(|r| r.error_for_status()) {
        Ok(r) => match r.json::<Vec<HfTreeEntry>>().await {
            Ok(entries) => entries
                .into_iter()
                .filter_map(|e| e.size.map(|s| (e.path, s)))
                .collect(),
            Err(_) => std::collections::HashMap::new(),
        },
        Err(_) => std::collections::HashMap::new(),
    }
}

fn quant_of(name: &str, lang: Lang) -> String {
    let lower = name.to_lowercase();
    for q in ["pq2_0", "ptq1_0", "q2_0_g64", "q2_0", "q4_0", "q5_0", "q8_0", "f16"] {
        if lower.contains(q) {
            return q.to_uppercase();
        }
    }
    if lower.ends_with(".gguf") {
        return "GGUF".to_string();
    }
    if lang == Lang::En {
        "OTHER".to_string()
    } else {
        "AUTRE".to_string()
    }
}

/// Every file under the models root with its size.
fn walk_models(root: &std::path::Path) -> Result<Vec<(std::path::PathBuf, u64)>, String> {
    let mut out = vec![];
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let entries = std::fs::read_dir(&dir).map_err(|e| e.to_string())?;
        for e in entries.flatten() {
            let p = e.path();
            if p.is_dir() {
                stack.push(p);
            } else if p.is_file() {
                out.push((p, e.metadata().map(|m| m.len()).unwrap_or(0)));
            }
        }
    }
    Ok(out)
}

#[tauri::command]
pub async fn list_local_models(app: AppHandle) -> Result<Vec<LocalModel>, String> {
    let root = models_root(&app)?;
    if !root.exists() {
        return Ok(vec![]);
    }
    // Read the metadata cache once, not once per file.
    let cache = crate::model_meta::all(&app);
    let lang = lang_of(&app);
    let mut out: Vec<LocalModel> = walk_models(&root)?
        .into_iter()
        .map(|(p, size)| {
            let name = p.file_name().unwrap_or_default().to_string_lossy().to_string();
            let path = p.to_string_lossy().to_string();
            LocalModel {
                meta: cache.get(&path).cloned(),
                file: path,
                size_bytes: size,
                quant: quant_of(&name, lang),
            }
        })
        .collect();
    out.sort_by(|a, b| b.size_bytes.cmp(&a.size_bytes));
    Ok(out)
}

/// The unit the Models list shows and deletes: the repo folder under the
/// models root. A file sitting directly in the root is its own group.
fn group_of(root: &std::path::Path, file: &std::path::Path) -> std::path::PathBuf {
    let rel = file.strip_prefix(root).unwrap_or(file);
    let mut comps = rel.components();
    match (comps.next(), comps.next()) {
        (Some(first), Some(_)) => root.join(first.as_os_str()),
        _ => file.to_path_buf(),
    }
}

/// Not a model: a vision projector or an ngram cache.
fn is_companion(name: &str) -> bool {
    let n = name.to_lowercase();
    n.contains("mmproj") || n.contains("ngram")
}

/// Higher is a better row representative. Split parts are one model: the
/// first part names it, so it wins over `-00002-of-…`.
fn rank(path: &std::path::Path, size: u64) -> (u8, bool, u64) {
    let name = path.file_name().unwrap_or_default().to_string_lossy().to_lowercase();
    let gguf = name.ends_with(".gguf");
    let score = if gguf && !is_companion(&name) {
        2
    } else if gguf {
        1
    } else {
        0
    };
    (score, name.contains("-00001-of-"), size)
}

/// One row per group: the representing file and the group's total size
/// (a split model's parts add up, and the companions are on disk too).
fn group_files(root: &std::path::Path, files: Vec<(std::path::PathBuf, u64)>) -> Vec<(std::path::PathBuf, u64)> {
    let mut groups: std::collections::HashMap<std::path::PathBuf, Vec<(std::path::PathBuf, u64)>> =
        std::collections::HashMap::new();
    for (p, size) in files {
        groups.entry(group_of(root, &p)).or_default().push((p, size));
    }
    let mut out: Vec<(std::path::PathBuf, u64)> = groups
        .into_values()
        .map(|files| {
            let total = files.iter().map(|(_, s)| s).sum();
            let main = files
                .into_iter()
                .max_by_key(|(p, s)| rank(p, *s))
                .map(|(p, _)| p)
                .unwrap_or_default();
            (main, total)
        })
        .collect();
    out.sort_by(|a, b| b.1.cmp(&a.1));
    out
}

/// `LocalModel` rows out of (representing file, group total size) pairs.
fn to_local_rows(app: &AppHandle, pairs: Vec<(std::path::PathBuf, u64)>) -> Vec<LocalModel> {
    let cache = crate::model_meta::all(app);
    let lang = lang_of(app);
    pairs
        .into_iter()
        .map(|(p, size)| {
            let name = p.file_name().unwrap_or_default().to_string_lossy().to_string();
            let path = p.to_string_lossy().to_string();
            LocalModel {
                meta: cache.get(&path).cloned(),
                file: path,
                size_bytes: size,
                quant: quant_of(&name, lang),
            }
        })
        .collect()
}

/// The Models page list: one entry per repo folder instead of every GGUF it
/// holds (split parts, mmproj, ngram…). `list_local_models` stays the raw
/// file list for callers that need every file.
#[tauri::command]
pub async fn list_model_groups(app: AppHandle) -> Result<Vec<LocalModel>, String> {
    let root = models_root(&app)?;
    if !root.exists() {
        return Ok(vec![]);
    }
    Ok(to_local_rows(&app, group_files(&root, walk_models(&root)?)))
}

/// The router picker list: the same rows as the Models page (one per repo
/// folder, the representative GGUF), minus folders whose representative is
/// a companion (mmproj, ngram table): the router exposes models, not the
/// parts they ship with. A split model is offered once, under its first
/// part — the renamed ngram table sharing the folder is not a second model.
#[tauri::command]
pub async fn list_router_models(app: AppHandle) -> Result<Vec<LocalModel>, String> {
    let root = models_root(&app)?;
    if !root.exists() {
        return Ok(vec![]);
    }
    Ok(to_local_rows(
        &app,
        group_files(&root, walk_models(&root)?)
            .into_iter()
            .filter(|(p, _)| !is_companion(&p.file_name().unwrap_or_default().to_string_lossy()))
            .collect(),
    ))
}

#[tauri::command]
pub async fn list_remote_files(
    app: AppHandle,
    repo: String,
    token: Option<String>,
) -> Result<Vec<RemoteFile>, String> {
    let lang = lang_of(&app);
    let token = token.filter(|t| !t.trim().is_empty());
    // The `siblings` list only carries names; the tree endpoint also
    // carries the file sizes (best effort — a failure leaves them `None`).
    let sizes = tree_sizes(&repo, token.clone()).await;
    let url = format!("https://huggingface.co/api/models/{}", repo);
    let mut req = reqwest::Client::new().get(&url);
    if let Some(t) = &token {
        req = req.bearer_auth(t.clone());
    }
    let info: HfModelInfo = req
        .send()
        .await
        .map_err(|e| format!("API Hugging Face: {e}"))?
        .error_for_status()
        .map_err(|e| msg(lang, Msg::RepoPrivate(e.to_string())))?
        .json()
        .await
        .map_err(|e| format!("JSON HF: {e}"))?;
    let mut files: Vec<RemoteFile> = info
        .siblings
        .unwrap_or_default()
        .into_iter()
        .map(|s| s.rfilename)
        .filter(|n| n.ends_with(".gguf"))
        .map(|n| {
            let lower = n.to_lowercase();
            RemoteFile {
                recommended: lower.contains("pq2_0"),
                universal: lower.contains("q2_0_g64") || lower.ends_with("q2_0.gguf"),
                size: sizes.get(&n).copied(),
                name: n,
            }
        })
        .collect();
    // mmproj / vision projectors: useful but secondary
    files.sort_by(|a, b| {
        (b.recommended as u8)
            .cmp(&(a.recommended as u8))
            .then((b.universal as u8).cmp(&(a.universal as u8)))
    });
    Ok(files)
}

#[derive(Debug, Clone, Serialize)]
struct DlProgress {
    file: String,
    downloaded: u64,
    total: Option<u64>,
    stage: String,
}

/// Subdirectory for a repo (`owner/model` → `model`, sanitized): downloads
/// are grouped per repo instead of a hardcoded model-size folder.
fn subdir_for_repo(repo: &str) -> String {
    let base = repo.rsplit('/').next().unwrap_or(repo).trim();
    let base = if base.is_empty() { "misc" } else { base };
    let clean: String = base
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.') {
                c
            } else {
                '_'
            }
        })
        .collect();
    if clean.is_empty() {
        "misc".to_string()
    } else {
        clean
    }
}

/// Destination of a repo file inside its repo folder. A repo can publish
/// files in subdirectories (`gram/x.gguf`), so the whole relative path is
/// kept — but only plain components: `..`, an absolute path or a drive
/// prefix would escape the models folder.
fn dest_for(dest_dir: &std::path::Path, filename: &str) -> Option<std::path::PathBuf> {
    let mut out = dest_dir.to_path_buf();
    // Split on both separators by hand: `\` is a separator only on Windows,
    // and a HF filename must mean the same thing on every platform.
    for part in filename.split(['/', '\\']) {
        if part.is_empty() || part == "." {
            continue;
        }
        if part == ".." || part.contains(':') {
            return None;
        }
        out.push(part);
    }
    (out != dest_dir).then_some(out)
}

#[tauri::command]
pub async fn download_model_file(
    app: AppHandle,
    repo: String,
    filename: String,
    token: Option<String>,
) -> Result<String, String> {
    let root = models_root(&app)?;
    let dest_dir = root.join(subdir_for_repo(&repo));
    std::fs::create_dir_all(&dest_dir).map_err(|e| e.to_string())?;
    let dest = dest_for(&dest_dir, &filename)
        .ok_or_else(|| msg(lang_of(&app), Msg::ModelsPathOutside))?;
    // The file may live in a subdirectory of the repo (`gram/…`): create it,
    // otherwise the first write fails with os error 3 (path not found).
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    if dest.exists() {
        return Ok(dest.to_string_lossy().to_string());
    }
    let url = format!(
        "https://huggingface.co/{}/resolve/main/{}",
        repo, filename
    );
    let tmp = dest.with_extension("part");
    // Resume: continue from the existing `.part` size (plain `File::create`
    // used to restart every interrupted multi-GB download from zero).
    let resume_from = std::fs::metadata(&tmp).map(|m| m.len()).unwrap_or(0);
    let mut req = reqwest::Client::builder()
        .user_agent("bonsaicpp-manager/0.1")
        .build()
        .map_err(|e| e.to_string())?
        .get(&url);
    if let Some(t) = token.as_ref().filter(|t| !t.trim().is_empty()) {
        req = req.bearer_auth(t);
    }
    if resume_from > 0 {
        req = req.header("Range", format!("bytes={resume_from}-"));
    }
    let resp = req
        .send()
        .await
        .map_err(|e| msg(lang_of(&app), Msg::Download(e.to_string())))?;
    // 416 = range past EOF (stale `.part` from a finished download that was
    // never renamed): promote it instead of failing.
    if resp.status() == reqwest::StatusCode::RANGE_NOT_SATISFIABLE {
        tokio::fs::rename(&tmp, &dest).await.map_err(|e| e.to_string())?;
        return Ok(dest.to_string_lossy().to_string());
    }
    if let Err(e) = resp.error_for_status_ref() {
        // Drop an empty stale `.part` on a hard failure (404…), but keep a
        // partial file so the next attempt can resume.
        if resume_from == 0 {
            let _ = std::fs::remove_file(&tmp);
        }
        return Err(msg(lang_of(&app), Msg::HttpStatus(e.to_string())));
    }
    let resumed = resp.status() == reqwest::StatusCode::PARTIAL_CONTENT;
    // `Content-Length` on a 206 is the *remaining* bytes: add the base back
    // so progress shows the full size.
    let total = resp
        .content_length()
        .map(|n| if resumed { n + resume_from } else { n });
    let mut stream = resp.bytes_stream();
    let mut file = if resumed {
        tokio::fs::OpenOptions::new()
            .append(true)
            .open(&tmp)
            .await
            .map_err(|e| e.to_string())?
    } else {
        // Server ignored our Range (200): restart from zero, don't append
        // stale bytes to a fresh stream.
        tokio::fs::File::create(&tmp).await.map_err(|e| e.to_string())?
    };
    let mut downloaded = if resumed { resume_from } else { 0u64 };
    let mut last = std::time::Instant::now();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| msg(lang_of(&app), Msg::Stream(e.to_string())))?;
        tokio::io::AsyncWriteExt::write_all(&mut file, &chunk)
            .await
            .map_err(|e| e.to_string())?;
        downloaded += chunk.len() as u64;
        if last.elapsed().as_millis() > 300 {
            let _ = app.emit(
                "model-download-progress",
                DlProgress {
                    file: filename.clone(),
                    downloaded,
                    total,
                    stage: "download".to_string(),
                },
            );
            last = std::time::Instant::now();
        }
    }
    drop(file);
    tokio::fs::rename(&tmp, &dest).await.map_err(|e| e.to_string())?;
    let _ = app.emit(
        "model-download-progress",
        DlProgress {
            file: filename.clone(),
            downloaded,
            total,
            stage: "done".to_string(),
        },
    );
    let path = dest.to_string_lossy().to_string();
    // We know the repo, so learn what it says about the file now (context,
    // architecture, accepted reasoning efforts) instead of leaving the info
    // panel empty until someone attaches it by hand. Best effort: a failed
    // lookup must not fail a finished download.
    if let Ok(meta) = crate::model_meta::fetch_meta(&repo, token).await {
        crate::model_meta::put(&app, &path, &meta);
    }
    Ok(path)
}

#[tauri::command]
pub async fn delete_model_file(app: AppHandle, path: String) -> Result<(), String> {
    let root = models_root(&app)?;
    let p = std::path::PathBuf::from(&path);
    if !p.starts_with(&root) {
        return Err(msg(lang_of(&app), Msg::ModelsPathOutside));
    }
    // The Models list shows one row per repo folder, so its companions
    // (split parts, mmproj, ngram) go with it. A file sitting directly in
    // the models root is alone: never delete the root's other models.
    let folder = match group_of(&root, &p) {
        dir if dir != p => Some(dir),
        _ => None,
    };
    let mut gone = vec![];
    match &folder {
        Some(dir) => {
            gone = walk_models(dir)?.into_iter().map(|(f, _)| f).collect();
            std::fs::remove_dir_all(dir).map_err(|e| e.to_string())?;
        }
        None => {
            std::fs::remove_file(&p).map_err(|e| e.to_string())?;
            gone.push(p.clone());
            // Remove empty parent directories up to the models root, so
            // deleting the last file of a repo leaves no empty folder.
            let mut dir = p.parent();
            while let Some(d) = dir {
                if d == root {
                    break;
                }
                let empty = std::fs::read_dir(d)
                    .map(|mut it| it.next().is_none())
                    .unwrap_or(false);
                if !empty {
                    break;
                }
                let _ = std::fs::remove_dir(d);
                dir = d.parent();
            }
        }
    }
    for f in &gone {
        crate::model_meta::forget(&app, &f.to_string_lossy());
    }

    // A deleted GGUF must disappear from the router registry too, otherwise
    // the preset still exposes a file that no longer exists.
    let mut cfg = crate::router::load(&app);
    let before = cfg.models.len();
    cfg.models.retain(|m| match &folder {
        Some(dir) => !std::path::Path::new(&m.model_path).starts_with(dir),
        None => m.model_path != path,
    });
    if cfg.models.len() != before {
        crate::router::save(&app, &cfg)?;
        crate::router::write_preset(&app, &cfg)?;
        // Best effort: apply the updated preset to a running router so it
        // drops the now-missing model without a restart.
        let port = app
            .state::<crate::state::ServerState>()
            .0
            .lock()
            .ok()
            .and_then(|g| g.as_ref().map(|p| p.port));
        if let Some(port) = port {
            let _ = crate::router::reload_router_models(port).await;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn subdir_derives_from_repo() {
        assert_eq!(subdir_for_repo("prism-ml/Ternary-Bonsai-2-27B-gguf"), "Ternary-Bonsai-2-27B-gguf");
        assert_eq!(subdir_for_repo("owner/my model:v2"), "my_model_v2");
        assert_eq!(subdir_for_repo(""), "misc");
    }

    #[test]
    fn nested_filename_keeps_its_subdirectory() {
        let dir = std::path::Path::new("models").join("repo");
        assert_eq!(
            dest_for(&dir, "gram/Qwen4-35B-A3B-ngram-Q8_0.gguf").unwrap(),
            dir.join("gram").join("Qwen4-35B-A3B-ngram-Q8_0.gguf")
        );
        // Windows accepts `\` too, and both separators mix in the wild.
        assert_eq!(
            dest_for(&dir, "a\\b/c.gguf").unwrap(),
            dir.join("a").join("b").join("c.gguf")
        );
        assert_eq!(dest_for(&dir, "plain.gguf").unwrap(), dir.join("plain.gguf"));
    }

    #[test]
    fn filename_cannot_escape_the_repo_dir() {
        let dir = std::path::Path::new("models").join("repo");
        assert!(dest_for(&dir, "../evil.gguf").is_none());
        assert!(dest_for(&dir, "gram/../../evil.gguf").is_none());
        assert!(dest_for(&dir, "C:\\abs.gguf").is_none());
        // A leading separator is normalized away: it stays inside the folder.
        assert_eq!(dest_for(&dir, "/abs.gguf").unwrap(), dir.join("abs.gguf"));
        assert!(dest_for(&dir, "").is_none());
        assert!(dest_for(&dir, ".").is_none());
        assert!(dest_for(&dir, "..").is_none());
    }

    #[test]
    fn one_row_per_folder_prefers_the_model_gguf() {
        let root = std::path::Path::new("models");
        let repo = root.join("Repo");
        let rows = group_files(
            root,
            vec![
                (repo.join("model-00002-of-00002.gguf"), 10),
                (repo.join("model-00001-of-00002.gguf"), 10),
                (repo.join("mmproj-model.gguf"), 1),
                (repo.join("ngram").join("model-ngram-Q8_0.gguf"), 20),
            ],
        );
        assert_eq!(rows.len(), 1);
        // The first split part names the model; the companions are not it.
        assert_eq!(rows[0].0, repo.join("model-00001-of-00002.gguf"));
        // The size is the folder's: parts and companions take disk too.
        assert_eq!(rows[0].1, 41);
    }

    #[test]
    fn a_folder_of_companions_still_shows_one_row() {
        let root = std::path::Path::new("models");
        let repo = root.join("Repo");
        let rows = group_files(
            root,
            vec![
                (repo.join("mmproj-model.gguf"), 1),
                (repo.join("ngram").join("model-ngram-Q8_0.gguf"), 20),
            ],
        );
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].0, repo.join("ngram").join("model-ngram-Q8_0.gguf"));
        assert_eq!(rows[0].1, 21);
    }

    #[test]
    fn files_at_the_root_are_their_own_rows() {
        let root = std::path::Path::new("models");
        let rows = group_files(
            root,
            vec![(root.join("a.gguf"), 1), (root.join("b.gguf"), 2)],
        );
        assert_eq!(rows.len(), 2);
        // Sorted by size, largest first.
        assert_eq!(rows[0].0, root.join("b.gguf"));
        assert_eq!(rows[1].0, root.join("a.gguf"));
    }
}
