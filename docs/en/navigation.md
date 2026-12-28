# Projects and conversations

**English** · [Français](../navigation.md) · [← Back to README](../../README.md)

Since version 3.0.0, conversations appear directly beneath their collapsible project in the sidebar, with pinned projects grouped at the top.

## Open and collapse

- The chevron to the left of a project expands or collapses its conversations. It works with **Enter** or **Space** on the keyboard. This keeps the active conversation, its draft and running agents unchanged.
- On desktop, the project name opens its overview. On phones, it expands or collapses its conversations while keeping the sidebar open, just like the chevron. Tap a conversation title to open it; the sidebar then closes to make room for it.
- Opening a conversation shows its latest messages first, then earlier pages load as you scroll up, in blocks of 80 messages, or with the **Load older messages** button at the top. If the first page does not fill the screen, the next earlier page loads automatically. Saved history is not changed.
- An expanded project initially shows five conversations, with pinned sessions first, followed by the most recent ones. **Show more** adds five. **Show less** returns to the first page. The selected conversation stays visible even when it is older.
- Expanded and collapsed projects are remembered in this browser. When the active conversation changes elsewhere (tab, Canvas, Alt menu), the sidebar expands its project, scrolls to it and briefly highlights it.

## Switch quickly with Alt

Hold **Alt** to show the radial switcher above the workspace, including open dialogs. It contains up to six non-archived conversations, chosen by their latest activity across all projects, then sorted alphabetically by title. Project names appear in bold with their assigned color.

The menu uses the same live indicators as the sidebar: green for a running agent, blue for an unread response and a question mark for a pending question.

Move the pointer onto a segment, or press **1–6 on the numpad**, then release **Alt** to open the selected conversation. The number row also works. Returning to the center or pressing **Escape** cancels. Releasing Alt without a selection does nothing. Losing window focus cancels the menu; **Alt+Tab**, **Alt+F4** and **AltGr** keep their usual behavior. Switching uses normal conversation navigation and preserves drafts and running agents.

## Search and find an archive

Search at the top of the sidebar filters conversation titles, project names and their paths. Projects with results expand during search; clearing the text restores their usual presentation. The archive icon beside **Workspace** shows archived conversations, still grouped by project.

A green dot indicates an active run. A blue dot indicates an unread completed response. These indicators appear on the project and its conversation; green takes priority. Read state is shared across devices.

## Organize projects

Drag a project's name with the mouse to change its position. On touchscreens, use the folder icon. The rest of the list remains available for scrolling. With the keyboard, move the handle using **Arrow Up** and **Arrow Down**; **Escape** cancels a drag in progress.

The order is saved on the server and shared across devices. Each project stays in its pinned or unpinned group. Reordering is suspended during search, in archives and in read-only remote access.

The **Pinned**, **Projects** and category headers show their project counts. Click a header (or press Enter while it has focus) to collapse that section on this device. New projects are pinned first, with a color selected at creation. The project menu also offers a custom color. A thin line in the project color connects its visible conversations. Appearance has separate project and conversation orders: manual, recent at startup, or most recently sent. Automatic sorting preserves your manual order.

The project’s **⋯** menu, also available through right-click, opens [project knowledge](knowledge.md). Editing actions are hidden in read-only remote access.

Each conversation also has a **⋯** menu to rename, pin or unpin it, archive or restore it, and export it as Markdown. On desktop, right-click its row to open the same menu. This menu is hidden in read-only remote access.

Use **Mark as unread** in this menu to mark the last completed response unread on all devices. If the conversation is open, Studio returns to its project overview and saves its draft so it does not immediately become read again. Opening the conversation again marks the visible response read. Empty conversations are unchanged.

Project colors also tint project pins and idle pinned conversations. Existing pastel assignments automatically use the matching vivid swatch. Uncolored projects remain neutral; running, unread and question indicators keep their existing priority.

## Tags and categories

Use **Preferences → Tags and categories** to create two independent lists. Give each label one of the five colors or a custom color. Use **+ Add** to create a label, the **Edit** pencil to change its name or color, and the **Delete** trash button to remove it after confirmation.

- **Conversations**: right-click (or use **…**) → **Tags**. Check any number of tags without closing the menu. They appear under the conversation title. Deleting a tag removes it from all conversations.
- **Projects**: drop a project on a category at the top of the list (on touchscreens, drag its folder icon). You can also use **… → Category**. A project belongs to one category at a time. Choose **None** or delete its category to return it to its original section without changing its pinned status.
- Labels, colors, and assignments are stored on the server. They sync between PCs for included projects. Category disclosure is local to each device. In read-only mode the organization is visible but cannot be changed.

## Open a filtered Explorer

In the dockable workspace, right-click a tab and choose **Add Tab → Explorer**. Open a second Explorer to compare two lists. Select **Categories** to keep matching projects, then **Tags** to keep matching conversations. Projects without matching conversations disappear when a tag filter is active.

Leave a list unchecked to show everything. **No category** and **No tag** select unassigned items. **Any** matches at least one checked tag; **All** requires every choice. Each tab keeps its filters on this device. Click to navigate, or use the same context menu as in the sidebar. Use the sidebar to reorder items or browse archives. It also remains the navigator in classic mode.

## Import and export conversations (.pastudio)

![Import conversations into the fictional Atelier project.](../screenshots/en/desktop-project-import.png)

The `.pastudio` format (v1) transfers complete conversations into another existing project. The archive can be transferred to another PC. Export and import are available on the host PC and from an authenticated remote browser with full control (LAN/Tailscale/PWA), but not in consultation mode.

- Transferred content: complete conversations with their subagents, plus the project Roadmap. Project files, settings, provider keys, memories and the engine are never included.
- Additive import: imported conversations join the target project without deleting anything. Reimporting the same archive is detected and skipped; if the source changed since, new copies are created, never merged.
- When resuming an imported conversation, no manual pick is needed: the source model is reused when configured and available on the destination, otherwise the configured destination default is used (never an old unavailable provider). History keeps the original model records without changing the effective settings. If no usable model is configured, an explicit pick is requested before running.
- Imported conversations arrive already read (no blue dot); the “Imported” badge clears on first open or after 3 minutes, on all devices. No yellow banner blocks resuming.
- Histories may contain secrets (pasted keys, tool output): review the content before sharing an archive.
- External paths quoted in a history are preserved as-is as a record; only new runs use the destination project folder.
- No running process is migrated: only histories are transferred.
- An interrupted import stays pending: preview it and retry without reinstalling anything.
- Archive limit: 128 MB compressed matched on server and UI (256 MB total uncompressed, 128 MB per entry); an archive over 64 MB needs 3.4.1 on both sides.

## Git worktrees

A **Git worktree** provides a dedicated checkout and branch attached to the project repository. The normal mode still works in the project directory. Isolation is an explicit choice, not a change to existing conversations.

### Create and work

In **Files → Worktrees**, open **New worktree**, choose **Worktree** mode, and enter a name. The conversation stays under the original project. The agent and file explorer use the worktree directory. The **Kept worktrees** list lets you reopen a worktree, even if no conversation has started there yet.

The project must be a Git repository with at least one commit and an active branch. The isolated directory starts from the current commit. Uncommitted project changes stay in the original directory; they are not copied, stashed, or deleted.

The branch and effective path identify where the agent works. Its subagents share this directory by default. Dependencies, ignored files, and local secrets are not copied automatically. Prepare the environment if needed before running tests.

### Diff and merge

The diff view shows files and a bounded diff. Untracked files are listed by name, without automatically reading their contents. Oversized output is marked as truncated.

Merging requires confirmation. In this first version, task changes must be committed, the target directory must be clean, and its branch must allow a **fast-forward**. A changed target, diverged branch, or active agent blocks a direct merge. **Prepare merge with agent** lets you ask the agent to prepare commits, resolve conflicts in the isolated directory, and rerun checks. The original directory stays unchanged during preparation; the final merge still requires your confirmation. The agent asks for a decision when a conflict affects the intended behavior. No global commit, push, stash, or reset happens automatically.

### Keep or remove

You can keep the directory to resume the task later. Removing a managed worktree requires additional confirmation if it contains unmerged or uncommitted work. The Git branch is retained; discarded uncommitted changes are not backed up by that branch.

Management actions are available on the PC and from authenticated remote devices with full control, but not in consultation mode. A worktree is **not a sandbox**: processes, ports, databases, and external services remain shared. Projects using executable Git filters are not supported in this V1.

## Browser tab

In the dock workspace, right-click a tab and choose **Add tab → Browser**. In classic mode, select **Browser** in the **Workspace** panel. On [a phone or a tablet](pwa.md#the-browser-of-the-pc-on-the-device), this panel shows the page of the PC. Turn on the **Browser** icon below the message field to allow the agent’s web tools; opening the panel alone does not grant permission. See [isolated profiles and permissions](computer-use.md). On a server, see [what changes](docker.md#the-browser).

- The panel follows the active conversation. Use its padlock to keep it on one conversation, then open a second Browser to view another. A native page cannot appear twice: **Show here** moves it to the panel you chose.
- When the agent opens a page in the active conversation, Studio shows the Browser. Close the dock tab to hide the panel; its pages stay open. Studio respects that choice until you reopen a Browser for the conversation. A background conversation does not take focus.
- A right-click on a link of a conversation, or a long press on an Android device, offers three actions. **Open link** uses the browser of your device. **Open in the integrated browser** opens the page here, in a new tab. **Copy link address** puts it on the clipboard. In the integrated browser, you have control at once, and the agent takes the page back by itself when it needs it. If it already uses the browser during its turn, it keeps it: use **Take control**. This choice is missing where Studio does not show its pages: in read-only access, in a web browser on the PC and on a link in a dialog.
- Enter `google.com` to open `https://google.com`. For `localhost`, a private IPv4 address, `127.0.0.1`, `[::1]`, a `.local` or `.localhost` name, or a host with a port, Studio uses HTTP. You can specify `http://` or `https://` instead. The field does not run web searches.
- For an HTML page on your PC, enter `file:///C:/folder/page.html` or paste its Windows path, with or without quotes. Its neighbouring files load too. Only drives with a letter are accepted: no network share (`\\server\…`) and no `.lnk` shortcut. See [the limits of local pages](computer-use.md#html-pages-on-your-pc).
- Each conversation keeps its page tabs. **+** opens one; **×** or a middle-click closes only that page. Use the arrow keys to switch pages. In the browser toolbar or native page, **Ctrl+T** opens a page and **Ctrl+W** closes the active page. **Ctrl+Tab** or **Ctrl+Page Down** goes to the next page tab; **Ctrl+Shift+Tab** or **Ctrl+Page Up** goes to the previous tab. While you have control, **Alt+Left** / **Alt+Right**, keyboard browser keys and mouse side buttons move through the page’s history. These shortcuts apply only inside Browser.
- A page can ask for the camera, the microphone, the location or another access: you answer at the top of the pane, and the padlock at the left of the address shows your choices. You can also attach files to a page and download. See [the access of a page](computer-use.md#camera-microphone-location-and-other-access) and [files](computer-use.md#sending-and-downloading-files).
- In the Windows app, the button at the right of the page tabs counts conversations with a live browser, across all projects. Sound bars mean another conversation is audible. Open the list to see the active page, tab count and where each browser is displayed. Select a conversation to focus it and show its page here, even if this panel was locked to another conversation. The row actions mute or unmute all its pages, or close them together. Hiding a panel does not mute its pages. A conversation with no pages in memory leaves the list.
- The paired Windows app uses the native view by default. In this mode, a menu or dialog can temporarily freeze the page. Close the last overlapping surface to return to the live page.
- **Select an element** makes a card without clicking the site, whether you or the agent has control. Click the element, or use the arrow keys then Enter; Escape cancels. **References** shows the shortcuts from the latest snapshot.
- In the draft, open the thumbnail (click or Enter) to check what will be sent. Use its × button to remove it. Attach up to **four cards**. Each describes the element at selection time: role and name, short visible text, size in CSS pixels, colors, font, corner radius, page title and address without a query or fragment. The CSS locator is a hint; the action reference can expire and grants no permission.
- The PNG shows only the visible crop, even when the element is larger than the pane. Form values are not sent; protected areas have no image. A model without image support receives text only. If capture is unavailable, Studio keeps a text reference. Text from the site is marked as untrusted data for the model.
- **Take control** pauses the agent’s page actions. Click, type, or scroll inside the pane. **Return control** lets the agent continue. Read-only clients can watch but cannot act.

## Images and attachments

Two separate buttons accompany the input: **Photo** opens the phone or PC image picker; **Attachment** accepts any file type. You can also **drag and drop** files into the conversation, or **paste** images and documents provided to the browser by the clipboard. Normal text pasting remains available.

Previews let you remove an attachment before sending. Draft attachments stay in this browser after a reload. Send them on their own, with instructions, as **Steer** or as **Follow up**. In a conversation, click an image to enlarge it or a file to download it.

![Desktop attachments: image and document in a conversation, draft previews, and separate Photo and Attachment buttons.](../screenshots/en/desktop-attachments.png)

**PNG, JPEG, GIF and WebP** images are sent to the engine with their pixels; choose an image-capable model. Other files are stored on the PC, and their paths are passed to Prime Agent for its tools. Other image formats can be attached as files.

| Per message | Maximum count | Size per attachment | Combined size |
| ----------- | ------------- | ------------------- | ------------- |
| Images      | 4             | 4 MB                | 8 MB          |
| Files       | 8             | 10 MB               | 20 MB         |

You can combine images and files, up to **8 attachments in total**. These features also work on phones over Wi-Fi or Tailscale. Sent files are stored on the PC; drafts belong to the browser in which you prepare them.
