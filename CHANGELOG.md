# Changelog

All notable changes to Zenshi are documented in this file.
Full release downloads and platform installers are published on [GitHub Releases](https://github.com/Zenshi-dev/zenshi/releases).

## [0.1.51] - 2027-01-02

### Added
- Choose swarm and subagent models by provider name and model shorthand. Inspect available routes and reasoning levels before assigning work. Change the effort for a worker group without changing its model (#228).
- Keep work details collapsed while a reply is streaming with an optional Appearance setting. Expand any step when needed (#230).

### Fixed
- Swarm member lists and board updates identify the provider and model when available (#229).
- A corrected worker route can resume an assignment that failed to start. Single-worker continuations accept empty batch defaults (#231).
- Explicit assignments take precedence over the conversation’s swarm choice, then global worker defaults. Keep changes made during session startup (#232).
- Responses API: preserve encrypted reasoning across tool calls and reopened conversations on the original route. Handle unsupported replay and persistent options independently, before any output is committed.

## [0.1.50] - 2027-01-02

### Added
- Manage isolated worktrees from the project menu. Inspect disk use, set a creation limit, reclaim idle orphaned workers and open a checkpoint on a new branch. Optional dependency reuse uses independent compressed copies on NTFS or block cloning on supported volumes (#201).

### Changed
- Manage Conversations shows the selection count once and groups Archive and Delete after you select a conversation. Permanent deletion still requires confirmation (#157).

### Fixed
- Installing a community plugin shows one installed entry with its actual version and enabled state (#209).
- Reinstalling a plugin refreshes its settings and local code without restarting the desktop app (#210).
- Confirmed delegated tasks can proceed to tool review without asking you to repeat the request. Review the same operation from either conversation under the recipient’s permissions (#211).
- File menus near the composer stay within the conversation. All actions remain reachable in short and split windows (#212).
- Switching conversations immediately after editing keeps the latest unsent text (#213).
- Archiving every chat moves the active selection to an open conversation or a new blank one. The last archived chat can then be deleted after confirmation (#214).
- Setting the parallel tool limit to zero now behaves like leaving it blank (#215).
- Expand a Read result to see all returned lines, then collapse it again (#216).
- File mentions contribute one copy of each excerpt to the model request (#217).
- Memory & Rules keeps unsaved drafts separate when switching projects, including when choosing the current project again (#218).
- Changes to the Swarm worker limit apply to open conversations without interrupting running workers (#219).
- A worker name conflict rejects the batch before any new worker starts (#220).
- New chats respect the automatic context compaction setting. Manual compaction remains available (#221).
- Image reads now pass image content to supported model requests. Unsupported image formats are reported explicitly (#222).
- Clarification cards close when their request expires, and late answers are rejected (#223).
- Resuming a paused swarm continues the interrupted coordinator and workers before their queued tasks. Completed work stays finished (#224).
- Discarded swarms show all members offline. Pause is disabled when there is no active or queued work (#225).
- If a shell closes its input pipe, the command reports the write failure and subsequent commands can use a fresh shell (#226).
- Maximum reasoning uses the highest supported effort for the selected model and endpoint, including MiniMax M4 and DeepSeek V4.1. Changing models keeps the original selection (#227).

## [0.1.49] - 2027-01-02

### Added
- The conversation model picker groups models by provider in the order set in Settings. Search for a provider or a model, or fold groups you don’t need (#205).
- Pause a provider or selected API keys until a time you choose, or resume them manually. Pauses survive restarts and leave your primary key and model settings intact (#204).

### Fixed
- Computer Use can list apps and windows and inspect a window for the first time even when the model fills in unused fields (#208).
- The title bar’s Split, Copy, Fork and Plugins menus stay open as you move into them and fit within smaller windows (#207).
- Changing a provider’s API protocol or base URL keeps its position in Settings and the conversation picker (#206).
- Turning a provider back on keeps previously disabled models off (#204).

## [0.1.48] - 2027-01-02

### Added
- A [workspace backend](./docs/WORKSPACE-BACKENDS.md) can prepare isolated checkouts for the desktop and swarm workers. The optional reflink backend shares disk blocks on supported filesystems and falls back to Git elsewhere (#201).
- Duplicating a conversation takes a separate copy of its swarm, board, plan, saved worker history and queue. Unfinished work stays frozen until you start it in the copy (#202).

### Changed
- The desktop now runs on Electron 45. Automation and plugin panels load when opened (#122).

### Fixed
- Empty-only selection in Manage Conversations includes unused chats restored from earlier releases. Drafts, open chats and previous activity stay protected (#203).
- Editing a long project skill keeps the entire file (#186). Saving uses the original skill path, so names such as `report_daily` and `report-daily` stay distinct (#187).
- When a worker retires before it gets a slot, the swarm keeps its unstarted group assignment available (#188).
- A fork survives a restart even if you haven’t sent another message (#189). Forking on a user message keeps that message in the next model request (#190).
- Undo uses the selected turn’s file history, including for a replacement reply (#191) or a queued follow-up (#192).
- Changes recognizes Windows short paths. Reverting a hunk restores deleted SQL comments (#193), unstaging a rename clears both paths (#194), and staging a bracketed route leaves matching siblings alone (#195).
- If a background response finishes after the stream disconnects, the recovered answer includes the missing text without repeating the part already shown (#196).
- Gemini tool calls retain their signatures in follow-up requests (#197).
- Background input and Stop target the selected task across chats (#198). Stopping a scheduled run cancels its prompt and preserves its final status (#199).
- Exiting a terminal leaves the other tabs and their output available when you return to the panel (#200).

## [0.1.47] - 2027-01-02

### Added
- Drag models into failover order (#156). Each routing group can turn off failover and keep its selection strategy (#164).
- Choose which models each API key can use. Keys keep their individual concurrency limits (#165).
- Conversations in the same trusted project can exchange messages. You can authorize other projects and separately choose whether to accept tasks automatically (#158).
- The agent can check its own context usage and remaining window on demand (#160).
- Stop can pause the current conversation’s swarm and keep queued assignments for later (#162).

### Changed
- Manage Conversations shows active and archived chats. Select several to archive or delete, or filter for empty conversations (#157). Deleting one chat opens a separate confirmation dialog (#163).
- Each new chat outside a project gets its own Scratch folder. Existing chats keep their paths (#161).
- MCP settings accept JSON and separate timeouts for discovery and tool calls. Testing a connection shows where it failed (#159).

### Fixed
- Conversations past the first 80 survive a restart. The desktop also checks local journals for chats missing from older indexes (#181).
- Quick Entry stays in the displayed project when the current chat is busy (#184). Removing a project switches an empty chat to the matching workspace without moving its draft or files (#185).
- Open files stay tied to their original workspace when you switch chats (#166). Renaming a folder updates the paths of open tabs (#176).
- Saving checks for changes on disk (#169). Edits made while a save is in progress stay marked as unsaved (#170).
- The editor preserves supported encodings and line endings. Files that look like GBK or GB18030 open read-only to avoid corrupting the original (#168).
- Git actions target the selected files when a project starts in a subfolder of a repository (#167).
- Screenshots sent during a reply reach the model (#173). Removing a queued message with pasted text cancels that exact message (#174).
- Shift-click Send switches delivery mode for one message (#178). Retrying a reply keeps the next draft and its attachments (#175).
- Markdown exports include pasted text even when it is the entire prompt (#177). Escaped pipes stay in their table cells (#172).
- The swarm board shows new reports as the log grows and lets you browse older ones (#171). Workers show as busy when they take another assignment (#179).
- Adding a model preserves nested and manually selected routing groups (#180).
- RPC and ACP reject malformed parameter lists and keep notifications silent (#98).

## [0.1.46] - 2027-01-02

### Added
- Plugins can add actions to the sidebar, its footer, and the project and conversation menus (#147).
- New conversations reuse an unused blank in the same workspace. You can select archived conversations for deletion and review the count before confirming (#154).
- Open a local plugin’s folder from its source details (#155).

### Changed
- Computer Use: a single line shows what Zenshi is doing. Stop stays visible. Hover for the current action or the available shortcut.
- Dragging a provider or model moves the card with the pointer and shows where it will land (#150).
- File lists use the conversation width and keep filenames on one line. The routing hub follows your mascot preference (#151).

### Fixed
- Long conversations can finish compacting when a summary request stalls. Ordinary chat retry settings are unchanged (#146).
- Live routing shows the conversations making requests and updates their names as they change (#148).
- Sending a message to another conversation recognizes more ways of naming the other window and ignores empty reply references (#149).
- Repeated failures from the same MCP tool now prompt a correction and pause the task if the error persists (#152).
- Settings leave the window controls accessible even at the smallest supported window size (#153).

## [0.1.45] - 2027-01-02

### Added
- Drag providers and models into order. The arrow controls still work (#134).
- Choose routing groups for subagents and swarm members, and limit groups to specific roles (#141).
- Set connection headers, proxy, request rates and concurrency for individual keys (#144). Each model can override its provider’s default concurrency. New models inherit connection settings (#145).
- Resize the live routing window (#140) and expand a model to see which keys are active, cooling down or returning errors (#142).
- Find shared skills in `~/.agents/skills` and project `.agents/skills` (#136). The bundled `zenshi-development` guide covers plugin development and troubleshooting (#137).
- View recent releases offline in About Zenshi (#138).

### Changed
- Swarm workers can take another assignment after completing a task (#135).
- Computer Use: the screen border adapts to display size. Distinct icons show when Zenshi is looking, waiting for approval, thinking or acting. Stop remains available throughout.
- Desktop layout: rectangular controls use continuous corners. Context compaction progress appears in the conversation and no longer takes up space above the input.

### Fixed
- Disabling a plugin removes its actions across sessions. Re-enabling it restores them without a restart (#130).
- Copying a chat selection preserves the full text, including indentation and trailing lines (#131).
- Plugin settings, popouts and the SDK receive the provider display name (#132). Local installation recognizes `zenshi-plugin.json` (#133).
- Starting a goal in a new conversation displays the first turn and any errors (#139).
- Choosing Follow main conversation clears a swarm member’s previous fixed model (#143).

## [0.1.44] - 2027-01-02

### Added
- Conversations on the same desktop can exchange messages and tasks. Open **Session collaboration** from the sidebar to review requests, pause delivery, or manage trusted and blocked senders. Tasks and cross-project messages always ask first. A task never grants permission to run a command or edit a file (#93).
- Computer Use now connects the desktop agent to the native controller. The screen border shows when Zenshi is observing, waiting or operating. **Stop now** cancels managed input for the rest of that turn. Esc appears only when available. External automation may continue independently (#124).

### Fixed
- A provider refresh keeps the model selected for each conversation. The details show the endpoint that answered. Unavailable pinned endpoints require a new choice (#123).
- Automatic reasoning mode can retry with standard reasoning on the same endpoint after an explicit compatibility rejection, preserving the configured effort and avoiding replay after output begins (#125).
- Text entry checks the focused control and sends literal text without modifying the clipboard or assuming a keyboard layout (#126).
- The subagent panel shows conversation names and marks the shared view when enabled (#121).
- Pinned plugin actions honor custom settings IDs and default menu visibility. User overrides still take precedence (#114).
- Plugin settings wait for a successful save before showing confirmation. Failed edits remain available for retry (#127).
- Plugin actions and draft readers share the latest accepted revision. Session lookups reject unrelated IDs (#128, #129).

## [0.1.43] - 2027-01-01

### Added
- **Session-Level Compaction Status Strip (#119):** Added per-session `compactionStatusBySession` tracking (`idle | running | done | error | skipped`) with an independent status strip directly above the Composer (shimmer while running, before/after token summary when done, clear skip/error reason, dismissible). Sidebar session rows now prioritize `正在压缩` / `Compacting` while running, and the context usage popover notes `自上次回复后已压缩` until the next assistant reply. Manual compact and `/compact` are strictly disabled/blocked with clear inline guidance while a reply is streaming, awaiting approval, or already compacting.
- **Surgical Windows Sandbox Workspace Repair Command (#117):** Added `sandbox.repair` JSON-RPC method, `zenshi-native sandbox-repair`, and `zenshi sandbox repair [path] [--json]` to remove only Zenshi's exact derived capability SID ACE and explicit `Low Mandatory Level` label from previously affected workspaces without modifying unrelated ACLs.

### Fixed
- **Windows Sandbox Workspace Integrity Persistence (#117):** Added pre-grant SACL/DACL snapshotting and refcounted RAII restoration (`WorkspaceCleanupGuard`) in `sandbox_win.rs` so exiting a sandboxed command (normal exit, timeout, error, or consecutive runs) always revokes Zenshi's capability SID ACE and restores the original mandatory label SACL instead of leaving `Low Mandatory Level:(OI)(CI)(NW)` on the workspace and inherited executables. Fixed a non-elevated `ERROR_PRIVILEGE_NOT_HELD` (1314) edge case on consecutive runs by clearing labels with `UNPROTECTED_SACL_SECURITY_INFORMATION`.
- **Subagent Explicit `model` Validation & Telemetry (#118):** Added `strictModelMatch` and `UnrecognizedModelError` to `SmartRouter` (`resolveExplicitModelReference`, `listValidModelReferences`, `hasModelReference`) while keeping default/unspecified fallback behavior unchanged. When `invoke_subagent` receives an explicit `model` that matches no registered routing group, enabled endpoint ID, `model/<endpoint.id>`, or non-empty `auto/<model>` pool, it now fails immediately with an actionable error listing valid IDs instead of silently falling back to the default group. Subagent telemetry and `SubagentsTab` now distinguish `requestedModel` from actual `resolvedEndpointId`.
- **Swarm Goal CSS Truncation on Small Laptop Screens (#120):** Moved `h1, h2, h3` base `text-wrap: balance` and `letter-spacing` rules inside `@layer base` in `design-tokens.css` so Tailwind `@layer utilities` `.truncate` rules properly take effect across the app. Made the Swarm goal header single-line truncated by default and click-expandable inside a capped `max-h-36 overflow-y-auto` box so long goals never push the tabs or topology graph off-screen.

## [0.1.42] - 2027-01-01

### Fixed
- **Plugin Marketplace System Proxy & Mirror Fallback:** Injected Electron `net.fetch` into `WorkspaceService` (`marketplaceFetch`) so marketplace index, pre-built tagged catalog, and live GitHub discovery requests automatically respect OS/system proxies just like auto-update checks. Added jsDelivr mirror fallbacks for both `main/index.json` and `dist/tagged.json`, and surfaced real error messages instead of silently displaying stale cache when sync fails.
- **Swarm Right-Hand Pane Flickering (#116):** Stored Swarm overview snapshots per session (`swarmBySession`), guarded against transient empty reads and strictly older out-of-order responses, added request sequence gating to `handleRefreshSwarm` and session-switch refreshes, and stopped empty snapshots from overwriting `swarmOwnerByCwd` in the main process.

## [0.1.41] - 2027-01-01

### Added
- **Swarm Batch Member Model Editor & Pause/Resume Controls (#109):** Added a compact 3-button action bar (`编辑成员模型` / `暂停蜂群` / `恢复蜂群`) and a searchable grouped provider→model batch editor modal inside `SwarmTab` (zero native `<select>` elements), plus `pauseAll`, `resumeAll`, and `updateMemberModels` on `SwarmRuntime`.
- **Real-Time 2-Line Thinking & Activity Summary (#104):** Added zero-LLM `extractLiveActivitySummary` in `ChatCanvas` rendering a live `└ ...` activity line beneath the thinking timer using active tool summaries or live thinking phrases (0 extra tokens, collapses on settle).
- **Pre-Built Community Plugin Catalog & Auto-Discovery:** Added `fetchPrebuiltTaggedCatalog` (`dist/tagged.json`, 48h freshness check with seamless live GitHub Search API fallback and descriptive 403/429 rate-limit messages). `PluginsView` now auto-syncs community plugins once on open and clearly badges auto-discovered repositories as `Community · Unreviewed`.
- **Pinned Composer Action Context Menu & Menu Deduplication (#114):** Added optional `settingsActionId` and `hideMenuWhenPinned` metadata plus a right-click / `Shift+F10` host context menu on pinned toolbar actions (with associated Settings, Hide/Show in `+` menu, and Unpin).

### Fixed
- **SSE `response.failed` Client-Clock Fallback (#115):** Extended `canRecoverStreamError` and persistent-rejection checks to handle HTTP 200 SSE `response.failed` / `error` frames so `client-clock` fallback triggers identically to HTTP 400 responses.
- **IME Composition & Popup `Enter` Guard (#107):** Added `isComposingRef` + 80ms `compositionend` guard and `/` `@` popup `Enter` interception so candidate selection never accidentally sends messages.
- **Composer Plugin Draft & Undo Safety (#110, #111, #112):** Invalidated plugin draft undo records on submit with post-edit verification (#110); unified per-session draft version counters across typing, submit, queue, steer, and external updates so late async actions never restore stale text (#111); shared snapshot/selection/version validation with `PluginSettingsPanel` so invalid or stale `replaceSelection` calls never overwrite whole drafts (#112).
- **Plugin `slots` and `mascots` Forwarding (#113):** Preserved `slots` and `mascots` alongside `actions` in desktop `plugins.listComposerActions` IPC responses.
- **Swarm Default Delegation Model Resolution (#106):** Synced `delegationEndpointId` through `router.configure`, preserved live fallback for sessions without explicit overrides, and rendered the effective resolved model instead of raw internal `group/g-xxx` routing IDs.
- **Computer Control Permission Button State (#105):** Disabled the request button with a muted `Granted` state once already authorized, and added loading + inline `role="status"` feedback otherwise.
- **`ErrorBoundary` Copy Fallback (#103):** Added an offscreen `<textarea>` `execCommand("copy")` fallback for restricted Electron origins and reported copy failures explicitly.
- **Downloaded Update Button Copy (#102):** Displayed `重启并更新` / `Restart to update` consistently across `AboutAppTab`, `Sidebar`, and `TitleBar` whenever an update is downloaded and ready.

## [0.1.40] - 2027-01-01

### Added
- **Layered `ErrorBoundary` Isolation & Crash Recovery (#101):** Added a reusable `ErrorBoundary` component with `resetKeys` auto-recovery, collapsible stack details, Copy/Retry/Close/Reload controls, and `lazyWithRetry` transient chunk-load retry wrapping the root `<App />`, `<LazySettingsView>`, and `<LazyAuxPane>`. Added a cooldown-guarded `render-process-gone` reload handler on the main window so transient renderer failures never leave a blank black screen.
- **Explicit Sidecar Resource Path Propagation (#100):** Passed `ZENSHI_RESOURCES_PATH` into spawned sidecar child processes and prioritized it inside `resolveSidecarPackageCandidates` and `resolveBundleEntryCandidates` so packaged plugin-host/skills/bundle resolution never relies solely on chunk depth.

### Changed
- **Refined Favorite `/` Commands Inside the `+` Menu:** Moved favorite commands out of the main composer toolbar into the `+` menu as a clean top quick-action list plus a single-panel drill-in view (`Pinned` / `All`). Replaced square checkboxes with subtle borderless `Star` pin toggles for cleaner desktop aesthetics.

### Fixed
- **Defensive `SettingsView` Initial Render Guards (#101):** Added null-safe guards across initial `SettingsView` settings slices to avoid intermittent crashes when opening Settings.

## [0.1.39] - 2027-01-01

### Added
- **Full Dual-Mode Persistent Reasoning (#96):**
  - Added `persistentReasoningMode` (`"auto"` | `"hosted"` | `"client-clock"`) and `persistentReasoningDeadline` across IR, `SmartRouter`, `ZenshiAgent`, and `runAgentLoop`;
  - Added `retrieveOpenAIResponse` and `pollBackgroundResponse` to automatically poll early-closing `in_progress` / `queued` hosted background Responses streams to completion while respecting `AbortSignal`;
  - Added a real abortable client-side `clock_sleep` tool (dynamically attached only when persistent reasoning is enabled outside pinned `"hosted"` mode, keeping the base prompt + 4 core tools at 692 tokens) with developer deadline injection for compatible Responses endpoints.
- **Favorite `/` Commands & Modes Button (#95):** Added a compact bookmark button next to the model selector in the composer toolbar with a persistent (`localStorage`) popover for pinning, quick-inserting, and managing favorite `/` commands and modes across all 30 locales.

### Fixed
- **Responses Persistent Reasoning 400 Compatibility (#96):** Replaced the single coarse compat retry flag with per-field rejection classification (`background`, `hosted_clock`, `persistent_param`). Endpoints rejecting `background` retry once without `background`; endpoints rejecting hosted `clock` or `experimental.persistent` never resend rejected fields — in `"auto"` mode with a client `clock_sleep` tool they transition visibly via `route:hop` to `client-clock` mode, and otherwise fail loudly with non-retryable `UNSUPPORTED_PERSISTENT_MODE`.
- **Single Tool Guard Fail-Closed Consistency (#97):** Ensured `composeToolGuards` wraps a single guard so thrown errors deny fail-closed identically to multi-guard compositions.
- **CLI Missing Option Value Validation (#94):** Rejected missing or option-like values for value-taking CLI flags instead of silently consuming the next flag.

## [0.1.38] - 2027-01-01

### Added
- **Swarm Worker Reasoning Effort (#89):** Exposed optional `reasoningEffort` (`none` / `low` / `medium` / `high` / `xhigh` / `max`) on `swarm` `add` calls, persisted per member and decoupled from model selection so setting effort never pins or alters the worker model.
- **Deterministic Compaction Anchor Index:** Added a zero-LLM mechanical anchor index (4,000-char round-robin budget) carrying exact PR/issue numbers, commit SHAs, branches, file paths, errors, handles, and URLs across compactions, paired with verbatim rule preservation guidance in the structured summary prompt.
- **Output-Reservation-Aware Compaction Policy:** Added `computeCompactionPolicy` to subtract active request output reservations before computing proactive compaction thresholds and recent-tail budgets.
- **Memory Consolidation Circuit Breaker:** Added a per-turn 3-failure terminal stop on failing memory mutations (reset automatically on each new turn) to prevent repeated retry loops while keeping read/history access intact.
- **Adaptive Swarm Rate-Limit Backoff & Uncapped Defaults (#91):** Switched Swarm concurrency defaults from `8` to unlimited (`0`), removed artificial `32` / `100` UI and RPC caps, added per-model AIMD throttling that activates only on real `429` / quota responses and recovers automatically after consecutive successes, and surfaced an inline concurrency badge + quick-edit popover in `SwarmTab`.

### Fixed
- **Streaming Auto-Scroll Reliability (#88):** Separated stick-to-bottom (`70px`) and jump-button (`100px`) thresholds, locked `overflow-anchor: none` while following, guarded programmatic scroll targets, filtered `ctrlKey` / horizontal / nested-container wheel events, and preserved follow state across layout shrink without user intent.
- **Conversation Prose Width Alignment (#90):** Removed 6 hardcoded `max-w-[65ch]` / `max-w-[68ch]` caps in `ChatCanvas` so prose, lists, and thinking text cleanly follow the configured `--zenshi-col-max` width across all layout presets.
- **Standard RFC 9110 `User-Agent` Attribution (#92):** Replaced the hardcoded `Zenshi/0.1.13` header with a dynamic `zenshi/{version} (+https://github.com/Zenshi-dev/zenshi)` identity read from package metadata, stopped sending non-standard `X-Title` / `HTTP-Referer` globally by default, and kept `request:beforeSend` plugin overrides intact.

## [0.1.37] - 2027-01-01

### Added
- **Cross-Platform Computer Use Subsystem:** Added a full clean-room desktop automation stack with:
  - 15-action `computer` tool (`list_apps`, `list_windows`, `get_window`, `launch_app`, `activate_window`, `get_window_state`, `click`, `press_key`, `type_text`, `scroll`, `set_value`, `drag`, `perform_secondary_action`, `start_audio_recording`, `stop_audio_recording`) backed by real native OS input/capture paths (`win32` Win32/UIA + `desktopCapturer`, `darwin` AppleScript + `desktopCapturer`, `linux` `wmctrl`/`xdotool` + `desktopCapturer`);
  - Security & policy engine enforcing mandatory blocked apps/OS shortcuts (`Win`/`Meta`/`Cmd`), lock-screen detection, 4-tier confirmation taxonomy, X11 keysym normalization, observe→act→refresh state invalidation, single-active-request mutex (`-32000`), and 300s approval bridge with atomic persistence at `~/.zenshi/computer-use/config.json`;
  - Execution-scoped global `Escape` emergency-stop hotkey, transparent click-through overlay HUD window, floating PIP status badge, in-chat approval card (`Deny` / `Allow this conversation` / `Always allow this app`), and a dedicated **Settings → Computer Use** management page.
- **Compact Grouped Artifact Card Stack (#86):** Replaced tall vertically stacked per-message artifact cards with a compact `ResourceCard` + `file-card-stack` container (`role="group"`, `44px` rows, `32×32` semantic tinted icon boxes, `type · .ext` metadata, hover/focus `...` overflow menu with browser/editor/copy actions), displaying up to 5 items by default with a `N more files` / `Show less` disclosure toggle.

### Fixed
- **Compaction `AbortSignal` Propagation & Wedged Session Recovery (#83):** Passed `AbortSignal` through `runCompaction`, `createLlmCompactionSummarizer`, auto/overflow compaction, and manual `compact()` with an immediate abort race (leaving the 9-section structured handoff prompt untouched). Invalidated wedged remote session handles on abort timeout or `already running` errors so subsequent turns recover cleanly, and deduplicated `transient_retry_2:TTFT_TIMEOUT` banners.
- **Aborted Compaction Timeline Status (#82):** Added `"cancelled"` and `"error"` states to `CompactionStepRow` and reconciled orphaned `running` compaction segments on `session.abort`, turn completion, and error paths so `Compacting context…` never lingers after stopping.
- **Sticky Code Block Header Clearance (#84):** Moved `CodeBlockView`'s opaque sticky header to `top-8 z-[21]` with subtle shadow so it clears the `h-8 z-20` top scroll fade gradient cleanly.
- **Themed Memory Workspace Switcher & Dark-Mode Select Fallback (#87):** Replaced the native `<select>` in Memory & Rules with a custom dark/light-aware popover listbox and added semantic `select, option` CSS fallback colors.
- **Sidebar Project Label Consistency:** Replaced the remaining hardcoded `工作区` / `Workspaces` labels in `Sidebar.tsx` with `t("sidebar.projects")` (`项目` / `專案`).

## [0.1.36] - 2027-01-01

### Fixed
- **Cross-Locale CI Test Determinism:** Fixed the `I18nProvider` prop (`locale` → `mode`) in the `#68`–`#78` regression test so CI passes identically on both English and Chinese OS locales. Ships all `v0.1.34`–`v0.1.35` fixes and features (#68–#79, slimmed `app.asar`, and sidebar `项目` label).

## [0.1.35] - 2027-01-01

### Fixed
- **Release Lockfile Sync:** Synchronized `pnpm-lock.yaml` with the `v0.1.34` desktop `devDependencies` cleanup (#77) so frozen-lockfile CI and multi-platform Release builds pass cleanly. Includes all `v0.1.34` fixes and features (#68–#79).

## [0.1.34] - 2027-01-01

### Added
- **Provider & Model Ordering + Provider Display Names (#72):** Added manual Up/Down reordering controls for provider cards (`routing.providerOrder`) and models within each provider in Settings, and displayed `provider · model` on the bottom-left model picker trigger so identically named models across providers are always distinguishable.
- **Two-Level Swarm Model Picker (#78):** Replaced the flat Swarm model dropdown with a cascading two-level Provider → Model selector sharing the unified provider grouping helper, with brand icons, model counts, and `provider · model` trigger labels.
- **Full Code Editor Markdown Preview & Multi-Line Indentation (#79):** Extracted a lightweight shared `MarkdownBody` component (h1–h6, fenced code blocks with copy button, GFM tables, blockquotes, alerts, task/ordered/unordered lists, and inline formatting) for `CodeEditorTab` preview mode without coupling the chat chunk, and added multi-line `Tab` indent and `Shift+Tab` outdent.

### Fixed
- **Inline Error Codes in Retry Banner & Error Cards (#68):** Surfaced concise HTTP status, error code, and single-line retry reason directly on the live reconnecting banner (with full hover tooltip) and displayed error code badges inline next to active and historical error card headlines while keeping raw stacks collapsible; forwarded structured error codes/statuses from RPC catch fallbacks.
- **Non-Destructive Failed Send Draft Recovery (#69):** Added monotonic per-thread draft versioning and `restoreThreadDraftIfUnchanged()` so a failed `session.prompt`, `steer`, or `followUp` RPC never overwrites newer text or attachments typed while the request was in flight.
- **Steps Card Auto-Scroll on First Appearance (#70):** Removed the initial-mount guard blocking live `Steps` card reveal scrolling and tracked plan signature updates in the chat auto-follow effect so newly appearing checklists stay visible above the composer.
- **Abort/Retry Race & Transient Cooldown Cleanup (#71):** Added `agent.waitForIdle()`, ensured `abort()` signals both step and active controllers, cleared `activeRunToken` on abort, awaited brief idle settle before rejecting new prompts with `ZenshiAgent is already running`, and reset non-auth transient endpoint cooldowns when aborting retry storms.
- **Immediate `/goal` Turn Cap & Control Commands While Running (#73):** Added a dedicated `session.goalCommand` RPC (and widened local slash handling) so `/goal max`, `pause`, `resume`, `clear`, and `edit` execute immediately even during active autonomous runs instead of being queued as `steer`/`followUp` chat messages, and aligned the custom turn-cap input max to `999`.
- **Scoped `Ctrl+F` Shortcuts & Modal Guards (#74):** Stopped propagation on `CodeEditorTab` `Ctrl/Cmd+S`, `Ctrl/Cmd+F`, and find-bar `Enter`/`Escape` handlers; added `defaultPrevented` short-circuiting and active-section/modal guards to global `Ctrl/Cmd+F` and `Ctrl/Cmd+K` listeners.
- **Unicode, Route Brackets & Extensionless `@` Mentions (#75):** Unified mention extraction and hydration across the composer, desktop main process, and CLI SDK to support CJK characters, `()`, `[]`, `+`, and extensionless filenames (`Dockerfile`, `Makefile`), stripping unambiguous trailing punctuation and unbalanced trailing `)`/`]` while preserving reserved prefixes and URLs.
- **Word-Wrap Gutter Alignment & Undo-Safe `Tab` Indentation (#76):** Added a `ResizeObserver`-backed mirror measurement pass when `editMode && wordWrap` so line numbers align accurately with wrapped lines, and switched `Tab`/`Shift+Tab` edits to `execCommand("insertText")` (with `setRangeText` fallback) to preserve native `Ctrl+Z` undo history.
- **Slimmer Desktop `app.asar` Package (#77):** Moved bundled frontend-only packages (`@fontsource-variable/inter`, `@fontsource-variable/jetbrains-mono`, `lucide-react`, `react`, `react-dom`) from `dependencies` to `devDependencies` (zero runtime imports in main/preload) and excluded `**/*.map`, `**/*.d.ts`, `**/*.development.js`, `**/*.ts`, and `**/*.tsx` in `electron-builder.yml`.
- **Sidebar Label Polish:** Updated the Chinese sidebar project-section heading from `工作区` to `项目` (`zh-TW`: `專案`).

## [0.1.33] - 2027-01-01

### Added
- **Dedicated MCP Servers Settings Tab (#60):** Added a first-class **MCP Servers** tab under Agent settings with Global and Project scopes, live connection testing and tool discovery, Streamable HTTP (`2025-03-26`, custom headers, `serverUrl` alias, benign `type` metadata), Stdio, raw `{ mcpServers }` JSON paste, one-click `mcp.json` opening, and a shortcut from the Plugins view.
- **Built-in Browser Preview for HTML Files (#56):** Clicking `.html`/`.htm` links in chat now opens directly in the built-in browser preview (while line-specific links still open in the editor), and context menus across Files, Changes, and Artifacts now offer **Open in Built-in Browser**, **View Source**, and **Open in External Browser**.
- **Memory & Rules Workspace Switcher (#61):** Added a workspace dropdown directly in the Memory & Rules settings header so `MEMORY.md` and project `AGENTS.md` can be viewed and edited for any workspace without leaving Settings.
- **Plugin SDK v2 Full UI & Mascot Extensions (#65):** Delivered all 7 requested plugin capabilities under strict host-declarative isolation:
  1. Pinned composer toolbar actions with icon, placement (`menu`/`toolbar-left`/`toolbar-right`), keyboard shortcut, and user-toggleable pin persistence;
  2. Async action loading indicators (`loadingLabel`) and duplicate-click concurrency guard;
  3. Imperative multi-toast queue (`ctx.ui.toast.{show, update, dismiss}`) with status variants and auto-dismiss;
  4. Session- and version-checked draft facade (`ctx.ui.draft.{get, apply, watch, undo}`) with CAS protection against stale overwrites and per-session plugin edit undo;
  5. Configurable custom panels (`panelId`, `width`, `height`, `placement`, `closable`, `closePanel`) and bidirectional `window.zenshiPlugin` draft/toast bridge;
  6. Declarative UI slot registry (`ctx.ui.registerSlot`) across composer, titlebar, statusbar, and context menu locations;
  7. Pluggable Mascot API (`ctx.ui.registerMascot` and `contributes.mascots`) supporting PNG sequences/spritesheets, per-pose FPS, reduced-motion static frames, and dynamic Appearance settings selection.

### Fixed
- **Comprehensive Artifact Promotion & Per-Session Retention (#57):** Replaced the narrow `.html/.md/.mmd` whitelist with noise-directory exclusion and broad code/data/asset deliverable classification, accepted additional write/edit tool aliases and path parameter names, and switched persistence to per-session retention (60/session, 400 total).
- **Sticky Code Block Copy & Collapse Bar (#58):** Replaced `overflow-hidden` with `overflow-clip` on `CodeBlockView` so the opaque sticky header (`Fold` + `Copy`) remains pinned while scrolling long code blocks, lowered the fold threshold to 20 lines, and added Copy buttons to expanded long user messages and pasted-snippet modals.
- **Settings Search Focus Stability (#62):** Isolated the Settings modal focus-trap cleanup from changing `onClose` callback identity (`onCloseRef` + `useCallback`) so typing in Settings search never steals focus back to the bottom-left Settings button.
- **Command Palette Header Stability (#63):** Locked Command Palette width and header/filter heights with an independently scrollable category strip and right-aligned `shrink-0` result counter, preventing layout jitter and count clipping when switching tabs.
- **Container-Relative Conversation TOC (#64):** Repositioned the right-gutter conversation TOC rail from viewport `fixed` to `absolute` inside the chat pane wrapper so opening or resizing the right auxiliary pane shifts the TOC cleanly with the chat column.
- **Contiguous Tool-Group Coalescing & Stable Live Steps (#66):** Merged consecutive tool batches separated only by pure thinking segments into a single `ToolGroupCollapsible` row (eliminating repeated stacked summary rows) and skipped trailing thinking segments when anchoring live `Steps` above the active tool group.
- **Smooth Sidebar & AuxPane Slide Transitions (#67):** Kept the left Sidebar and right AuxPane wrappers mounted with smooth `transition-[width] duration-200 ease-expo-out motion-reduce:transition-none` animations (automatically disabled while dragging resize sashes for 1:1 responsiveness).

## [0.1.32] - 2027-01-01

### Fixed
- **Clean Command Summary Rows (`toolSummary`):** Added optional `toolSummary` support to the `bash` tool schema (keeping core prompt + 4 primitive tools at 692 tokens, well under the 1,000-token ceiling) and stripped leading `$ErrorActionPreference` boilerplate on fallback command headings. Standalone command rows now display the concise summary directly without noisy verb/`$` prefixes or settled right-side durations (full command and timing remain visible on expand, with status prefixes shown only on error or cancellation).
- **Consistent Tool-Group Folding & Timers:** Grouped any 1+ non-terminal tool(s) or 2+ commands into a single compact `ToolGroupCollapsible` row (keeping only standalone commands and single orchestration cards ungrouped), showed live elapsed timers only while running, collapsed any settled turn with ≥ 1 tool step into `Worked for` / `已工作` using clean integer durations (`28s`, `1m 9s`), and aligned `Steps` to stay expanded during execution and automatically collapse into a compact header chip once the turn finishes.
- **Parallel Multi-Step `update_steps` Guidance:** Clarified `update_steps` tool instructions and system guidance so multi-step plans (3–12 steps) are created and advanced in parallel with step tool calls with zero extra turn overhead.

## [0.1.31] - 2027-01-01

### Fixed
- **Grouped Parallel & Mixed Tool Batches:** Collapsed any batch of 2+ tool calls (parallel commands or mixed read/command/edit calls) into a single default-collapsed `ToolGroupCollapsible` summary row with concise active shimmer labels while running and plural summaries when settled (e.g. `Explored files, ran command, edited file` / `已执行命令`), plus elapsed timer and expandable per-call details. Single standalone calls remain ungrouped.
- **Cleaner Multi-Step Timeline Density:** Hidden completed intermediate `thinking` rows during live streaming and outside collapsed `Worked for` groups on completed multi-step turns (keeping full thought bodies inspectable inside `Worked for` and preserving single collapsed thoughts on tool-less replies).
- **Dynamic Live `Steps` Placement:** Spliced the expanded `Steps` checklist directly above the trailing tool group while streaming so active progress rides down with the conversation instead of scrolling off-screen.
- **Stable Tool Call IDs Across Chunked Streams:** Preserved synthetic `call_<index>` IDs immutably when an upstream OpenAI-compatible relay omits `id` on chunk 0 and supplies one on a later chunk, preventing premature closure and orphaned `Running command…` ghost rows.

## [0.1.30] - 2027-01-01

### Fixed
- **Zero-Flash Streaming Timeline & Settle-Time Work Folding:** Kept the outer assistant timeline ungrouped while a turn is actively streaming so mid-turn narration never flashes into view and then vanishes into a collapsed summary when the next tool starts. Individual thinking blocks, tool calls, and in-flight file mutations stay cleanly collapsed as compact single-line rows during execution, and all intermediate work collapses once into `Worked for` after the turn completes (leaving the final answer unbroken outside).

## [0.1.29] - 2027-01-01

### Fixed
- **Default-Expanded Steps Checklist:** Changed the turn `Steps` checklist card to render expanded by default so active progress remains immediately visible without an extra click, while preserving manual collapse/expand toggling and skipping `scrollIntoView` on initial mount. Raw tool-call logs remain collapsed under `Worked for`.

## [0.1.28] - 2027-01-01

### Fixed
- **Built-in Browser Console Noise Filtering & Local-Only Fault Banner:** Filtered known low-signal third-party console noise (`Permissions-Policy header`, `ResizeObserver loop`, `ERR_BLOCKED_BY_CLIENT`, internal Electron/DevTools/extension sources), parsed structured Electron 35 `console-message` metadata with token-redacted `sourceId` and `lineNumber`, expanded console history cap to 500 entries, ignored subframe (`!isMainFrame`) and aborted (`-3`, `-379`) `did-fail-load` events, cleared stale logs on top-level navigation/reload, and scoped the proactive warning banner strictly to local developer previews (`localhost` / `127.0.0.1` / `file:`). Agent browser tool responses now also filter third-party noise.
- **Clean External User-Agent & Tab Keep-Alive:** Sanitized `Electron/` and `Zenshi/` tokens from the isolated `persist:zenshi-browser` session User-Agent and request headers so public sites see a standard Chromium identity; persisted `<BrowserTab>` across auxiliary tab switches to preserve live page/video state and banner dismissals.
- **Browser Isolation, Popup Handling & On-Demand Debugger Lifecycle:** Applied least-privilege permission handlers on `persist:zenshi-browser`, intercepted live `<webview>` popups via `setWindowOpenHandler` to open in managed tabs instead of spawning unmanaged windows, and removed always-on CDP `debugger.attach` auto-acceptance of JS dialogs during normal browsing (detaching cleanly on teardown).
- **System Browser Playback Fallback:** Detected proprietary media/codec/DRM playback failures on public video sites and surfaced a compact one-line bar offering one-click `Open externally` or `Use Chrome/Edge` (CDP) switching without bundling unlicensed codecs.

## [0.1.27] - 2027-01-01

### Fixed
- **Cross-Platform Test Fixture Portability:** Replaced a Windows-only hardcoded drive path in the packaged sidecar path-resolution test with `os.tmpdir()` so CI gates pass identically across Linux, macOS, and Windows. Includes all `v0.1.26` fixes (strict work-fold boundaries, prose/thinking coalescing, and packaged sidecar `plugin-host` / `skills` / `bundles` resolution for `#55`).

## [0.1.26] - 2027-01-01

### Fixed
- **Strict Work-Fold Boundary & Interleaved Thinking Coalescing:** Restricted collapsed `Worked for` / `已工作` groups strictly to turns that actually contain tool or compaction steps (preventing thinking-only + text replies from swallowing opening prose into a work group). Coalesced fragmented prose and interleaved micro-thinking segments within contiguous runs so sentences stay intact and unbroken without repeated sub-second thinking headers; ignored stray whitespace-only thinking chunks outside an active thinking block; clamped sub-second thinking durations to 1s while keeping decimal precision for 1s–9.9s thoughts.
- **Packaged Sidecar Resolution for `plugin-host`, `skills`, and Bundles (#55):** Added chunk-relative (`../../../plugin-host/dist/index.js`, `../../../skills/dist/index.js`, `../../../../bundles/<name>/dist/index.js`) and `resourcesPath/sidecar/*` candidate paths across the CLI loader so installed desktop builds reliably load plugins and Composer Actions without `process.resourcesPath`, backed by an isolated sidecar smoke test asserting 2 loaded Composer Actions.

## [0.1.25] - 2027-01-01

### Added
- **Plugin SDK Session, Step & RPC Parity:** Expanded `PluginSessionFacade` with host-guarded `getInfo()` (including per-provider model call counts), `getMessages()`, `create()` (background successor session creation mirrored into the desktop sidebar), `listSubagents()`, and `steer()`; added `step:before` (with `injectPrompt` and `cancel` gating), `subagent:start`, and `subagent:end` lifecycle hooks; added `ctx.rpc.handle()` with `window.zenshiPlugin.call()` bridge and portaled `openPanel` interactive dialogs for composer actions.
- **Drag-and-Drop Conversation Reordering (#51):** Fixed stale memo dependencies on manual ordering, enabled direct drag-and-drop reordering across all sidebar sort modes with directional insertion indicators, auto-switching to custom order seeded from the current visible list within the same workspace/pinned bucket.
- **Per-Session Artifacts Isolation (#48):** Scoped the right auxiliary Artifacts tab and badge count strictly to the active conversation, hashed artifact IDs by `(sessionId, path)` to prevent cross-session collisions, backfilled `sessionId` onto persisted artifacts, and reset artifact selection on session switch.
- **Auto-Scroll on Message Send (#50):** Unconditionally pinned the chat stream back to the bottom with multi-frame reflow alignment whenever the user submits a prompt, steer, or queued follow-up message, while continuing to respect manual upward scroll during passive streaming.

### Fixed
- **Inline Local Video & APNG Playback in Chat (#45):** Permitted `zenshi-media:` in renderer CSP (`img-src` / `media-src`) with `bypassCSP: true`, added `.ogv` to the media allowlist, replaced `net.fetch` with a proper HTTP byte-range (`200` / `206 Partial Content` / `416`) streaming handler with explicit MIME types, and supported spaces/angle-brackets in inline Markdown media links.
- **Streaming Work-Fold Tail Leakage (#46):** Flushed buffered text deltas synchronously before tool/thinking/done transitions, cleared stale buffered deltas on authoritative `session:message` snapshots, and kept intermediate narration inside the collapsed work fold while a tool call is running.
- **Swarm Topology Controls & Worker/Subagent State Parity (#47, #49):** Replaced borderless topology filters with clear pill toggle switches (`Active only` hiding stopped/killed/silent members + `Expand @all` defaulting off and disabling when no broadcasts exist), initialized newly spawned Swarm workers as `"waiting"` until acquiring a concurrency slot (updating default concurrency to 8 with `0 = unlimited`), emitted `"waiting"` subagent snapshots on enqueue so Swarm and Subagents panels stay 100% in sync, fixed `active` status when 0 workers are running, and persisted `sessionId` ownership in Swarm state.
- **Clipped Pasted-Snippet Modal & Silent 32K Truncation (#52, #53):** Portaled the composer pasted-snippet editor modal to `document.body` with viewport-bounded scrolling and a pinned footer; raised inline text attachment limits from `32,000` to `200,000` chars and spilled larger pastes/files losslessly to disk with explicit head/tail previews and file paths (plus `@file` truncation notices at `48,000` chars).
- **Mid-Turn Steering / "Send Now" Stuck in Queue (#54):** Forwarded attachments on `session.steer` / `session.followUp` / `session.promoteQueued` (and rendered attachment badges in queued turn rows), replaced split cancel+steer with an atomic `session.promoteQueued` RPC that rolls back UI state on error instead of swallowing failures, removed the `cursor > 0` tool-skip gate, and added step-level interrupt + wake-if-idle support in the core loop.
- **Infinite Retry on Mid-Tool-Call `[RESPONSES_ERROR]` Stream Failures:** Allowed mid-stream retry recovery via `retry_reset` even after `tool_call_start`/`tool_call_delta` (before any tool executes), marked transient `RESPONSES_ERROR` / upstream stream failures retryable, enabled `request:afterError` hooks on mid-stream recovery, and stripped unexecuted streaming tool pills cleanly on `turn_retry_reset`.

## [0.1.24] - 2027-01-01

### Added
- **Inline Local Image, APNG & Video Playback in Chat (#44):** Upgraded the conversation Markdown renderer to resolve absolute and workspace-relative `.png`/`.apng`/`.webp`/`.gif`/`.jpg`/`.svg` images and `.mp4`/`.webm`/`.mov` videos directly through the zero-copy `zenshi-media://` streaming protocol—rendering animated captures and native HTML5 video players inline inside the conversation without external pop-up windows.
- **Native Desktop Context Menu (#43):** Installed a full native Electron context menu on the main window with spellcheck suggestions and dictionary additions, external link open/copy, image/video/audio save and copy, Undo/Redo, Cut/Copy/Paste, Select All, and dev-mode Inspect Element, with automatic cleanup on blur/close.
- **Plugin SDK Phase 1 — Host-Proxied LLM & Declarative Composer Actions (#40):** Added `ctx.llm.complete()` (guarded host-proxied model completion with zero API key exposure) and `ctx.ui.registerComposerAction()` (declarative toolbar actions that receive `{ text, selectionStart, selectionEnd, selectedText }` and return safe `insert`/`replaceSelection`/`replaceAll`/`setCursor` edit directives).
- **Custom Error Keyword Retry Rules (#42):** Added optional `matchKeywords` matching in retry policy settings so custom relay/gateway error strings can trigger automatic retries in limited mode.

### Fixed
- **Mid-Stream Infinite Retry Recovery (#42):** Upgraded the router failover and core loop to recover from mid-stream errors (such as `[RESPONSES_ERROR] Upstream responses stream failed` after partial thinking/text output) by emitting a clean `retry_reset` to discard the incomplete draft before retrying, and ensured `mode: "infinite"` retries all non-abort errors regardless of category filters.
- **Windows Desktop Notification Click & App Identity (#41):** Set `app.setAppUserModelId("dev.zenshi.desktop")` on Windows (replacing `electron.app.Zenshi` in system toasts), retained active `Notification` instances against premature GC, and wired notification clicks to restore/focus the main window and navigate directly to the corresponding session.

## [0.1.23] - 2026-12-31

### Added
- **Workspace Management Actions & Pinned Visibility (#21, #26):** Added a per-workspace `...` action menu in the Workspaces sidebar (`Reveal in folder`, `Archive all conversations`, `Remove workspace` without deleting files on disk) and surfaced the collapsible `Pinned` section at the top of the sidebar in both `Project` and `None` grouping modes.
- **Default Non-Project Chat Folder & Open Session Folder (#31):** Added a configurable `Default non-project chat folder` (`Change` / `Reset`) in Settings → General and an `Open in folder` action in every conversation's `...` menu.
- **Sidebar Version & Update Indicator (#23):** Added a quiet `v0.1.23` version pill with an update dot next to the bottom-left Settings entry (linking straight to About) alongside the launch auto-update toggle.
- **Provider Attribution in Model Picker & Routing (#27):** Displayed muted provider labels (with automatic hostname fallback when multiple providers expose identical model names) across the Composer model selector and Routing group controls.
- **Interactive Goal Editor & Unlimited Turn Cap (#28, #34, #35):** Clarified the Goal pill counter (`Turn X/Y` / `Turn X · ∞`), kept Play/Pause consistently available across all non-idle states, added `/goal edit <objective>` and `/goal max <N|unlimited>` commands plus an inline Goal editor popover, and auto-extended `/goal resume` when resuming at the turn cap.
- **Streaming Local Media Preview & Resizable Workbench Panels (#32, #37, #38, #39):** Added a privileged `zenshi-media://` streaming protocol for large images, APNG animations (100 MB+), and video previews (`.mp4`/`.webm`/`.mov`) with read-only external file support, lifted the right auxiliary pane width cap dynamically up to the sidebar edge on wide monitors, and upgraded the Artifacts tab with a draggable list splitter, `Reveal in folder`, `Copy file path`, right-click menu, and native clipboard copy.
- **Guarded Plugin Turn-Completion Hooks (#36):** Exposed `turn:complete` and `session:idle` plugin hooks with guarded `ctx.session.sendMessage()` support (cooldown + timeout + quarantine isolation) so community plugins can safely automate follow-up workflows.
- **Plugin-Controlled Header Override & Removal via `request:beforeSend` (#22):** Preserved Zenshi's default product identity headers on static provider configs while upgrading the `request:beforeSend` plugin hook pipeline to support case-insensitive header replacement (e.g. `user-agent` / `User-Agent`) and clean header removal via empty string (`""`).

### Fixed
- **Black Screen When Switching to "No Project" (#29):** Removed `!gitStatus` from the app boot gate and added an `EMPTY_GIT_STATUS` fallback for the auxiliary pane so clearing the active project never blanks the window.
- **Updater State Desync Between TitleBar & About (#30):** Unified TitleBar, Sidebar, and Settings → About onto a single live `updaterState` source of truth and rendered live download/ready banners in About instead of falling back to "Up to date".
- **Steps Expansion Auto-Scroll & Textarea Focus Ring (#24, #25):** Preserved bottom-pinning in `ChatCanvas` when expanding `Steps` or tool cards (with `scrollIntoView` follow-up after the 200ms expansion) and suppressed default browser `:focus` outlines on `.zenshi-bare-input`.
- **Infinite Retry Coverage on `RESPONSES_ERROR` / Upstream Stream Faults (#33):** Marked transient `RESPONSES_ERROR` / `UPSTREAM_ERROR` stream failures as retryable in both limited and infinite retry modes while still stopping immediately on permanent client errors.

## [0.1.22] - 2026-12-31

### Fixed
- **Detailed OpenAI Responses Reasoning Summaries & Thinking UI (#18):** Requested `reasoning.summary: "detailed"` on OpenAI Responses (with automatic `"auto"` compat fallback), handled multi-part `response.reasoning_summary_part.added` separators and `.done` fallback chunks, fixed trailing `**` leaking into live thinking headlines, rendered `**bold**` Markdown cleanly inside a bounded scrollable thinking body, and removed stuck mouse-click focus outlines on the thinking disclosure button.
- **Editable Pasted Snippet Modal & Clean Send Teardown (#19, #20):** Upgraded pasted text/code attachment inspection into a centered editable modal (`Cancel` / `Save` / `Cmd+Enter` / clearing empties removes attachment, live line & byte count updates) derived directly from active attachments so sending, removing, or switching sessions never leaves a stale snippet panel stuck inside the composer.

## [0.1.21] - 2026-12-31

### Fixed
- **Upstream Grammar / vLLM Self-Healing & Tool Schema Sanitizer (#17):** Added lossless cross-provider tool JSON Schema normalization across all 4 protocol translators and MCP tool discovery (`$schema`/`$id`/`examples`/safe-integer sentinel cleanup and nullable union flattening), plus automatic pre-commit compat retry (stripping `strict` and advanced schema extensions) and routing-pool failover when upstream inference engines throw `Invalid grammar specification` / `structural_tag` / `xgrammar` / `llguidance` errors (including mid-stream HTTP 200 SSE error events).
- **Actionable Recovery on Upstream Stream Errors (#17):** Fixed `classifyTurnError` so upstream grammar crashes and generic `execution` / `invalid_prompt` errors consistently expose inline **Try again** and **Switch model** recovery actions instead of showing retry copy with no buttons.
- **Cleaner Windows Command Headings:** Collapsed `Ran $` single-line tool headings now strip leading Windows UTF-8 encoding boilerplate (`chcp 65001`, `[Console]::OutputEncoding`, etc.) while keeping the full raw command intact when expanded.
- **Layout-First Workspace & Rules Polish:** Replaced instructional empty-state copy in the Workspaces sidebar with a direct clickable `Open workspace` button, disabled the `Project AGENTS.md` tab cleanly when no project is open, and removed the redundant open-workspace toast.

## [0.1.20] - 2026-12-31

### Fixed
- **Global vs Project `AGENTS.md` Rules Editor (#11):** Separated `Global AGENTS.md` (`~/.zenshi/AGENTS.md`) from `Project AGENTS.md` (`<workspace>/AGENTS.md`) and stopped falling back to `process.cwd()` when no project is open (preventing portable builds from pointing into `%LOCALAPPDATA%\Temp\...`).
- **Reliable Native Electron Clipboard Copy (#12):** Added native `clipboard.writeText` main-process IPC with Web Clipboard and textarea fallbacks so message, code block, diff, and error-detail copy buttons work reliably in sandboxed Electron builds.
- **Instant New Conversation (#13):** Removed synchronous sidecar session blocking from `session.create` (warming up the remote sidecar session asynchronously with in-flight deduplication) so creating a new conversation switches instantaneously.
- **Workspace Chin Sync & New Workspace Flow (#14, #15):** Opening a workspace now immediately creates/opens a fresh conversation in that workspace with toast confirmation, keeps the active session's workspace locked in the bottom chin, moves `New Workspace` to a dedicated top-level `Workspaces` header, and adds a per-project `+` button to start a new conversation directly inside any workspace.
- **Complete Streaming Work-Step Collapse (#16):** Running tool cards no longer pop in and out below a collapsed `Worked for` group during streaming; collapsed runs display a calm single-line shimmer status until expanded.

## [0.1.19] - 2026-12-31

### Fixed
- **Empty Default Base URL on Add Provider:** Left the Base URL field empty by default (with protocol-aware placeholder hints instead of pre-filled `https://api.openai.com/v1`) and cleared it after saving so users can immediately type or paste their own endpoint URL or cURL snippet.

## [0.1.18] - 2026-12-31

### Changed
- **GitHub Organization Migration (`Zenshi-dev`):** Migrated `zenshi` and `zenshi-plugins` under the official `https://github.com/Zenshi-dev` organization and updated auto-updater feed URLs, plugin registry index URLs, About links, and docs accordingly.
- **Theme-Adaptive Zenshi Starburst Icon:** Replaced the blue 4-point fallback star in `ModelBrandIcon` (Orchestrator, Smart Auto-Router, routing groups, and custom endpoints) with the crisp Zenshi banner starburst emblem using `currentColor` (`text-zenshi-fg` — black on light themes, white on dark themes).

### Fixed
- **CI Test Alignment:** Restored `$ ` prefix on Bash headings and updated streamer-mode test expectations for default-collapsed settled tool cards.

## [0.1.17] - 2026-12-31

### Fixed
- **Scroll-to-Bottom Arrow on Step Collapse (#10):** Added `ResizeObserver` tracking on the chat transcript container so collapsing expanded work steps immediately hides the scroll-to-bottom button when content fits or settles near the bottom.
- **Project Grouping New Workspace Action (#9):** Moved the `New Workspace` (`FolderPlus`) action from the Status (`Idle`) group header into the Project grouping header so workspace creation lives where workspaces are grouped.
- **Default-Collapsed Settled Tools:** Settled tool calls (including failed or cancelled ones) now remain collapsed by default until clicked, preventing long error walls from expanding automatically.

## [0.1.16] - 2026-12-31

### Added
- **Two-Tier Structured Error Presentation:** Replaced legacy inline `> [!WARNING]` error text injection with structured `TurnErrorNotice` cards — calm neutral hairline card with natural-language headline, actionable hint, collapsible `View details` + Copy, and inline `Continue` / `Try again` / `Switch model` actions on the active turn, automatically collapsing to a borderless single-line notice row once superseded.
- **Seamless `max_tokens` Auto-Continuation:** Interactive turns that stop at `max_tokens` mid-response automatically continue up to 3 times without breaking flow.

### Changed
- **Interactive Turn Limit & Parallel Tool Concurrency:** Removed the artificial 40-turn cap on interactive sessions (scheduled automations explicitly default to `100` turns) and raised default parallel read-only tool concurrency from `4` to `10`.
- **Calm Cancelled / Interrupted Tool Calls:** Added dedicated `cancelled` tool state so user-aborted or steering-cancelled tool calls render cleanly as muted `Stopped` rows (never red error dots, never `error` counts, never auto-expanded). Also cleaned up Bash headings so raw `command=... cwd=...` prefixes no longer leak into tool rows.

## [0.1.15] - 2026-12-31

### Changed
- **Concentric Window-to-Sheet & Menu Curvature:** Aligned `.zenshi-inset-shell` and nested containers to the concentric curvature formula (`R_inner = max(0, R_outer - inset)`) per OS (`win32`: 8px outer − 4px inset = 4px; `darwin`: 14px − 6px = 8px; `linux`: 12px − 4px = 8px; maximized windows flush outer edges cleanly) and added progressive G2/G3 continuous curvature (`corner-shape: superellipse(1.5)`).
- **Repository Governance:** Added `SECURITY.md`, `CODE_OF_CONDUCT.md`, `CHANGELOG.md`, `PULL_REQUEST_TEMPLATE.md`, `CODEOWNERS`, and `dependabot.yml`.

## [0.1.14] - 2026-12-31

### Added
- **Windows System Tray Context Menu:** Added `New Conversation`, `Settings…`, `Check for Updates…`, and `About Zenshi` with live Chinese/English localization alongside `Show Zenshi` and `Quit Zenshi`.
- **Top-Level Settings Access:** Promoted `Settings` directly to the first level of the custom title-bar menu with shortcut hint.
- **GitHub Issue Forms:** Enforced structured Bug Report and Feature Request forms requiring version, OS, and latest-release verification (`blank_issues_enabled: false`).

## [0.1.13] - 2026-12-31

### Added
- **Native macOS Application Menu:** Added `About Zenshi`, `Check for Updates…`, `Settings… (⌘,)`, `File`, `Edit`, `View`, and `Window` menus wired to renderer actions.
- **OS-Aware Shortcut Labels:** Automatically renders `⌘ / ⇧ / ⌥ / ⏎` on macOS and `Ctrl+` on Windows/Linux across menus, sidebar, composer, tooltips, and settings.
- **Sidebar Top Alignment:** Aligned `+ New Conversation` flush with the inset canvas sheet top edge.

## [0.1.12] - 2026-12-31

### Fixed
- **macOS Dock Icon Scale:** Rebuilt macOS Dock icon plates using Apple HIG continuous superellipse geometry (824×824 plate inside 1024×1024 canvas with 100px optical margin).

## [0.1.11] - 2026-12-31

### Added
- **Configurable Retry Policy:** Added `off`, `limited` (1–99 attempts), and `infinite (∞)` retry modes with category toggles, exponential backoff, and a borderless inline reconnecting status bar.
- **Plugin Lifecycle Hooks:** Added host-guarded `ctx.session.compact()` (re-entrancy lock, cooldown, timeout, quarantine isolation) and `request:afterError` hook.

### Fixed
- **Reduced Motion Dark-Mode Canvas:** Eliminated the white-box artifact when toggling Reduced Motion by keeping the WebGL2 context intact and probing software renderers on an offscreen canvas.

## [0.1.10] - 2026-12-31

### Fixed
- **Per-Session Swarm & Subagent Isolation:** Scoped Swarm overview and subagent lists strictly to the active conversation session.

## [0.1.9] - 2026-12-31

### Added
- **Extended Plugin Platform APIs:** Added `ctx.providers`, disk-backed `ctx.storage`, live-reloading `ctx.config`, and `ctx.registerSettingsPage` (declarative fields, searchable provider tables, and sandboxed custom HTML settings views).

## [0.1.8] - 2026-12-31

### Added
- **Proactive Memory Curator:** Implemented 3-tier auxiliary model fallback, key-prefix deduplication, overflow auto-consolidation, audit history, and low-cost background extraction guardrails.
