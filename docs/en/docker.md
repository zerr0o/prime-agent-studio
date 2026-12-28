# Studio on a server

[Français](../docker.md) · **English** · [← Back to the README](../../README.md)

With Docker, Studio and its agents run on a Linux server and carry on when your PC is off. You find them in your browser. This is **experimental**: first read [what is still missing](#what-is-still-missing).

## Before you start

- A Linux server, x86-64 or Arm64, with Docker and Docker Compose. Allow 4 GB of memory and 10 GB of disk, plus the room for your projects.
- **Keep this server for Studio.** The agents run commands there, and your accounts are stored there. The container keeps them apart from the rest of the server, without being an absolute protection.
- **Never publish its port on the Internet.** At this address, Studio asks for no password: whoever reaches it commands your agents. It is only open on the server itself, and you get there through an SSH tunnel. For your other devices, use [Tailscale](#open-studio-on-your-devices), which goes through an access code.

## Install

On the server:

```bash
git clone https://github.com/zerr0o/prime-agent-studio.git
cd prime-agent-studio
docker compose up -d --build
```

The first build downloads the engine and the tools of the agents. After that, Studio starts again with the server.

## Open Studio

On your PC, open the tunnel and leave it open:

```bash
ssh -N -L 4088:127.0.0.1:3088 user@server-address
```

Then open [127.0.0.1:4088](http://127.0.0.1:4088). Port 4088 leaves 3088 to the Studio of your PC. Closing the tunnel does not stop the agents.

## Open Studio on your devices

With [Tailscale](https://tailscale.com), you open Studio on your PC, your phone or your tablet without a tunnel, at a private HTTPS address. Nothing is published on the Internet.

1. On the [DNS](https://login.tailscale.com/admin/dns) page of Tailscale, check that **MagicDNS** and **HTTPS Certificates** are on.
2. On the server, write `COMPOSE_PROFILES=tailscale` in the `.env` file of the Studio folder, then run `docker compose up -d`.
3. In Studio, opened through the tunnel, go to **Preferences → Remote access** and turn on **Tailscale HTTPS**. The first time, **Open Tailscale** adds the server to your network. Then come back and click **Retry**.
4. Write down the access code, shown only once. Open the address, or its QR code, on a device connected to Tailscale.

The address looks like `https://studio.your-network.ts.net`. On a phone, you can also [install Studio as an app](pwa.md#install-on-each-device). Its icon has the colors of Studio, inverted, so that you do not mistake it for the one of your PC.

- **After 180 days**, Tailscale asks by default to connect the server again. To avoid it, open [your machines](https://login.tailscale.com/admin/machines) and choose **Disable key expiry** in the menu of `studio`.
- **The agents stay apart**: Tailscale runs in its own container. They cannot use it to reach your other devices.

## Connect an account

Paste an API key as you would on the PC. For a subscription account, the page ends on a `localhost` address that does not open: copy that whole address and paste it into Studio, in the field that it offers. See [Providers](providers.md).

## Your projects

They live in the `/projects` folder of the server.

- **Add a project**: in the conversation of the `projects` project, ask the agent to clone your repository. Then **New project**, with the address `/projects/repository-name`.
- **Private repository**: create a key with `docker compose exec studio ssh-keygen -t ed25519`, then add to your Git account what `docker compose exec studio cat /home/node/.ssh/id_ed25519.pub` shows.
- **Other tools**: the agents cannot install system packages. Write them in a `.env` file, for example `PACKAGES=php-cli golang`, then run `docker compose up -d --build` again.

## Update

Wait until the agents are done, because Studio restarts:

```bash
git pull
docker compose up -d --build
```

Your accounts, your conversations and your projects stay in place.

## Back up

Everything is in two volumes, `home` and `projects`. Studio is stopped during the copy:

```bash
docker compose stop
docker compose run --rm -T --entrypoint tar studio cz -C / home/node projects > studio.tar.gz
docker compose start
```

This file contains your accounts: keep it somewhere safe. The connection to Tailscale is not in it: do it again on a new server. To put it back, on this server or another one, replace the second command with `docker compose run --rm -T --entrypoint tar studio xz -C / < studio.tar.gz`.

## What is still missing

- A public address, without Tailscale or a tunnel.
- The [integrated browser](navigation.md#browser-tab), which needs the Windows application.
- [Computer Use](computer-use.md), for Windows only.
- A button to clone a repository or browse the folders of the server.
