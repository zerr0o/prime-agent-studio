# Install Prime Agent Studio

**English** · [Français](../pwa.md) · [← Back to README](../../README.md)

The PWA opens Studio with an icon and a dedicated window. It uses the same engine on the PC, the same sessions and the same access code as the remote website.

## Prepare the HTTPS address

Connect the PC and phone to the same Tailscale network. On the PC, open **Preferences → Remote access** and enable **Tailscale HTTPS**.

The panel configures **Tailscale Serve in private mode**, preserves the existing code and displays the HTTPS address and its QR. If no remote access exists, it creates a code shown once without enabling LAN or HTTP Tailscale access. Activation applies immediately, without restarting or interrupting agents.

If MagicDNS or HTTPS needs account approval, use **Open Tailscale**, follow Tailscale’s instructions, then return and click **Try again**. Another service on HTTPS port 443 or a public Funnel configuration is preserved; the panel reports the conflict.

Open the displayed `https://pc-name.network-name.ts.net` address or scan its QR with Tailscale connected on the phone. HTTP addresses on a LAN or Tailscale IP still work for the website, but HTTPS is required for full installation on the phone.

### Command-line alternative

From the project folder on the PC:

```powershell
npm run pwa:enable
```

The command preserves the existing code or creates one. If Tailscale requests account approval, follow its link, then run the command again. It also refuses to replace another service.

Unlike the panel, this command requires a restart. **After runs finish**, apply the configuration:

```powershell
npm stop
npm run start:silent
```

## Install on each device

| Device        | Installation                                                                                                                                                                   |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Android       | Open the HTTPS address in Chrome, then choose **Install Studio** on the access page or in the sidebar. The browser menu also offers **Install app** or **Add to Home screen**. |
| iPhone / iPad | Open the address in Safari, use **Share → Add to Home Screen**, then enable **Open as Web App** if offered.                                                                    |
| PC            | Open Studio in Chrome or Edge, then use **Install Studio** or the browser’s install command. The local `http://127.0.0.1:3088` address also works on the PC.                   |

Once installed, open the Prime Agent icon. The code may be requested again in this window. Install from a normal browser window; private browsing does not support installation.

**Install Studio** opens the native installation dialog when available. Otherwise, it shows device-specific instructions. The button disappears when Studio is running as a standalone application.

The [Canvas mode](canvas.md#on-a-phone-or-a-tablet) works there with your fingers, with the same layout as on the PC.

## The browser of the PC on the device

On an Android tablet or phone with full control, the [Browser](navigation.md#browser-tab) tool shows the real page of the PC: you touch it, scroll it and write in it, with its sound. It works in **Workspace → Browser**, in a tab on a large screen, and on the [canvas](canvas.md#on-a-phone-or-a-tablet), for a linked or an independent browser.

- **On the PC**: the Windows app must be open. It can stay minimized, and the page does not need to be shown there.
- **From a link**: press and hold it, then choose **Open in the integrated browser**. A `localhost` address of your project then opens on the PC, where it exists.
- **Size**: on the canvas, the page is as large as its window: enlarge the window to see more of it. Elsewhere, it takes the size of the screen, slightly reduced on a phone. When you leave, it gets the one of the PC back. The keyboard does not change it: the page moves up to show the field.
- **One device at a time.** The last one to open the page gets it. The other one says so, with **Show here** to take it back. The PC can take it back too.
- **You or the agent**: same rules as on the PC. **Take control** is at the right of the page tabs; on the canvas, touching the window is enough.
- **Keyboard**: it opens when you tap a field. For a field that does not open it, such as one in a frame of another site, use the **Keyboard** button. Lists and dates open with the picker of the device.
- **Files**: when a page asks for a file, the device opens its own picker, photos included. A download goes to the PC, and **Save to this device** gives you a copy. See [files](computer-use.md#sending-and-downloading-files).
- **Camera, microphone and location**: a page always uses those of the PC.
- **Full screen** gives the whole screen to the Browser, with its tabs and its address. The same button leaves it, or the Back gesture of Android.
- **When you leave**, the page goes back to the PC: 10 seconds after leaving the tool, 20 seconds after leaving the app, unless you are listening to sound. After sleep or a network cut, it comes back by itself.
- **Sound**: it comes out of the device and of the PC too. For a quiet room, mute the PC with its keyboard: the device goes on. The speaker button only mutes the device. All the pages of the same project are heard together; an independent browser is never mixed with a project.
- **[Independent browser](canvas.md#independent-browser)**: on the canvas, press and hold the background. In the Windows mode, choose **Add Tab**, with the **…** button of the tabs or by holding a tab. This tab only exists on this device: close it there to end its page. It needs a wide screen: on a tablet held upright it disappears, and it comes back once flat.
- **Protected video** (Netflix, for example): its picture stays black on the device.
- **Select an element** and **References** stay on the PC.

The picture, the sound and your gestures go straight between the PC and the device, encrypted, without any outside service. Both must be on the same network or connected to Tailscale. The PC opens UDP ports only while the page is shown. With read-only access, the tool says that the browser is shown on the computer.

## Several PCs

The PWA can list several PCs that run Studio. Each PC keeps its own gateway, access code and sessions.

1. On the PC to add, open **Preferences → Remote access**, enable an access, then click **QR code**.
2. On the phone, open **Machines** in the side menu, then **Scan a QR code**. If the camera is unavailable (HTTP address, permission denied), the button offers to take a photo of the QR code.
3. Check the address that was read, add a name if needed, then tap **Add**. A scan only fills in the form: nothing is added without your confirmation.

**Enter an address** accepts a Tailscale HTTPS address (`pc-name.network-name.ts.net`) or the PC IP on the local network or Tailscale (`192.168.1.20`, port 3089 by default). The pencil renames a machine or changes its address. **Remove from the list** needs a second tap.

When at least one other machine is saved, the PWA opens on the list. Otherwise, it opens Studio directly, as before. An already installed PWA may keep its previous start address, especially on iPhone: then open **Machines** from the side menu. The list stays available when the PC it was installed from does not answer, and the reconnection screen offers **Open another machine**.

Another PC opens at its own address: in the installed app, the system may show it with a browser bar. It asks for its own code the first time, then keeps its session. Notifications and passkeys stay tied to the address the PWA was installed from. An HTTP address opens like the website, without these features.

The list is stored on this phone, for the PWA address. It contains only names and addresses, never a code or a session.

## Connection, drafts and updates

The PC must stay on with the server running to send messages or follow agents. Remotely, Tailscale must be connected on both devices. Closing the PWA leaves runs working on the PC.

The reconnection screen becomes available after a first successful visit. If the network or PC becomes unreachable, it prompts you to check connectivity and **Try again**. Conversations, tool results and sent files are not cached by the PWA. Already-saved drafts remain in this device’s storage, just as on the website.

HTTP and HTTPS addresses and different browsers have separate storage: local drafts are not transferred between them automatically. Sessions stored on the PC remain shared.

When opened, the interface checks its files on the server and downloads only the ones that changed; no automatic reload is imposed during a session. After updating server code, restart once runs finish, then reload the application.

## Gateway and configuration

Tailscale Serve terminates HTTPS and forwards requests to port **3090 on `127.0.0.1`**. This gateway retains access-code and permission checks. It does not expose desktop-only configuration routes. The engine remains on `127.0.0.1:3088`. No public exposure through Funnel is configured.

Configuration is in `.local/lan-access.json`, under `tailscale.https`: `enabled`, `origin` and `port`. Existing LAN and Tailscale HTTP access remain independent. **Connection options** lets you change the gateway’s local port, 3090 by default, without changing the HTTPS address visible within your Tailscale network.

Disabling the **Tailscale HTTPS** switch immediately closes the local gateway without interrupting agents. The private Serve forwarding remains configured for reactivation; it no longer grants access to Studio while the gateway is closed. If Serve only serves Studio on 443, `tailscale serve --https=443 off` also removes this HTTPS listener.

For troubleshooting, check `.local/logs/server.log` and `tailscale serve status`. The `pwa:enable` command is reusable; it refuses to replace another service or a public Funnel configuration on the same address.

## Mobile notifications (closed PWA)

**Preferences → Notifications → Mobile notifications** enables **Questions** and **Turn ends** alerts on this device. Subscription is per device and off by default.

How it works: the PWA subscribes via Web Push VAPID, the server sends a generic encrypted notification (no project, no prompt, no question content), the service worker always displays it and a click reopens the relevant session. If the PWA is in the foreground, sending is skipped on a best-effort basis via a short presence lease; a notification already received stays displayed (`userVisibleOnly` browser constraint).

Requirements: PWA installed from the Tailscale HTTPS address, notifications allowed, PC on with active server, Tailscale connected on both sides. On iPhone/iPad: iOS 16.4+, Safari, Share → Add to Home Screen, then open from the icon and allow. Read-only devices may subscribe without gaining answer rights.

Privacy and security: generic text only, browser-vendor relay (Google/Apple/Mozilla) required, only recognized push hosts accepted (no redirects, no local/private/custom hosts), bounded subscription count, per-device ownership token, no enumeration or endpoint/key logging. Subscription persists after sign-out until explicitly disabled; expired subscriptions (404/410) are purged.

If the device lost its token (cleared storage): the server refuses proofless re-registration and never transfers the old registration. To recover, disable then re-enable alerts: this revokes the browser registration (the old endpoint dies with it) and creates a fresh one. Never bypass this proof server-side.

[PWA installation requirements — MDN](https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Guides/Making_PWAs_installable) · [Tailscale Serve](https://tailscale.com/docs/reference/tailscale-cli/serve)

## Optional passkey sign-in

On the mobile Tailscale HTTPS address, sign in with your Studio code, then open **Preferences → Remote access → Create a passkey**. Name the key, confirm the current eight-digit access code, and approve the device prompt. Depending on the device, this uses Face ID, a fingerprint or its unlock PIN. Your password manager may synchronize the key.

Next time, choose **Sign in with a passkey** on the sign-in page. The access code remains available as a fallback. From the PC, the same preferences section lets you revoke keys and disconnect sessions authenticated with them. Changing the Studio access code invalidates existing keys; register again afterward. Passkeys are tied to the exact HTTPS address and are unavailable over LAN HTTP.
