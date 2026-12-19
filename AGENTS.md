# AGENTS.md — Bonsai.cpp Manager

Guide for AI agents (and humans) working on this repo.
Windows app **Tauri 2 + React + TypeScript (Vite) + Rust**: installs and drives
a `llama-server` backend from configurable GitHub repos that publish compatible Windows releases
(default `ggml-org/llama.cpp`, PrismML-Eng preset available). See `README.md` for usage.

## Environment (Windows machine, PowerShell 5.1)

- **Node 24 via nvm-sh** (`~/.nvm`, not nvm-windows): `nvm`/`node`/`npx` are
  **not** on the default PATH. Prefix every command:
  `$env:PATH="C:\Users\nous\.nvm\versions\node\v24.18.0\bin;$env:PATH"`
- **Rust**: `$env:PATH="$env:USERPROFILE\.cargo\bin;$env:PATH"` (`cargo 1.99`, `stable` toolchain).
- **C++ build**: VS 2022 Build Tools + VCTools workload (required to link in debug/release).
- PowerShell 5.1: no `head` (use `Select-Object -First N`), no `<<` heredocs,
  `foreach` (not `for`), `select-string` ~ grep. `a.exe > f.txt` writes **UTF-16LE**.

## Commands

```powershell
npm install
npm run tauri dev      # vite :1420 + auto rebuild of the binary; closing the window = hide to tray
npm run build          # tsc + prod vite
cd src-tauri; cargo test --lib   # unit tests (--help parser, router INI, stats)
cd src-tauri; cargo test --test router_preset -- --ignored   # real llama-server on the generated INI
cd src-tauri; cargo check
```

Clean dev restart (the watcher doesn't always pick up `tauri.conf.json`):
kill `tauri.js dev`, `vite.js` and `bonsaicpp-manager.exe`, then relaunch.
A ghost tray icon after kill is normal (Explorer cache, disappears on hover).

## Architecture

- `src-tauri/src/`: `lib.rs` (tray + menu + single-instance + autostart + close→hide),
  `backend.rs` (configurable GitHub backend source, persisted in `bin/source.json`; prebuilt GitHub Releases installed under `bin/<owner>__<repo>/<tag>/<flavor>/`; GPU detection:
  `nvidia-smi` then WMI names — AMD/Radeon → hip, Arc → vulkan; default persisted
  in `bin/default.txt` and honored by `find_installed`; install stops a running
  server first (shared `stop_server_impl`) and becomes default; delete refused
  while running; `is_server_running` covers tracked child + adopted orphan),
  `help_parser.rs` (`--help` parser + tests; `fetch_schema` is the reusable
  entry point), `models.rs` (Hugging Face downloads),
  `router.rs` (router registry + generation/validation of the
  `--models-preset` INI — see § Router mode),
  `server_cmd.rs` (`llama-server` supervision, forced `--metrics`; `server_status`
  **adopts** an orphan server answering on the last known port; `stop_server`
  also kills the `llama-server.exe` orphan via taskkill after checking its name),
  `stats.rs` is a **directory** `stats/` — see § Stats (module tree) —,
  `state.rs` (paths + server state + last port).
- `src/`: `App.tsx` (sidebar shell, `localStorage` presets), `lib/api.ts` (`invoke`
  wrappers + types), `hooks/useStats.ts` (App-level polling: survives tab switches
  and tray hiding — NEVER poll from a page),
  `pages/` (Backend, Models, Server Simple/Expert, Stats, Logs).
- Data: `%APPDATA%\com.bonsai.manager\` (**bundle identifier**, not product name):
  `bin/`, `models/`, `logs/llama-server.log`.

## Stats (rewritten 2026-10-10, 6-point user spec)

**Module tree** (`src-tauri/src/stats/`, split from a 2000-line `stats.rs`
on 2026-10-17). One concern per file, tests in `tests.rs`:

| file | concern |
|---|---|
| `types.rs` | `TimingSample`, `StatsState`, `PollAvg`, `SimpleTrack`, `PrevSlot`, `Pending`, `Ctr`, `Activity`, `ModelActivity`, `ModelOut` |
| `prom.rs` | `/metrics` Prometheus parsing (`parse_metric`, `read_ctrs`) + the `scrape_metrics` command |
| `rate.rs` | sliding-window maths, pure (`window_rate`, `hold_or_stale`, `prefill_over`, `WIN_SECS`) |
| `log.rs` | server log parsing, attributed per instance (`lookup_log_timings`, `parse_model_ports`) |
| `sample.rs` | one finished-request sample (`close_sample`, `with_counters`, `finish_sample`, history) |
| `endpoint.rs` | router HTTP layer (`is_router`, `fetch_model`, `urlencode`, `parse_models_list`) |
| `poll.rs` | `poll_model`: the live-tracking algorithm, for **one** model |
| `activity.rs` | `poll_activity`: the command, drives `poll` per model |
| `cmds.rs` | `record_timing`, `send_test_prompt`, `set_tray_tooltip` |
| `tests.rs` | all 60 unit tests (they cross modules — a poll asserts on the sample *and* the history it wrote) |

- Unit tests stay in-module (`#[cfg(test)] mod tests`) or in `tests.rs`:
  they exercise **private** helpers, which an integration test in `tests/`
  cannot reach. `tests/router_preset.rs` is the one real integration test
  (it launches the installed `llama-server` on the generated INI, `#[ignore]`).
- `pub mod` only on `activity`, `cmds`, `prom` (they hold
  `#[tauri::command]`s that `generate_handler!` resolves by path) and on
  `router` (so the integration test can call `render_ini`).

- **Live**: per-slot `/slots` snapshots over a 10 s sliding window
  (`window_rate`, needs ≥ 1 s span), summed over active slots
  (`prefill_tps`, `decode_tps`, `None` → `--` when idle). The window
  covers coarse batch jumps (`/slots` counters advance in bursts with
  multi-second gaps). Last rate held while in phase (`hold_or_stale`);
  no progress for > 15 s → `None`. Fresh tasks reset snapshots + rates.
  Prefill end is latched per task (`prefill_over`: **decoded-token delta**,
  never `processed == prompt_total` — this fork grows `n_prompt_tokens`
  in stages mid-prefill): the slot flips to decode so prefill live goes
  `--` and its average freezes instead of decaying during decode.
  Snapshots reset at the switch so early decode isn't diluted by
  prefill zeros; a staged boundary (`== total`, no generation yet)
  holds the prefill display instead of flickering. Only realtime source (counters flush at
  phase/request end with a **variable multi-second delay** — never expect a
  synchronous value from them).
 - **Per-poll averages**: each poll with a speed feeds backend-side `PollAvg`
   (sum/count) — never reset, still shown when idle.
- **Cache / spec / TTFT (0.6)**: `cache_live` = prompt-weighted mean over
  prefill-phase slots, **frozen** while decoding (`track.cache_held`,
  slot counters reset; cleared idle; fresh tasks never inherit),
  per-request counts frozen in `PrevSlot.cache_final_n/_total` (feeds
  history via `finish_sample` before the counter window). `cache_session`
  sums coherent pairs (`session_cache`, unknowns skipped): the fork
  counts evaluated-only in `prompt_tokens_total`, so the pair is
  (cached, evaluated + cached) — never ratio × counter-`prompt_n`.
  Per-request spec (`spec_drafted`/`spec_accepted`: `timings` for test
  prompts, counter-window deltas + catch-up otherwise), session spec
  from `spec_decode_*` counters, history Spec column, dedupe keyed on
  speeds only. `ttft_last`/`ttft_avg`/`ttft_n` from history `prompt_ms`.
  StatsPage: two labeled sections (live / averages-session, 5 cards
  each, auto-fit grid), history adds Cache + TTFT + Spec columns.
- **`/metrics` parsing**: `parse_metric` must `continue` (never `?`) on
  mismatch — an early `?` aborted the scan so only a first-placed
  metric ever parsed (all counters silently 0; caught by
  `spec_counters_parse_beside_per_pos_lines`).
- **Slots**: `active_slots[]` (`prefill` while prompt advances and no
  generation observed, else `decode` — see `prefill_over` latch)
  + per-slot speed; tray tooltip = active speeds (backend sums), checkbox.
- **Context**: `ctx_used` = Σ over slots (`n_prompt_tokens` + `n_decoded`, active
  **and** idle since the cache survives); `ctx_max` = `n_ctx` (**shared KV cache**,
  not ×slot count).
- **History**: stored **backend-side** (`Vec`, last 50, memory only, returned on
  every poll) — the frontend renders `activity.history`, **no React-side
  accumulation/dedupe** (an impure `setHistory` updater + StrictMode emptied it).
- **Per-request speeds** (`finish_sample`): 1. **server log** (`print_timing …
  task <id>` → `lookup_log_timings`, exact and immediate), 2. `/metrics` counters
  over the [idle-baseline → end] window (`with_counters`, cache-excluded tokens),
  3. phase wall time (`close_sample` with a prefill→decode switch instant).
  `pending` catch-up (30 idle polls) when flushes land after the close;
  stays alive until speeds, cache AND spec are all resolved
  (`Pending::resolved`); a new task (`fresh`) replays the old window
  once for spec only (safe attribution) before handing over. Parallel requests: `shared` flag, observed window.
- **The first request of a loaded model is fresh** (`poll.rs`): its slot is
  anchored while idle with no `id_task` yet, and a task appearing where the
  slot had none (`None -> Some`) must count as a new task — otherwise the
  counter window stays unanchored and `first_seen` dilutes the prefill into
  load time. The catch-up replay also keeps the row's **model name**:
  `pending.wall` carries the alias (set where the sample is built), so
  amending never erases it (nor `last_served`, which drives auto-selection).
  Covered by `first_request_on_an_idle_anchor_is_a_fresh_task`.
- **History duplicates**: `push_history_into` normalizes ms to 2 decimals and drops a
  sample identical to the last 3 (test request seen via `timings` + slot).

## Router mode (v0.8 — the default)

`llama-server` is launched **without `--model`**: nothing is loaded at
startup, each model is loaded by the first API call that names it in the
OpenAI `model` field (or `?model=` on GET endpoints).

- **Where the parameters come from**: a single INI passed at startup via
  `--models-preset` (`<appdata>/config/models.ini`, written by
  `router.rs::write_preset`). Two levels, same vocabulary as `--help`:
  `[*]` = defaults shared by every model, `[alias]` = one model + its
  overrides. llama.cpp precedence: **CLI args > `[alias]` > `[*]`**.
- **Alias = INI section name** = the name clients send. Generated by
  `suggestAlias()` (GGUF filename minus size/quant noise), deduplicated.
- **`routed` flag, not a list**: every downloaded GGUF has a `RouterModel`
  entry; `routed` decides whether it is published. `render_ini`,
  `validate` and `is_router` all go through `RouterConfig::routed()`, so an
  un-routed model is invisible to llama.cpp **and** its overrides are not
  validated (they never reach the preset). Un-ticking keeps the alias and
  the overrides: re-exposing restores them. `sync_with(paths, alias_of)`
  reconciles the registry with the disk (adds new files un-routed, drops
  vanished ones) — a download never publishes a model silently.
- **An unknown key is fatal**: llama.cpp exits 1 with
  `failed to initialize router models: option 'X' not recognized in preset 'Y'`.
  `router::validate` therefore rejects every key not in the `--help` schema
  *before* writing (`set_router_config` saves nothing on error), and
  `start_server` re-validates + reads the log back after 1.2 s to surface
  `Msg::PresetRejected` with llama.cpp's own wording.
- **Never written to the preset**: `host`, `port`, `api-key`, `alias`,
  `hf-repo`, `models-*`, `sleep-idle-seconds` (router-controlled — the CLI
  value wins anyway) and the preset-only `load-on-startup` /
  `stop-timeout` / `dedup-cache-models` (no `--help` counterpart; they are
  typed fields). Both lists live in `router.rs`, and `RouterEditor` hides
  them from the picker.
- **CRITICAL — always poll with `autoload=false`**: a bare
  `GET /slots?model=X` (or `/metrics?model=X`) **loads the model**. With
  `&autoload=false` an unloaded model answers `400 model is not loaded`
  (no side effect) and a `sleeping` one still answers 200 (idle slots,
  zeroed counters). Polling without it would load every registered model
  and defeat router mode entirely.
- **Per-model state**: `StatsState.track` / `.avg` are `HashMap<alias, _>`;
  `poll_model` is the whole live algorithm applied per model, `poll_activity`
  only orchestrates (all HTTP **before** any lock — guards must never be
  held across `.await`). History rows carry `model`; `hist_row_mut` matches
  on `at` **and** model so the catch-up never amends another model's row.
- **Log attribution**: task ids restart per instance, so `print_timing` lines
  are attributed by the `[<port>]` prefix (`lookup_log_timings(path, task,
  port)`); `parse_model_ports` builds alias → instance port from
  `load: spawning server instance with name=<alias> on port <p>` — the
  wording this fork actually emits (its log holds **no** "proxying request"
  line; both wordings are parsed, last occurrence wins). Instance lines go to
  **stdout**, router lines to **stderr** (the app merges both into
  `logs/llama-server.log`). Auto-selection = a decoding model, else the last
  one that served a request.
- **Model statuses** (from `GET /models`): `unloaded`, `loading`, `loaded`,
  `sleeping`. `--sleep-idle-seconds` unloads **per instance** (measured);
  `--models-max` evicts LRU (default 4).
- UI: the **Router tab** (`RouterPage` + `RouterEditor`) is the single place
  for routing — it lists **every** downloaded model (one row per repo folder,
  `list_router_models`: never mmproj / ngram / non-first split parts) with a
  checkbox (ticked = exposed, with an editable alias + parameters) plus
  `models_max` /
  `sleep_idle_seconds`. The Server tab keeps Simple + Expert only; the Models
  tab only downloads/deletes, and its "Utiliser" button appears only when the
  router is **not** active (single-model fallback). Stats tab shows model
  chips + a **Modèle** history column, topbar shows a status chip per model.
- **A flag name is not a description.** Both places that let you set a
  `--help` option share one vocabulary, in four components:
  `ParamValueEditor` (the control for one option: checkbox / enum / number /
  text), `DefinedParams` (the compact list of what is **set**, with the
  description and a remove button per row), `SchemaBrowser` (the full
  catalogue) and `ParamModal` (its shell). The Server tab and the Router tab
  (`[*]` and per `[alias]`) use the same three, so they cannot drift.
- **A name cell shows a name, not a value list** (`src/lib/paramHelp.ts`).
  `--help` writes the whole synopsis on one column-0 line: `--spec-type
  none,draft-simple,…,ngram-cache` is 139 characters of which 8 are the flag,
  which widened the name column until the value editor and the description
  left the dialog. `paramName` keeps a placeholder only when it names the
  *shape* of the value (`N`, `TYPE`, `START END`, `<user>/<model>[:quant]`)
  and drops it when it enumerates or is a pattern — a comma, an `enum` kind,
  or > 24 characters. `aliasHint` shows the **short forms** only
  (`-hfd`, `-ngld`), never the long alternatives (`--webui-mcp-proxy,
  --no-ui-mcp-proxy, --no-webui-mcp-proxy` was 74 characters). The values are
  not lost: they are the `<select>` in the next cell, the raw `--help` dump is
  in the modal, and the search matches `value_name` too (`draft-simple`).
  Measured on `prism-b10777`: widest name cell 139 → 51 characters.
  `kindOf` / `enumValues` live here too — the typing rules and the naming
  rules are the same knowledge about one option.
- **Only what is set is listed.** The catalogue lives in the modal, behind
  an "add a parameter" button; a section stays compact because it shows the
  defined parameters and nothing else. The search spans **all** sections on
  purpose — the point is finding a flag whose name you do not know, and a
  search confined to the open section cannot; sections are extra filters,
  and "all" is a toggle (clicking it while everything is selected clears
  them all). The modal takes a **fixed share of the window** (`78vh`,
  `min(1100px, 96vw)`), never a content height, so a shorter list does not
  shrink it under the user's hands; `.modal-body` is the only scroll area.
- **`extraArgs` is keyed by flag, dashes included** (`--ctx-size`), because
  `preset_to_args` / `router_to_args` push those keys verbatim onto the
  command line — an ini-style key would emit a broken argument. The Router
  tab keys its pairs the other way (`ctx-size`), which is the preset's own
  format; `DefinedParams` accepts both when matching a key to its schema
  option. Getting this wrong makes the modal show every parameter as unset,
  **and the remove button do nothing** — the same mismatch, seen twice.
- **A removal must match the stored key, never a re-derived one.** The pair
  lives under its own spelling; `filter` it out by that exact key (the code
  accepts both forms as a safety net, so an orphan from an earlier mismatch
  cannot survive and emit a flag-less argument). Re-deriving the key to
  delete is how "Retirer" silently no-ops while the row stays.
- **Empty value = not set, never a bare flag.** `--metrics` is passed with
  no value, so "the value is empty" used to mean two things. Now a bool is a
  checkbox (always present or absent) and an empty field — text, number, or
  the enum's first entry — **removes** the parameter. That is also how the
  user cancels an addition.
- **A boolean is a switch: the box shows the effective state, the key is the
  argument.** `--help` states the default (`--jinja`, `--repack`,
  `--kv-offload`, `--slots`… are *on*), so the box is ticked before anything
  is written, and un-ticking it writes the **negative** form. A bool option
  consumes no value on the command line: `common/arg.cpp` takes the handler's
  `is_positive` and moves on, so `--jinja true` makes `true` an argument of
  its own (`error: invalid argument: true`). Hence the CLI stores the literal
  argument — `extraArgs["--jinja"] = ""` or `extraArgs["--no-jinja"] = ""` —
  and the preset stores `jinja = true|false` (`preset.cpp::to_args` swaps in
  `args_neg`, or drops the flag when there is none). That is why
  `optionOfKey` matches any alias and `DefinedParams` reads a `--no-…` key as
  off: same option, different spelling. "Off" for a default-off flag is
  **absence**, never a value. `boolDefault` reads the first state word of the
  default in llama's own `is_truthy`/`is_falsey` vocabulary; when `--help`
  states none (`--escape` is on in the code and silent here) the editor
  offers the three states instead of guessing. A default-on flag with no
  negative long form (`--ui`) can only be **locked** on the command line
  (`canTurnOff`) — the INI can still say `ui = false`. Presets written by the
  previous build (`--jinja: "true"`) are healed in `ServerPage` when the
  schema arrives.
- The Server tab has **no Simple/Expert switch** any more: the essential
  card, then the defined-parameters card. The `--help` schema is loaded on
  mount (it feeds both), "Re-parse --help" and the raw dump moved into the
  modal. Editing a value commits on blur/Enter and saves immediately, as
  before — there is no Apply/Cancel, by choice.
- **The mode switch lives on the Server tab**: a `server.routerMode`
  checkbox (default ticked, persisted at `bonsai.routerMode`, absent key =
  on) in the Simple card. `routerActive = routerMode && hasRouter` is the
  single condition the whole frontend uses — it decides what `start_server`
  gets (`router` vs `EMPTY_ROUTER`), the model chips, the Models tab
  fallback button and the autostart-at-launch path. Unticking it is the
  opt-in for the single-model line: the registry is left aside, not
  modified.
- **A field the current mode ignores is not rendered at all** — no
  greying, no explanatory paragraph. `router_to_args` reads only `host` and
  `port` from `SimplePreset`, so the card leads with them (they apply to
  the server process in both modes), then the idle unload and the
  models-at-once count. Model, mmproj, `ctx`, `ngl`, `threads` and the
  reasoning control belong to the preset INI (`[*]` or `[alias]`, Router
  tab) and disappear in router mode; they come back with their previous
  values when the box is unticked. Do not re-enable them silently: the fix
  belongs in the preset, never on the CLI, which would override a per-alias
  value.
- **Server state and start/stop live in the top bar only.** They are on
  every tab, so the Server tab carries no status row and no buttons for
  them — it starts with the mode banner and the settings cards. The PID is
  not shown anywhere: host and port are what you act on.
- **A router-owned CLI flag restarts the server by itself.** `--models-max`
  and `--sleep-idle-seconds` are read when the server starts, so
  `App.setRouterCli` stops and starts it instead of leaving the user a note
  to act on. It restarts with `next`, **not** the `router` its closure
  captured — that one is the value *before* the change and the server would
  come back with the old flag (the same stale-closure trap as the preset).
  No `pendingRestart` flag and no manual restart button: nothing is left to
  apply later. `--sleep-idle-seconds` is a *server* flag and applies to a
  single-model server too, so it is shown in both modes; `--models-max`
  only exists in router mode (a single-model server has no "N models at
  once"), so its field is rendered only there.
- **The Router tab only exists in router mode**: unticking the box hides it
  from the sidebar and bounces the user off it (an effect, or the nav and
  the content would disagree). It stays visible with **no** model routed —
  that is where you tick one.
- **Explicit load/unload** (`router::load_model` / `unload_model` →
  `POST /models/{load,unload}`, body `{"model": "<alias>"}`, documented in
  the fork's `tools/server/README.md`). Loading otherwise happens on the
  first API call naming the model (`load-on-startup` in the preset is the
  other way in) and unloading on `--sleep-idle-seconds` / `--models-max`;
  these are the manual forms — preload, or free the VRAM now without
  touching the other models. The Models tab drives them per row: only a
  **routed** model has an alias the router knows, so an un-ticked one shows
  no button. In single-model mode there is no router and the model *is*
  the server: load = start the server on it, unload = stop it, never both
  on the same row.
- **NEVER let "no model selected" discard the model list**
  (`stats/activity.rs`). `choose_index` picks which model's *flat* numbers
  the Stats page shows: decoding first, else **prefilling** right now, else
  the last model that served a request, else — **single-model mode only** —
  the one target there is. The prefill step matters: the very first request
  of a freshly loaded router has nothing decoding and no history yet
  (`last_served = None`), so without it the selection fell through to nothing
  and the flat live fields were skipped — the prefill speed never appeared
  while the history (kept) did. Decode stays first, so an ongoing generation
  is never displaced by a request just starting. Covered by
  `first_prefill_is_selected_so_live_speed_shows`. A
  router that has nothing active and has not served a request since start-up
  selects **nothing** —
  and that used to `return Activity::empty(router)`, whose `models` is
  empty. The statuses come from `GET /models`, not from the traffic, so a
  fresh router lost them: no topbar chip, and the Models tab had no
  `loadedByPath` entry, hence **no load/unload button at all**. The early
  return now keeps `models` **and the history** (`Activity::empty` carried
  neither) and only skips the flat fields. Covered by
  `no_selection_still_leaves_the_model_list_intact`.
- **Single-model rows carry no alias** (`poll.rs`: `model: None` when the
  key is empty), so "the last one that served" can never match them. Without
  the `single_model` fallback above, the Stats page showed numbers while
  decoding and blanked to `—` (history table included) as soon as the
  request ended — a regression that only shows up in the non-router line.
  Covered by `single_model_stays_selected_when_idle`.
- **Command line preview**: `build_cmdline` takes the router config and
  reuses `router_to_args` + `write_preset`, so the line shown is the one
  that runs (it used to always show `--model`, even in router mode). No
  validation there — `start_server` is what refuses a preset llama.cpp
  would reject.
- **Hot reload vs restart**: everything written in the preset (exposure,
  aliases, per-model overrides, `load-on-startup`, `[*]` defaults) is applied
  to a **running** router by `GET /models?reload=1` — measured on
  `prism-b10772`: it re-reads the INI, renames/adds/removes sections and
  **unloads** models whose source changed
  (`load_models: (reload) unloading model name=alpha (source updated or removed)`).
  `RouterEditor.apply` calls `reload_router_models` after every accepted
  save, so an alias edit is served under its new name on the next request.
  `--models-max` / `--sleep-idle-seconds` are router-owned **CLI flags** and
  need a real restart: `RouterPage` shows `router.cliRestartNeeded` plus a
  restart button.

- **Windows autostart**: `get_autostart`/`set_autostart` commands (`lib.rs`,
  `ManagerExt::autolaunch`), checkbox in the Settings tab (`SettingsPage`); the plugin is
  configured with `--minimized` (hidden-to-tray start, handled in `setup`).
- **Models**: `ModelsPage` takes `selected` (single-model fallback) and
  `hasRouter` → "in use" badge and "Utiliser" only appear when no model is
  routed. Table actions stay on one line (`flex-wrap: nowrap`, see
  `.cell-actions`). Remote (download-list) sizes come from the repo tree
  endpoint (`list_remote_files` → `tree_sizes`): the `siblings` list only
  carries names. Best effort — a failed tree call leaves every size `None`
  and the list still works; the size is rendered only when known. The local
  list is `list_model_groups`, **one row per repo folder** (`group_files`:
  companions such as `mmproj`/`ngram` are not models, split parts are one
  model named by `-00001-of-`, size = folder total); `list_local_models`
  stays the raw list, unused by the frontend; the router picker reads
  `list_router_models` — the same rows minus companion-only folders (a split
  model is offered once, under its first part; the renamed ngram table is not
  a second model), and `delete_model_file`
  deletes the whole folder of a row (only itself when the file sits directly
  in the models root).
- **Backend page**: installed-backends table first (matches Models layout),
  `BackendPage` takes `preset`/`extraArgs`/`status`/`setServer` from `App` so
  switching default restarts a running server on the new binary with the
  current preset (stop-only if no model configured). The table has a **GPU**
  column, filled by probing every installed binary (`probe_devices` →
  `llama-server --list-devices`): the devices it really sees, or
  "aucun GPU" + a warning when a GPU flavor sees none (see § Windows AMD).
  A release that ships several assets of one flavor
  (`lemonade-sdk/llamacpp-rocm`: one Windows ROCm zip per GPU arch, all
  classified `hip`) shows a **Binaire** select: `assign_variants` gives each
  archive a `variant` (`gfx120X`, CUDA `12.4`) that becomes part of the
  install directory (`hip-gfx120X`), so the first zip GitHub lists can no
  longer be installed silently instead of the card's build. A flavor with a
  single asset keeps `None` and its plain directory. The default entry is a
  best-effort hint from the card name (`archHint`: RX 9000 → gfx120X, RX
  7000 → gfx110X…); the list stays editable because Windows exposes no
  reliable GPU arch without ROCm tooling.
- **Backend source shortcuts are the user's list** (`BackendPage`):
  `bonsai.sources` (localStorage) starts from the three defaults, the `×`
  next to a shortcut removes it, and a repo typed then checked is appended
  (a checked repo is one the user cares about; retyping it every session is
  not a feature). Removing the source **in use** falls back to the first one
  left, or to the built-in default when the list would be empty — never to a
  source the row no longer shows. The persisted active source stays
  backend-side (`source.json`); the list is only the shortcuts.
- **Logs**: one-line health (full JSON kept for diag), `.log` fitted to viewport.
  The view **follows the tail like a terminal**: armed on first load (the
  200-line tail opens on its last lines, never the top), it re-pins the
  `scrollTop` after every refresh while the user is at the bottom, and
  disarms as soon as they scroll up to read — scrolling back down re-arms
  it. The poll itself replaces the whole tail every 3 s, so the follow is a
  `useEffect` on the text, not an incremental append.
- **Release**: `npm run tauri build` (tsc + vite + **perMachine** NSIS → admin needed)
  to `src-tauri/target/release/bundle/nsis/*.exe`; LTO release profile, long
  compile (~10-30 min). `cargo check` is warning-free — keep it that way.

## Windows AMD: the HIP build is not self-contained, Vulkan is

Measured on `b12867` with an RX 9060 XT (16 GB), and why the Backend tab now
probes devices instead of trusting the flavor name:

- The official `ggml-org/llama.cpp` Windows ROCm asset (`win-rocm-10.0-x64`)
  ships only `ggml-hip.dll` plus the ROCm runtime (`amdhip64_7`,
  `rocm_kpack`, `amd_comgr`) — `release.yml`: *"rocblas/hipblaslt kernels
  resolve fine via PATH and are not copied"*. But `ggml-hip.dll` **imports
  `hipblas.dll`** (not delay-loaded), and the Adrenalin driver only installs
  `amdhip64_7` in `System32`. Without a full ROCm SDK the backend DLL fails
  `LoadLibrary` with `ERROR_MOD_NOT_FOUND` (126) and is simply absent.
- **Failure is silent**: `llama-server.exe` still starts, loads the model
  into RAM and answers — on the CPU. Nothing in VRAM, no error at start-up.
  `--list-devices` is the only honest signal: `(none)` for that install,
  the card for the Vulkan build of the same tag.
- So `suggested_flavor` maps AMD (`hip`) → `vulkan` **only** for
  `ggml-org/llama.cpp`; forks that bundle rocBLAS (`PrismML-Eng`) keep HIP
  (their `ggml-hip.dll` loads and lists `ROCm0`).
- Probing is per installed backend, concurrent (`join_all`), ~0.3 s each;
  `GpuDevice` carries name/description/total/free MiB. Keep it that way:
  a probe must never block a UI refresh for long, and an empty list on a
  `cpu` flavor is normal (rendered as plain "CPU", not a warning).

## Model metadata (`model_meta.rs`, v0.8)

What we know about a downloaded GGUF, cached at
`<appdata>/config/model-meta.json` keyed by **absolute path**, and shown by
the `ⓘ` button in the Models tab (`ModelsPage.panel`).

- **No local GGUF parser**: HF parses the header server-side and returns it
  as `gguf` in the model info (`?expand[]=gguf&expand[]=cardData&expand[]=tags`
  — `tags` is **not** returned unless expanded, it was silently empty).
  Populated at download time (`download_model_file`, best effort: a failed
  lookup never fails a download) or by hand from the panel (`attachRepo`,
  also used for files this app did not download). `delete_model_file`
  forgets the entry.
- **The cache is a file that outlives the binary — two rules follow.**
  `ModelMeta` carries `#[serde(default)]`: without it, adding one field
  silently invalidates *every* entry written by the previous build and all
  models lose their metadata at once. And `parse_cache` decodes **entry by
  entry**, dropping a broken one instead of falling back to an empty map:
  one bad entry (hand-edited, truncated by a crash mid-write, an array
  written as an object) used to cost every model its panel. Both are
  covered by tests; keep them that way.
- **`gguf.total` is NOT a parameter count** — it is the size in bytes of
  the one GGUF HF parsed (26.9 GB for a 25 GB file). Ignored on purpose;
  the local file size is shown instead. There is no param count available.
- **Reasoning efforts are read from the chat template**, never hardcoded:
  `efforts_from_template` looks for the guard a template needs to reject a
  bad value (`{% if effort not in ('xhigh','medium','low') %}`). `--reasoning-effort`
  accepts six values on the CLI but Bonsai 2's template raises on anything
  but three. Empty result = free text (we cannot vouch for a list), never
  a guess.
- **Levels and switch are different features, and a model has one or
  both.** `reasoning` (from `enable_thinking` / `<think>`) is true for
  both shipped models; `efforts` is only for the 27B. **9B (`dflash`)
  never names `reasoning_effort`**: it reasons, and all its template
  offers is `enable_thinking` (on by default). So `ReasoningControl`
  shows a level list when there is one, the on/off switch when the model
  has that, free text only when we know nothing. Both knobs are template
  kwargs, not llama-server options. **One component, one form**: a single
  line prefixed `activation` / `niveau` with the level pushed right, used
  identically by the Server tab's field and by the Router tab's per-model
  row (both supply the `server.reasoning` field label, and the component
  emits only `<span>`s — nested `<label>`s are invalid). No `compact` flag:
  a second form is a second thing to keep in sync.
- Both knobs travel as `--chat-template-kwargs` (single-model,
  `preset_to_args` assembles only the keys that are set) or a
  `chat-template-kwargs` override in `[alias]` (router, per model —
  `RouterEditor.writeKwarg`, which **merges** into the existing JSON
  instead of clobbering it, and refuses to touch an unparseable one).
  Empty = say nothing, the template applies its default.
- `tools` / `vision` are template signals, not proofs: a vision-capable
  template still needs a projector GGUF (the pill says so).

## Conventions / observed pitfalls (do not reintroduce)

1. **Tauri v2 = camelCase invoke args**: the macro generates `rename_all = "camelCase"`
   (`download_url` → `downloadUrl`, `extra_args` → `extraArgs`). Nested struct
   fields (`SimplePreset.model_path`) stay snake_case (direct serde).
2. **`llama-server --help` format**: **column-0** options (`-t, --threads N  desc`,
   multiple aliases, `N`/`START END`/`KEY=TYPE:VALUE,...`/`<..>`/`{a,b}`/`[a|b]` values),
   descriptions continued on **indented lines** (incl. `(env: …)`), `----- xxx -----`
   sections. Never treat an indented line as a section or option.
   The parser is tested on a real excerpt + validated on a full `--help`
   (4 sections, 251 options). `parse_help` strips a possible BOM.
3. **Tray created in code only** (`TrayIconBuilder`): do not add `app.trayIcon`
   to `tauri.conf.json` (double icon otherwise).
4. **Rust `"\` at end of line eats ALL following indentation**: in multiline test
   fixtures, use real newlines (no `\`).
5. `cargo`/`tsc` output goes to stderr: PowerShell shows `NativeCommandError` even on
   success — judge by `test result: ok` / `Finished`, not by pipe exit code.
6. Frontend: no Tailwind (handmade CSS `src/styles.css`, "native utility" style,
   light/dark via `prefers-color-scheme`). Windows case-insensitive files:
   do not create `App.css` + `app.css` (same file on Windows).
7. **NEVER mutate a ref/state inside a `setState` updater**: StrictMode replays
   updaters in dev → emptied history while the backend recorded (`seenKeys`
   inside `setHistory`, Oct 2026). Filter BEFORE, keep the updater pure.
8. **Every dev rebuild restarts the app**: backend memory + React state wiped.
   Do not read a counter restarting at 0 as a bug. HMR can also desync hook/page
   (`undefined` props) → clean restart in that case.
9. `poll_activity` takes `AppHandle` as 1st param (injected by Tauri, invisible to
   the frontend) to resolve the log path. Frontend `invoke` unchanged.
9b. **Never hold a `MutexGuard` across `.await`** in a Tauri command: the
   future stops being `Send` and the build fails with
   `future cannot be sent between threads safely`. `poll_activity` does every
   HTTP call first, then takes the locks for a purely synchronous section.
10. **Never save config on keystroke**: the router config is persisted by the
    backend, which validates it and rewrites the preset. Free-text fields
    (`alias`, override values) go through `DeferredInput`, which commits on
    **blur or Enter** (Escape abandons). Per-keystroke commits froze the
    field and surfaced half-typed values as errors (an empty alias reads
    "invalid"). `DeferredInput` keeps the draft in local state and follows
    external updates only while not focused.
10b. **`fetch_schema` is cached** (`help_parser::SCHEMA_CACHE`, keyed by the
    binary path): it spawns `llama-server --help`, which is far too slow to
    run on every commit. `set_default_backend` invalidates it — a new binary
    may know options the old one did not.
10c. `shell` tool: commands with `$env:…` or quotes must go through a `.ps1` file
    (via `write`) run with `powershell -NoProfile -ExecutionPolicy Bypass -File …` —
    inline escaping breaks (e.g. `Select-String` with `|`/`\k`, `-split`/`-match`
    with `"…"`). `Get-Content …log | Select-String`: prefer
    `Where-Object { $_ -match '…' }` in a script, or `findstr`.
11. **Icons**: `src-tauri/icons/icon.ico` is linked into the exe via `resource.rc`
    generated by `tauri-build`, but the build script does **not** rerun when the
    `.ico` changes (only `.rs` triggers it). After `npx tauri icon …`: `cargo clean -p
    bonsaicpp-manager` to force `resource.lib` regeneration, otherwise the exe keeps
    the old icon. Check: `[Drawing.Icon]::ExtractAssociatedIcon($exe)`.
    The Windows icon cache may also show a stale icon (taskbar/tray).
12. **`--help` parser**: only `N` (llama convention) yields `Int` — any other
    uppercase value name (`TYPE`, `STRING`…) is `Text` (a number field breaks input,
    e.g. `--cache-type-k TYPE` expects `f16`). A numeric default already decides
    int/float when present. Bare comma-separated lowercase lists
    (`--spec-type none,draft-simple,…,ngram-cache`) are `Enum`; uppercase
    placeholders (`N0,N1,…`) and `<…>` patterns (`<dev1,dev2,..>`) stay `Text`.
    Very long value lists wrap onto a column-0 continuation line starting with
    `,` — it is appended to the pending value, not dropped (otherwise the flag
    degrades to `Bool`).
13. **Windows child processes must not flash a console**: every
    `std/tokio::process::Command` (`nvidia-smi`, `powershell` WMI probe,
    `llama-server --help`, `netstat`, `tasklist`, `taskkill`) needs
    `creation_flags(0x08000000 /* CREATE_NO_WINDOW */)` via
    `std::os::windows::process::CommandExt` (cfg-gated). The release binary is
    `windows_subsystem` (no console), so any child without the flag pops a
    visible terminal — invisible in `tauri dev` (console subsystem, inherited).
    The `llama-server` spawn itself uses `DETACHED_PROCESS | CREATE_NO_WINDOW`.
14. **GPU VRAM (topbar)**: `gpu::gpu_memory` command. Adapter identity + totals
    via DXGI (in-process, all vendors incl. AMD where `rocm-smi` doesn't exist
    on Windows); **usage via PDH `GPU Adapter Memory(*)\Dedicated Usage`**
    (English counter names, locale-independent) — DXGI `CurrentUsage` is
    per-process (our own ~0), NOT adapter-wide. Totals summed over adapters;
    richest one named (WARP skipped). Polled every 5 s with `serverStatus`
    (`App.tsx`), hidden if the query fails.
15. **Tray icon state**: colored while the server runs, gray when stopped
    (`tray_icon::refresh_tray_icon`, `TrayIconState`). The gray variant is
    derived at runtime from the app icon (luma) — no second asset. Updated in
    `start_server` / `stop_server_impl` / every `server_status` return (covers
    crash + orphan adoption); no redundant `set_icon` (polled every 5 s).
    State is tri-state (`None` = unknown) so the launch-time gray applies.
16. **Server autostart at app launch**: `bonsai.autostartServer` localStorage
    flag, checkbox in the Settings tab (`SettingsPage`), acted on once at mount
    (`App.tsx`, `autoStarted` ref for StrictMode) — skipped if a server is
    already running (orphan) or no model is configured.
17. **i18n (FR default, EN)**: frontend via `react-i18next`
    (`src/i18n/fr.json` reference, `en.json`, `index.ts`; init imported in
    `main.tsx`). Language resolution: `localStorage "bonsai.locale"`, else
    `navigator.language` (EN OS → EN), else FR; `<html lang>` synced.
    Switcher in the Settings tab (`SettingsPage`, `<select>`) persists + pushes to the
    backend (`set_app_language`, tray menu relabel). `npm run i18n:check`
    (`scripts/i18n-check.mjs`) fails on key mismatch — run it when touching
    strings. New language = copy `fr.json`, register in `resources` +
    `supportedLngs` + `LOCALES`. Number/date formatting via
    `numLocale()` (`api.ts`), never hardcoded `fr-FR`. French uses proper
    accents. Backend (`src-tauri/src/locale.rs`): `Lang`/`AppLang` state,
    `tray_labels`, `Msg` table for every user-facing error (technical `{e}`
    suffixes stay raw); commands take injected `AppHandle` to resolve the
    lang (invisible to the frontend); persisted `lang.txt`, else OS locale
    (`sys-locale`) at startup. Tray tooltip is frontend-built (`useStats`):
    decode active → speeds, else `tray.ready` ("Bonsai prêt").
18. **Sidebar order** (`App.tsx`): Backend → Serveur → Modèles → Routeur →
    Statistiques → Logs → Paramètres → À propos (dependency order: the
    backend provides the binary, the server runs it, then the models it can
    serve, then how they are routed).
19. **Settings tab** (`SettingsPage`): **app** preferences only — autostart
    at login, server autostart at launch, language (`<select>` over
    `LOCALES`, extensible), stats polling interval (`bonsai.pollMs`, idle
    only; 0.5 s while generating), tray tooltip toggle (`bonsai.tooltip`).
    Router knobs (`models_max`, `sleep_idle_seconds`) live on the **Router**
    tab, not here. Nothing settings-like lives in the sidebar footer
    (removed), the Server tab, or the Stats tab.
20. **Commits**: messages in English, with an `openchamber` co-author trailer:
    `Co-authored-by: OpenChamber`. Applies from `a00f998` onward (earlier
    commits predate the rule and are left untouched).
21. **A modal focuses its first control once, on `open`** (`ParamModal`).
    Never put the `focus()` in an effect that also depends on `onClose` or
    another inline callback: both callers pass a lambda, so every parent
    re-render (the App-level `useStats` poll runs every 0.5–5 s) re-ran the
    effect and stole focus from the field being edited, sending it back to the
    parameter search box so a value could not be typed. Focus effect keyed on
    `[open]`; the Escape listener keeps `[open, onClose]` (re-registering has
    no visible side effect).
22. **Icons & charts (UI refresh, "Évolution douce")**: `src/lib/icons.tsx`
   (`Icon`, inline SVG stroke icons, decorative `aria-hidden` — always paired
   with a text label or an `aria-label`). Never put an icon inside `.wload`
   (its fixed-width sizer owns the layout). The Stats curves are hand-drawn
   SVG (`pages/StatsChart.tsx`, no chart dependency), fed by `useStats.live`:
   a ref-held 60 s ring published with a plain `setState` in `poll()` —
   never accumulated inside a setState updater (#7). Prefill and decode are
   drawn on separate rows with their own scales (a prefill is ~20× a decode;
   one shared axis would flatten it). Theme still follows Windows
   (`prefers-color-scheme`); series colours are the `--series-*` tokens.
   The Stats page is **not** `.fill` any more: the chart pushed it past the
   viewport height and the history card (the only compressible child)
   collapsed to zero height — count in the title, no rows. It scrolls as a
   normal page; `.tblscroll` keeps its own capped scroll.
