# Session, agents and files

**English** · [Français](../inspector.md) · [← Back to README](../../README.md)

The panel button at the top right of the chat opens the workspace. It stays beside the conversation on desktop and fills the screen height on mobile. Closing the panel or a preview preserves the session and its draft.

## Session

Find the project, session status, active runs and conversation export. Tracking distinguishes response generation, tool execution, context compaction and waiting for subagents.

Chat status also distinguishes quota and provider errors. These indicators follow engine events; they change neither the selected model nor recovery limits.

Usage adds up Prime Agent’s recorded data on the conversation’s current branch: uncached input, output, cache read and cache write tokens. The **cache rate** is the share of input tokens served from the cache: read ÷ (input + read + write), excluding output tokens. Estimated cost appears only when the engine provides it; otherwise it stays **unknown**, not zero. It does not represent your subscription bill.

The total includes subagents: each request counts once, with its own usage, including a subagent that is still running. The main agent’s figures remain available in the details. The disclosure keeps its open or closed state across refreshes and when returning to the session. The total is marked **partial** when a subagent is missing, its history exceeds 16 MiB, or beyond 200 subagents. Compaction summary costs are not included here.

Below the composer, a quiet line shows **Context x % · Cache y %**, in every conversation tab and on mobile. During a run it uses the engine’s measurement and updates on each message, compaction or turn end, without periodic polling. When idle, it shows the size of the **last request** against the model’s window, as its tooltip says. It turns amber at 80 % and red at 95 %; it is hidden when the value is unknown, for example right after a compaction.

Next to that line, each linked subscription shows its used percentage, window by window: **Codex** and **Claude**, with the short window, the weekly window and, when the provider returns them, per-model windows (Opus, Sonnet, Fable…). The **Session** block uses the same readings, with one bar and a reset date per window, the update time and every linked subscription, even those the selected model does not use. No button is needed: the reading refreshes every minute while the tab is visible, when you come back to the tab, at the end of a turn and after an account login. A failed reading is retried after 30 seconds; the last known value stays on screen with its time for 15 minutes, then disappears. Windows missing from the provider’s answer are not guessed, and these percentages come from the provider, not from a Studio estimate.

## Performance

Add **Performance** through the modular workspace’s **Add tab** menu. The tab follows the active conversation’s project; its lock keeps that project, even after the source conversation closes. In classic layout and on mobile, the **Performance** button in Session opens the same view in a dialog.

Choose **This project** or **All projects**, then Today, 7, 30 or 90 days. The default period is 7 days, using UTC days. The view shows estimated cost, all four token categories, cache rate, runs started, succeeded, failed and stopped, median duration and median time to first token. Older sessions without timing show **Not available**. Missing cost stays **Unknown**, with the number of affected messages.

The daily chart shows cost or tokens. The model table ranks your own work by cost or run count. Success rate is succeeded runs divided by succeeded plus failed runs. Manual stops and budget stops are excluded. Their count appears separately in the indicators and in the tables’ success-rate tooltip. With no succeeded or failed runs, the rate is **Not available**. Cost per completed run includes the period’s total cost. HTTP 4xx and 5xx errors are counted separately. **All projects** adds a table of project display names, without paths.

Metrics load when the view opens, after a run finishes while it is visible, or with **Refresh**, without periodic polling. History backfill, incomplete reads and read limits show a notice with **Retry**. The ledger retains 90 days. Unlike the Session usage block, it includes recorded compaction summaries.

**Model feedback** ranks models by percentage of positive votes for the selected project and period (using the vote date). Next to **Copy** under a final answer, choose thumbs up or thumbs down. Select the same thumb again to clear your vote. In **Agents**, you can also vote on the saved result of a finished subagent. The table shows separate totals for the main agent and subagents. Votes stay on this PC and do not sync.

## Agents

Subagent settings are available as soon as a new conversation opens, before its first message. They depend on the selected project; changing them creates neither a Prime Agent session nor an agent.

At the top of the tab, **Project subagents** uses shared defaults from desktop preferences when **Global** is selected; model and reasoning selectors are hidden. Choose **This project** to show them and customize future delegations. The model selector uses the same catalog, search and favorites as conversations. Choices save automatically for all sessions in the project; returning to **Global** removes the override. Already-created agents keep their settings. This block works on desktop and on mobile with full control.

The main agent stays first. Each parent’s children appear newest first by start time; activity does not reorder them. The main agent is level 1, its children level 2 (N2), their children level 3 (N3), and so on. Each card shows the model, **reasoning level**, status and latest available summary. The level comes from the active session or changes recorded on its current branch, never from Studio’s defaults. **Not specified** indicates missing data in an older session. Click a card to read its conversation, then use **Refresh** to retrieve the latest messages.

**Outside hierarchy** marks a model or reasoning level that differed from the Studio setting when the parent delegated the task. Its description compares the expected and actual choices. Changing a project default later does not change this comparison. Older agents without a recorded policy and fields without a configured value produce no warning.

Notes sent through `rlm.progress_note(...)` appear on the subagent card alongside its last activity when the engine provides these values. Activity age uses the engine’s active-time measurement: putting the PC to sleep does not make agents appear inactive. While a tool executes, Studio does not infer inactivity from its duration. Notes are plain text, not success verdicts.

When a running sub-agent reports no progress for 5 minutes, its card shows a quiet reminder. The server counts observed time even when the panel is closed or the parent starts a new turn. Gaps in observation do not count; restarting the server resets the counter. The reminder offers two actions, never automatic: **Ask the parent to check** sends a steering message to the parent session so it checks that sub-agent (without restarting the task twice), and **Stop this sub-agent** stops this sub-agent and the sub-agents it started after confirmation. The parent is told it was cancelled. This sub-agent is removed from the list, but its transcript file stays on disk. These buttons stay hidden in read-only mode.

During a run launched by Studio, the list refreshes every few seconds while the panel is visible. An agent that completed one task may work again: its current activity takes priority over an older “done” status.

Outside a run, Studio displays delegations retained in Prime Agent’s native registry. **History** means exchanges were found but the agent’s current status is unknown. Some older sessions no longer have registered delegations. An unavailable tracking indicator triggers no restart.

Tracking uses Prime Agent **0.9.7**’s protocol. Viewing a card does not resume, stop or detach the agent. The list shows up to 200 subagents and each preview the latest 150 messages; internal reasoning is not expanded in that preview.

## Files

- **Changes** shows modified, added and deleted files in the Git project. Click to read additions in green and deletions in red, or switch to **Content**.
- **Browse** opens folders and their files. Breadcrumbs navigate to parent folders; **Show more** loads subsequent entries in pages of 100.
- **Open** launches the file’s associated application on the PC hosting Studio. From the PWA or another device, the button says **Open on PC**. Remote read-only mode keeps previews but cannot launch applications on the PC.

**Markdown** files (`.md`, `.markdown`, `.mdown`, `.mkd`) display headings, lists, tables, quotations and code blocks. JSON previews are indented while preserving original values. **Preview / Source** switches to the file’s exact text without reloading it. Other text files preserve indentation, and HTML files remain text without execution.

Code previews are highlighted locally with highlight.js (BSD-3-Clause license), with no CDN: JavaScript, Python, HTML, PowerShell, Dockerfile and other languages follow the Studio theme (VS Code Dark+ / Light+), with line numbers that are never selected or copied. The **Source** tab always keeps the raw text. Above about 512 KiB, 5,000 lines, or a line longer than 4,000 characters, the preview stays plain text. The displayed text stays identical to the file: highlighting changes nothing.

The diff compares current contents with the latest commit, including staged and working-tree changes. It covers **the entire project**: several sessions or manual edits may contribute to the same files. Changes are not automatically attributed to an agent. File browsing remains available without Git.

Markdown links to project documents and file references written as code in messages become clickable when the file exists. They open a preview with the same **Open** button, without switching sessions or losing the draft. Relative, absolute and `file://` paths are recognized, including line and line-range references (`app.js:12`, `app.js:62-63`, `app.js#L4-L9`).

A bare filename or a path ending (`src/app.js` for `web/src/app.js`) is searched for in the project file list. In a Git repository, this list honors `.gitignore`: build folders never hide the real file. If several files match, Studio lets you choose. Before showing a message, Studio checks its references in a single request: a version number, a branch name or a missing file stays plain text, and a Markdown link to a missing file appears struck through, with a tooltip. Agents also receive an instruction to write paths from the project folder.

Links are not limited to selected extensions: a binary file such as an `.exe` or `.zip` can open the panel without being executed. A link’s context menu offers **Open**, **Open folder**, and **Copy path**. The panel also includes **Open folder**, next to **Open**, to open the containing folder on the host PC.

**Open folder** is not limited to the project: an absolute path, a `file://` link or a relative path can identify any existing folder accessible to the PC. A file opens its parent folder; a folder opens directly. No project registration is required. This explicit action opens the host PC's file manager without transferring its contents to the browser. It remains unavailable in read-only mode and to public API tokens.

Previews read UTF-8 text up to 512 KiB; beyond that, the preview is marked **Partial text preview** and the file stays downloadable in full. Images (PNG, JPEG, GIF, WebP, AVIF, BMP) display, videos (MP4, WebM, MOV, OGV) and sounds (MP3, M4A, WAV, FLAC, OGG, Opus) play with their controls, and PDFs open in the preview window. Playback is streamed, with seeking in the track, without loading the whole file. A format the browser cannot play offers its download instead. The preview window keeps the same structure for every file: its header holds, depending on the file, **Download**, **Run**, **Open**, **Open folder** and **Close**; **Download** saves the displayed file whatever its format and size, and closing the preview or opening another file stops the current playback. Formatting affects display only: it does not modify project files. Deleted files have a diff but can no longer be opened. On Windows, scripts that would execute on open (`.js`, `.ps1`, `.bat`, `.py`, …) open as text in Notepad, while web pages and non-executable code open with the associated application; this command does not launch executables or shortcuts. If a text file has no associated application, Studio uses Notepad. For runnable scripts (except `.reg`/`.inf`), a **Run** button asks for confirmation — name, relative path and a warning that the script runs on the PC with your Windows rights — then opens a new console window that stays open in the script folder. For an `.exe`, **Run** shows the program’s full Windows path and starts it only after you confirm that exact path; **Open** is not offered for an executable. These actions stay local to the host PC: no script or program is started from a remote access.

Content browsing, previews and downloads remain restricted to registered projects and the usual remote access code; linked files outside the project follow the rule in the next section. Technical folders (`.git`, `node_modules`, caches), private engine and Studio data, and links leaving the project are excluded. An explicit link into `.local` is accessible only when that folder is not Studio’s private data directory. Remote read-only mode allows these views without allowing agent commands.

## Outside-project previews — 4.4.5

In **Preferences → Appearance**, **Outside-project file previews** is enabled by default. Clicking a link to a local file outside the project opens a read-only preview with its full path and an “Outside project” label. Preview, media playback and **download** follow this option, including from a remote device authenticated with **full control**; remote consultation access stays excluded. Disabling this option blocks these reads on the server. The setting is saved for this Studio.

This option adds no permission to edit files. **Open** and **Run** for a file outside the project stay reserved to the host PC: an `.exe` requires confirmation of its full path, outside-project scripts cannot be run, and no execution is accepted from a remote access. Every outside-project route refuses protected Studio and engine directories, technical folders (`.git`, `node_modules`), credential folders (`.ssh`, `.aws`, `.prime`, `.codex`, `.claude`…), secret files (`.env`, `credentials`, `id_…`) and keys (`.pem`, `.key`, `.pfx`…). These protections work on paths and names: they do not guarantee that no sensitive file can be read. Network paths remain excluded. Images embedded automatically in conversations remain confined to the project.
