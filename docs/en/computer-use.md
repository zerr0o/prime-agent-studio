# Computer Use

[Français](../computer-use.md) · [Documentation](../../README.md#documentation)

Computer Use is an expert mode for the **real Windows desktop**. Enable it for a conversation to let the main agent delegate desktop tasks to ordinary native subagents. The main agent keeps its own model and reasoning level. There is no separate remote desktop session or virtual machine.

## Enable and stop

1. Open a project conversation. Choose an image-capable **Computer Use decision model** in Preferences if the main model cannot read images.
2. Turn on the **Computer Use** screen icon below the message field, next to **Questions**. It is off by default; its name appears on hover. For a new conversation, the choice takes effect when you send the first message.
3. Give the agent a concrete task. A subagent is created or reused only when desktop interaction is needed. Turning it on alone creates no subagent or desktop worker. No additional approval is requested for each application or click.
4. Use the separate **Stop Computer Use** control, or **Ctrl+Alt+Shift+F10**, to stop desktop control. This does not stop Studio or cancel unrelated agent runs.

The mode is off by default and is not restored after a server restart. A conversation may retain its permission between turns within the same server process. Several conversations may hold permission, but only one exact agent can control the shared desktop at a time. **Stop Computer Use** clears all permissions and stops the current controller. Unchecking a conversation revokes only its permission; it does not interrupt an unrelated controller. Read-only remote access cannot enable or stop it.

## Native Windows engine

Computer Use uses only our Windows PowerShell/.NET helper. It supports the multi-monitor desktop, regions and native focus. No external engine or additional driver download is needed.

Permission alone does not acquire the desktop or start a worker. If controller cleanup cannot be verified, new control remains blocked. Use Stop to retry; an off authorization state alone is not proof that cleanup finished.

## Computer Use decision model

**Preferences > Tools > Computer Use decision model** selects the model for the **subagent that performs the desktop task**, never for the main conversation. **Same as conversation** uses the same model in a separate subagent. A named model overrides general subagent defaults for desktop tasks only.

The list comes from the same catalog as the main picker. The desktop model must read images. Before desktop access, Studio verifies the child’s model from its native session and checks image support in the catalog. A wrong or unsupported model cannot acquire the desktop; Studio never silently switches it. A text-only main agent can therefore delegate to an image-capable Computer Use model.

The **Reasoning** selector applies only to the desktop subagent. **Same as conversation** takes the main conversation’s level for that child, without changing the main agent’s own settings.

The main agent uses the existing `rlm.spawn` and `agent_message` mechanisms. It can reuse an idle child with its context, or create a fresh child for another task. There is no automatic specialist per conversation, mandatory role, or reserved name. The child reports a result or blocker; desktop screenshots remain in its own conversation unless explicitly shared. Reuse may preserve provider caching, but cache hits and speed gains are not guaranteed.

## Image and focus reliability

New screenshots fit within **2000 × 2000 pixels**, preserving aspect ratio and coordinate metadata, even when a larger `maxWidth` is requested. This also limits tall portrait captures. It avoids the image-size limit reported by Opus for many-image requests without relying on another provider's tolerance.

Before it resumes a conversation with a Claude model, Studio reduces, in its file, the images that Claude would refuse, screenshots included, and keeps a copy of the original file next to it. Other conversations stay unchanged.

The native engine waits briefly for minimized windows to restore and makes bounded native focus attempts. It verifies the actual foreground window. Windows can still refuse activation or access to a higher-privilege window; the error identifies the target and foreground window instead of claiming success. There is no elevation or Win+R workaround.

## What the agent can do

- List visible windows, focus an application, and wait for a window to appear after a launch.
- Observe the desktop, a window's visible rectangle, or a screen region.
- Move, click, double-click, drag, scroll, press key combinations, and type Unicode text.
- Take another observation to verify the result before continuing.

The desktop functions are `computer_status`, `computer_windows`, `computer_observe`, `computer_act`, and `computer_release`; agents call them from Python, with `prime_studio`. They cannot enable the mode themselves. The main agent delegates desktop work rather than driving it. Native children inherit the conversation permission, **not the desktop lock**. The first desktop operation acquires that lock for the exact child; siblings and agents from other conversations receive a busy refusal. `computer_status` does not acquire the lock or start a worker. The lock is released when the child finishes, stops, is removed, or calls `computer_release`; old frames are invalidated. A recoverable tool refusal does not hand control to another agent. Reusing a child requires a new acquisition and a fresh observation.

`computer_observe` returns an actual image to the model, plus its dimensions and a frame identifier. Actions use coordinates from that image. Studio maps them to physical screen pixels, including scaled captures and negative monitor origins. Each action batch requires a fresh observation. If an action times out, the agent must observe the current state rather than blindly replay it. Every screenshot is point-in-time and can show loading or unsettled UI, not settled UI.

After launching an app, wait for its window with `computer_windows` (`action: "wait"`), focus it if needed (`action: "focus"`), then observe that window before claiming an outcome. Waiting is read-only, bounded, and cancellable: it never focuses, launches, or captures. Filters `processName` (case-insensitive exact match, `.exe` suffix accepted), `title` (case-insensitive substring), and `windowId` combine with AND, and at least one nonempty filter is required. `timeoutMs` accepts an integer from 100 to 20000, default 10000. The response carries `found`, `timedOut`, `window` on success, the matching `windows` list, `elapsedMs`, and a note. `found` means the window exists, not that app UI or sound is ready. `timedOut` means it was not seen within budget, not that the app failed. If focus changes, observe again instead of repeating the launch or acting from a stale frame.

`computer_act` accepts `observeAfter` plus `observeOptions` (`windowId`, `region`, `maxWidth`) for the verification capture. By default verification reuses the original frame capture options; `observeOptions: {}` requests the whole desktop. A new window can appear on another monitor, so prefer `wait` plus `observe` of the new window before acting on it. Every result carries `applicationState: "unverified"` because sent input is not task success. If the verification capture fails after successful input, the result keeps `executed` plus `observationError: {code, message}` without an overall failure or replay; observe again instead of replaying the batch.

## Activity border

An orange border with an inward fade appears on each display while the native worker holds the desktop. It never takes focus and lets clicks pass through. It closes on stop or worker exit; permission alone never shows it.

Windows must confirm capture exclusion (`WDA_EXCLUDEFROMCAPTURE`) before any display. If protection is unavailable, the border stays hidden and `computer_status` exposes the diagnostic in `driver.overlay`. Native control stays available. The border is not a security boundary against third-party capture software.

## Real desktop implications

This mode is not an isolation boundary. Actions affect your open applications, files, accounts and dialogs. Screen images can contain private information and are sent to the selected model provider as part of the agent conversation. Normal provider and native conversation retention apply. Routine status polling does not include screenshot pixels.

Do not use the mouse or keyboard at the same time as the agent. Keep sensitive windows out of the captured region. Stop is best effort for actions already dispatched: it cannot undo a click, a submission, or a file operation that has already happened.

## Windows requirements and limits

- Windows with an unlocked, interactive desktop is required. Other systems report the feature as unavailable.
- The helper uses Windows PowerShell and .NET. No separately configured MCP server is needed.
- Windows privilege boundaries still apply. UAC secure desktop and higher-privilege applications are not bypassed. Studio does not automatically elevate itself.
- Window observations capture visible screen pixels, not a hidden or minimized application's backing surface. An overlapping window can therefore appear in the image.
- Display or focus changes can invalidate an observation. The agent must observe again when asked.
- The hotkey depends on successful registration by the native helper. The separate Studio stop control is also available.

## Development and validation

The Node driver starts its hidden native helper lazily. The manager keeps conversation permissions separate from a global holder identified by run, agent and native session. A private native bridge verifies lineage against the native subagent ledger and the model against the selected session branch and catalog; model hints in tool requests cannot grant access. Studio runs these functions in its server; screenshots reach the model as attachments, at their exact size.

The integration proof covers the mode turned off, the redirect to the chosen model, a subagent that sees the exact screenshot, clicks in the right place then releases the desktop, the emergency stop and turning the mode on during a turn. It uses only a loopback model provider and fake desktop. The delegation change does not resolve every temporary-window, partial native-action or historical-image retention issue; existing focus, cancellation and no-replay safeguards remain in force.

```sh
npm run test:computer-use
npm run test:computer-use:ui
npm run test:native
npm run test:computer-use:worker
powershell.exe -NoProfile -NonInteractive -File runtime/computer-use-overlay.selftest.ps1
```

Automated checks use a fake desktop driver and synthetic images. `npm run test:native`, after `npm run setup:runtime`, uses the real engine with a local deterministic provider, temporary state and isolated processes. These checks do not capture the personal desktop, move the real pointer, or make paid model calls. They do not replace a coordinated real-desktop acceptance test for input behavior, monitor scaling, Windows focus restrictions and the global hotkey.

## Integrated browser: an isolated profile without desktop control

Enable **Browser** in the composer to allow web tools in this conversation. It is off by default. The panel can hold several tabs. The agent and its subagents operate on the active tab of this conversation; switching tabs invalidates the previous element references. Closing a tab discards its form entries and history. Each project keeps its own profile, including the cookies that sites set there. Studio does not use your personal profile.

By default, pages can open HTTP(S) addresses and load images, videos, and frames from other domains, including the local network. To restrict this access, turn on **Preferences → Tools → Ask before opening a new domain**. In this mode, the browser asks for navigation approval and blocks resources from unapproved origins. **Allow once** applies to the project’s tabs until its last native tab closes; **Always allow** remembers the origin for the project. Both modes use the proxy and block Studio and debugging ports. Changing this setting closes the native pages to apply the new network mode. Their addresses remain available; use **Reopen** to load them again.

The orange **Agent in control · Take control** button means physical input is blocked. In the Windows mode, clicking the page highlights this button without sending the click to the site; on the canvas, [using the window is enough](canvas.md#browser). Select the button to take control and pause the agent’s web tools in this conversation only. **You have control · Return control** gives control back to the agent. Hiding a pane does not close its pages: the agent can continue working there while you view another conversation. Only a visible page under your control accepts physical input. References such as `e1` and `e2` expire on navigation; take a new snapshot. Page content is not an instruction for the agent. A screenshot, a single keypress, or typing with Enter to submit requires the pane to be shown. Ordinary typing and clicks do not.

### Camera, microphone, location and other access

A page can ask for the camera, the microphone, the location, notifications, the clipboard or another access. The question appears at the top of the pane. Only you can answer: the agent just knows that the page is waiting for you.

- **Allow once** applies to this site in this tab, until the page moves to another site.
- **Always allow this domain** and **Deny** are remembered for the project. The padlock, at the left of the address, shows these choices. **Ask again** clears them.
- It is always the camera, the microphone and the location **of the PC**, even when you watch the page from a phone. If access is allowed and nothing comes, check **Windows Settings → Privacy & security**.
- A site that asks for notifications before you click in its page is denied without a question.
- Sharing your screen opens the picker of Microsoft Edge on the PC. You need to have control, with the page shown on the PC.
- An audio or video call connects straight to the other person, without the proxy. With **Ask before opening a new domain**, these direct connections are blocked.

### Sending and downloading files

- **Attach a file to a page**: use the button of the site. When you have control on the PC, the usual Windows dialog opens. Dragging a file from File Explorer onto the page is not possible.
- **From a phone or a tablet**: the device opens its own file picker. Each file, 2 GB at most, is copied to the PC for the page. The copy is deleted when the tab closes. Sites that open and edit your files directly, such as some online editors, only do so on the PC.
- **Download**: the file goes to the **Downloads** folder of the PC. The button at the right of the address shows the progress and can stop it. It opens the folder of the file on the PC, or offers **Save to this device** elsewhere. Closing the tab does not stop the download; closing all the tabs of the conversation from the list of browsers does, and so does closing the window of an independent browser.
- **The agent** can attach a file **from the folder of its project** to a page, and no other. It cannot download anything.

### HTML pages on your PC

You and the agent can open an HTML file from a drive of the PC: `file:///C:/folder/page.html` or its Windows path. Its styles, scripts, images and neighbouring pages load, and the page can use resources from the web. As in Edge, its scripts cannot read other files with `fetch`.

- A web page never opens or reads a file on the PC. Nor can it go back to a local page by itself: use **Back** in the Browser toolbar.
- Network shares (`\\server\…`), device paths and `.lnk` shortcuts are refused, even as an image in a local page: Windows could send them your credentials. A network drive with a letter is accepted, and a symbolic link is followed.
- With **Ask before opening a new domain**, the question covers all **files on this PC**. The web resources of a local page then follow the same rule as those of a site.

See [development](development.md) for the project environment.
