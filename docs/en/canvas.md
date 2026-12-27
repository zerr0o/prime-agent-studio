# Canvas mode

**English** · [Français](../canvas.md) · [← Back to the README](../../README.md)

Canvas mode lays your conversations out on one large surface, grouped by project. Zoom to go from the overview to a single conversation. The Windows mode (tabs and panels) is still there and does not change.

It also works in the [PWA](pwa.md), on a [phone or a tablet](#on-a-phone-or-a-tablet), with the same layout as on the PC.

## Switch modes

The **Canvas** button is at the top right. It becomes **Windows** on the canvas and stays in the same place. Conversations shown on both sides glide to their new place in 250 ms. Any action interrupts the animation. It is skipped when the system reduces motion.

- The first time, the canvas starts with the conversations open in tabs.
- After that, each mode keeps its own layout. Opening, closing or moving in one never changes the other.
- The active conversation is shared. Back in the Windows mode, it is shown in a tab, within the usual limit of 16.

## Add and arrange

| Action | Effect |
| --- | --- |
| Click a conversation in the sidebar | Adds it near the others of its project, or goes to it if it is already there |
| Drag a conversation from the sidebar | Places it where you drop it |
| Right-click the background or inside a frame | New conversation, existing conversation or tool, at the click |
| Drag the header of the selected window | Moves it; it stays in its project |
| Drag the title of a project | Moves the whole project |
| Drag an edge or a corner | Resizes the window |
| × in the header of a window | Removes it from the canvas; the conversation is kept |

The frame of a project follows its windows. Right-click its title, or the header of a conversation, to open the usual menus.

## Move around

| Action | Effect |
| --- | --- |
| Drag the background or a window that is not selected, or the middle button anywhere | Moves the view |
| Click a window, anywhere on it | Selects it: its outline lights up. A conversation becomes active, ready to type |
| Click, wheel or text selection in the selected window | Acts directly inside |
| Wheel everywhere else | Zooms around the pointer |
| Click beside the windows | Leaves none selected |
| **Ctrl** + wheel, or pinch | Zooms everywhere |
| Hold **Ctrl** and move the mouse | Joystick: the view steps back to 40% and travels that way, faster as the mouse moves away. Let go with the ring over a window to open it; otherwise the previous zoom comes back |
| **Ctrl + F** | Searches the active conversation. The view joins it if it is too far |
| Double-click another window, or a header | Centers it at 100%, or slightly less if it is larger than the screen. A second double-click goes back to the previous view |
| Double-click a project | Frames its windows |

At the bottom right: zoom, actual size, **Show everything** and previous view. At the top right, **Auto zoom** chooses whether the view comes to the window you select, or stays where it is. Each device keeps its own choice.

From the keyboard: arrows to move, **+** and **-** to zoom, **0** for 100%, **1** to show everything, **Esc** to go back. On a window: **Enter** opens it, **Shift** + arrows moves it, **Delete** removes it, **Shift + F10** opens the menu.

These rules are the same for every window and at every zoom. The click that selects does nothing else: no button is pressed by mistake. The view only moves if the window reaches out of the screen, just enough to show it whole. A window that is not selected never moves: dragging it moves the view, as with a finger. To move a window, select it, then take it by its header.

Faint dots in the background make moves visible and give way around the pointer. The graphics card draws them. To hide them: **Preferences → Appearance → Dots behind the Canvas**.

## On a phone or a tablet

The Canvas button is at the top right. On a phone, the side menu stays within reach at the top left of the canvas.

| Gesture | Effect |
| --- | --- |
| Tap a window | Selects it and shows it at a size you can read. The keyboard only opens when you tap a field |
| Drag in the selected window | Scrolls its content |
| Drag anywhere else | Moves the view, even over another window |
| Pinch | Zooms, everywhere |
| Tap a conversation twice | Opens it in large, in the classic view. The Canvas button leads back |
| Tap the name of a project | Frames its windows |
| Long press, then drag | Moves the window or the project. It rises as soon as you hold it |
| Drag the bottom right corner of a window | Resizes it |
| Long press without moving | Opens the menu of the conversation, or the menu to add something on the background |

- On a wide touch screen, such as a tablet held sideways, a double tap keeps the conversation on the canvas.
- To spare the memory, eight conversations stay live at a time. The others are thumbnails until you come closer.
- A Browser shows its page as soon as you tap its window. After that, one finger acts in the page; two fingers still zoom the canvas. The page is as large as its window, as on the PC: enlarge the window to see more of it, then pinch to read closely. See [the browser of the PC on the device](pwa.md#the-browser-of-the-pc-on-the-device).

## What each zoom level shows

- **Up close**, from about 60%: the conversations and the tools, as in a tab.
- **In between**: the same windows, with a larger header: title, tags and a colored dot for the state.
- **From afar**, below about 20%: the name of the project, with the number of active agents, questions waiting and errors. A drag always moves the view.

**Everything stays live.** Near or far, on screen or not, and even while you are in the Windows mode, a window is neither closed nor loaded again: you find it as you left it. The answers of all the agents are written live; while the view moves, the display waits until it stops. Beyond 60 conversations, the furthest ones become thumbnails.

## Tools

The right-click menu offers the tools of the **Add Tab** menu: Roadmap, Session, Agents, Files, Performance, Explorer, Browser, Media and Activity.

- **Floating**: added from the background or a frame, the tool follows the active conversation.
- **Linked**: right-click the header of a conversation, then **Add a linked tool**. A line joins it to that conversation and it moves with its project.
- The padlock in the header links the tool to the active conversation, or releases it. The Explorer has none.
- A command such as `/roadmap` opens the tool next to its conversation.
- Removing a conversation leaves its tools in place: they become floating.

### Browser

In the Windows application, the Browser is a window of the canvas: address, page tabs, permissions, **Take control** and element picking work as they do in a tab. A page is never shown in two places.

- **Always the real page.** It stays displayed at any zoom, during moves and under another window: a video stays smooth. It always keeps the same size: neither the video nor the scroll position moves. Far from the screen, its image stops and it goes on, sound included.
- **Protected video.** A film protected against copies is only seen when the view is at rest and the window whole and uncovered. Otherwise it is black. The Windows mode always shows it.
- **Drag and drop.** Moving something inside a page, such as a card or a row of a list, works in both modes. Nothing can be dropped into a page from outside.
- **One click to use it.** The first click, on the page or on the header, takes the window in use and is not passed on to the site. From then on, clicks, wheel and keyboard go to the page, at any zoom, even when the window reaches beyond the screen.
- **Wheel.** It scrolls the page you are using and zooms the canvas everywhere else. **Ctrl** + wheel, the joystick and a drag of the middle button zoom or move the canvas, even over the page. A plain click of the middle button stays with the page.
- **You or the agent.** In a linked Browser, you have control as long as its window is the one you are using. The agent gets it back as soon as you go elsewhere, or when it needs it. If it has already used the page since your message, it keeps it: a click then shows a message and **Take control**. Taken with this button, control stays yours until **Return control**.
- **Agent.** When it opens a page in the active conversation, a tied Browser appears next to it. Seen from close, the view steps back if needed to show both. The agent goes on while you move around, from a distance, off screen and even in the Windows mode.

The page is not shown on a device with read-only access, nor in a web browser opened on the PC itself.

### Independent browser

For music, videos or a page to keep in sight. It is at the very bottom of the right-click menu of the canvas, and of **Add Tab** in the Windows mode, in the Windows application and on [an Android device](pwa.md#the-browser-of-the-pc-on-the-device). You can open several.

- **Tied to nothing.** It follows neither the active conversation nor a project, and has no padlock. The canvas and the Windows mode each have their own.
- **Yours alone.** The Browser tools of the agents can neither list it, read it nor act on it. **Computer Use**, if you turn it on, sees the screen, so this window too.
- **The sound goes on** from a distance, off screen, in the other mode, in a hidden tab and while the interface reloads. Studio never closes these pages to free memory. Closing the window or the tab stops the page. The speaker button mutes it.
- **After a restart of Studio**, the tabs and addresses come back. Nothing starts by itself: click **Reopen**.
- **Signed-in sites.** All the independent browsers share one profile, apart from the one of your projects. To erase it, quit Studio, then delete the folder `%LOCALAPPDATA%\com.primeagent.studio\native-browser\9f6f9443615fd4794df592d80a6f576f43562cad7403edd59e0db76e9e28c807`. The open addresses are in `data\independent-browsers.json`.

## What is saved

**The same layout everywhere.** The windows of the canvas, their place, their size and the conversation each tool is linked to are saved by Studio, in `canvas-layout.json` in its data folder. Every device that opens this Studio shares them.

- **Kept by each device**: the zoom, the view, the window on top, the mode on screen, and the conversations not sent yet.
- **Delay**: a device sends its changes after a short pause. The others receive them within about 10 seconds, or when you come back to the page.
- **Two devices at once**: for each window, the last change wins. A window you are holding does not move.
- **Removing a window** removes it on every device. The conversation stays.
- **Offline**, you go on. Your changes are sent when you are back, without erasing those of the others.
- **First opening**: a layout already on the device is joined with the one of Studio, nothing is lost. For a window known by both, the place saved by Studio is kept.
- **In read-only access**, the layout can be read but not changed.
- **Browsers**: their pages run in the Windows application of the PC, and show on one device at a time. Closing an independent browser ends its page, wherever you do it.

Each device also keeps a copy in its browser, separately from the layout of the tabs. Thumbnails stay in memory: the content of conversations is not added to this storage. A deleted conversation keeps a placeholder that says so; remove it by hand.
