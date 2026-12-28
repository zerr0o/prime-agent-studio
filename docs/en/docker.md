# Studio on a server

[Français](../docker.md) · **English** · [← Back to the README](../../README.md)

Studio and its agents run on a Linux server and carry on when your PC is off. You find them in the browser of all your devices. This version is **experimental**: also read [what is still missing](#what-is-still-missing).

## Install

You need:

- **A new Linux server**, x86-64 or Arm64, for example a VPS with Ubuntu 24.04. Allow 4 GB of memory and 10 GB of disk, plus the room for your projects.
- **A [Tailscale](https://tailscale.com) account**, free for personal use. It links your devices to the server through a private address. Nothing is open to the Internet.

**1. Connect to the server.** On your PC, open **Terminal** and type, with the address your host gave you:

```bash
ssh root@server-address
```

**2. Paste this line.** It installs Docker if it is missing, then Studio. If you are not `root`, replace `sh` with `sudo sh`:

```bash
curl -fsSL https://raw.githubusercontent.com/zerr0o/prime-agent-studio/main/docker/install.sh | sh
```

**3. Open the links it shows**, or their QR code with your phone. The first one adds the server to your Tailscale network. If your network has no HTTPS addresses yet, a second one leads to the page where you enable them. The installation then goes on by itself.

**4. Write down the address and the access code.** On each device, install [Tailscale](https://tailscale.com/download) with the same account, then open the address. It looks like `https://studio.your-network.ts.net`.

In Studio, then connect a [provider](providers.md) and create your first project.

- **On a phone**, [install Studio as an application](pwa.md#install-on-each-device). Its icon has the colors of Studio, inverted, so that you do not mistake it for the one of your PC.
- **After 180 days**, Tailscale asks by default to connect the server again. To avoid it, open [your machines](https://login.tailscale.com/admin/machines) and choose **Disable key expiry** in the menu of `studio`.
- **To repair the installation**, or to see the address again, run the same line. It never erases anything.

## Your projects

They live in the `/projects` folder of the server.

- **New project**: give a name, and Studio creates the folder. Then ask the agent to clone your repository there.
- **Private repository**: create a key with `docker compose exec studio ssh-keygen -t ed25519`, then add to your Git account what `docker compose exec studio cat /home/node/.ssh/id_ed25519.pub` shows.
- **Subscription account**: the sign-in page ends on a `localhost` address that does not open. Copy that whole address and paste it in Studio, in the field it offers.

## The browser

The [built-in browser](navigation.md#browser-tab) runs on the server, and its pages show on the device you have in hand: with the mouse and the keyboard on a computer, with your fingers on a phone.

- **Sign in to an account**: when a command of the agent opens a page, for example `gh auth login`, this page appears beside the conversation. Sign in there, and the command goes on.
- **You stay signed in** to your sites, project by project, after an update too.
- **`localhost` is the server**: open there what your agents have running.
- **The agent can use it**, as on a PC, if you allow it under the message field.
- **Files**: what you download lands on the server, then **Save to this device** gives it to you. A file of your device can also be attached to a page.

It takes almost no memory as long as no page is open, then about 250 MB, and more for heavy pages. A page that nobody uses for an hour closes; a button opens it again.

Three differences with the browser of a PC:

- **There is no sound.**
- **Passkeys do not work.** Choose another way to sign in, for example your password.
- **Some sites ask for one more check** the first time, because they see the address of your host.

## Update

**Update available** appears next to **Preferences**. Open **Preferences → Updates**, then **Update Studio**.

The new version downloads while your agents work. Studio restarts as soon as they are done, and asks for your access code again. If it does not start, the previous version comes back. Your accounts, your conversations and your projects stay in place.

## Useful commands

On the server, always from the Studio folder: `cd /opt/prime-agent-studio`.

| To | Command |
| --- | --- |
| Change the access code | `docker compose exec studio node /app/docker/setup.mjs code` |
| Read the logs | `docker compose logs --tail 50 studio` |
| Stop, then start again | `docker compose stop`, then `docker compose up -d` |
| Update without the button | `docker compose exec studio touch /run/updates/request/now` |
| Erase everything, **projects and accounts included** | `docker compose down -v` |

Each update replaces `compose.yaml`, unless you have changed it. Your choices go in `.env`:

- `COMPOSE_PROFILES=tailscale,updates`: what runs beside Studio. Without `updates`, the update button goes away.
- `STUDIO_IMAGE=ghcr.io/zerr0o/prime-agent-studio:beta`: to follow beta versions too.

After a change, run `docker compose up -d`.

### Add tools

The agents have Git, Python, Node.js and what it takes to compile, and they install the rest in their folder. They cannot add packages to the system. For that, create `compose.override.yaml` next to `compose.yaml`:

```yaml
services:
  studio:
    image: studio-with-my-tools
    build:
      dockerfile_inline: |
        FROM ${STUDIO_IMAGE:-ghcr.io/zerr0o/prime-agent-studio:latest}
        USER root
        RUN apt-get update && apt-get install -y php-cli golang
        USER node
```

Then run `docker compose up -d --build`. Updates keep your tools.

### Back up

Everything is in two volumes, `home` and `projects`. Studio is stopped during the copy:

```bash
docker compose stop
docker compose run --rm -T --entrypoint tar studio cz -C / home/node projects > studio.tar.gz
docker compose up -d
```

This file contains your accounts: keep it somewhere safe. The sites open in the browser are not in it: on another server, you will sign in to them again. To put it back, on this server or another one, replace the second command with `docker compose run --rm -T --entrypoint tar studio xz -C / < studio.tar.gz`. The connection to Tailscale is not in it: on another server, the installation makes it again.

## Without Tailscale

End the installation line with `sh -s -- tunnel` instead of `sh`. You then open Studio through an SSH tunnel, to leave open on your PC:

```bash
ssh -N -L 4088:127.0.0.1:3088 root@server-address
```

Studio is at [127.0.0.1:4088](http://127.0.0.1:4088). Closing the tunnel does not stop the agents.

## Security

- **Keep this server for Studio.** The agents run commands there, and your accounts are stored there. The container keeps them apart from the rest of the server, without being an absolute protection.
- **Never publish port 3088 on the Internet.** At this address, Studio asks for no password. It is only open on the server itself; Tailscale goes through another port, with the access code.
- **Tailscale runs apart.** The agents cannot use it to reach your other devices.
- **The browser runs apart**, without a direct network and without access to your projects or to the accounts of Studio. What it asks for goes through Studio. An agent that you trust with it can act on the sites where you are signed in.
- **The update service commands Docker**, so the whole server. It runs apart, without a network. All the agents can do is ask it to install the official version.

## What is still missing

- [Computer Use](computer-use.md), for Windows only.
- A public address, without Tailscale or a tunnel.
- A button to clone a repository or browse the folders of the server.
