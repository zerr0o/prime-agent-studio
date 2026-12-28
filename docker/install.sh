#!/bin/sh
# Installs Prime Agent Studio on a Linux server: docs/en/docker.md
#   curl -fsSL https://raw.githubusercontent.com/zerr0o/prime-agent-studio/main/docker/install.sh | sudo sh
# After "sh -s --": "fr" for messages in French, "tunnel" to do without Tailscale.
# Run it again to repair Studio, or to see its address. It never erases anything.
set -eu
folder=/opt/prime-agent-studio
french=
profiles=tailscale,updates

say() { if [ "$french" ]; then echo "$1"; else echo "$2"; fi; }
stop() {
  say "$@" >&2
  exit 1
}

# In a function, that the shell reads to its end before it starts: this script is its input.
main() {
  for word in "$@"; do
    case $word in
      fr) french=fr ;;
      tunnel) profiles=updates ;;
      *) stop "Option inconnue : $word" "Unknown option: $word" ;;
    esac
  done
  case "$(uname -s) $(uname -m)" in
    'Linux x86_64' | 'Linux aarch64') ;;
    *) stop "Il faut un serveur Linux x86-64 ou Arm64." "This needs an x86-64 or Arm64 Linux server." ;;
  esac
  [ "$(id -u)" = 0 ] || stop "Relancez la commande avec sudo." "Run the command again with sudo."
  [ "$(df -Pk /var/lib | awk 'NR == 2 { print $4 }')" -gt 5000000 ] ||
    stop "Il faut au moins 5 Go libres sur le disque." "This needs at least 5 GB of free disk space."

  if ! docker compose version > /dev/null 2>&1; then
    say "Installation de Docker (une à deux minutes)…" "Installing Docker (a minute or two)…"
    log=$(mktemp)
    curl -fsSL https://get.docker.com | sh > "$log" 2>&1 || {
      tail -n 20 "$log" >&2
      stop "Docker n’a pas pu être installé." "Docker could not be installed."
    }
  fi

  mkdir -p $folder
  cd $folder
  if [ ! -f .env ]; then
    echo "COMPOSE_PROFILES=$profiles" > .env
    [ -z "${STUDIO_IMAGE-}" ] || echo "STUDIO_IMAGE=$STUDIO_IMAGE" >> .env
  fi
  image=$(sed -n 's/^STUDIO_IMAGE=//p' .env)
  image=${image:-ghcr.io/zerr0o/prime-agent-studio:latest}
  if [ ! -f compose.yaml ]; then
    say "Téléchargement de Studio (environ 400 Mo)…" "Downloading Studio (about 400 MB)…"
    docker pull -q "$image" > /dev/null
    docker run --rm --network none --entrypoint cat "$image" /app/compose.yaml > compose.new
    mv compose.new compose.yaml
  fi
  docker compose --progress quiet up -d
  docker compose --progress quiet up -d --wait --wait-timeout 180 studio ||
    stop "Studio n’a pas démarré. Pour savoir pourquoi : cd $folder && docker compose logs studio" \
      "Studio did not start. To know why: cd $folder && docker compose logs studio"

  if grep -q '^COMPOSE_PROFILES=.*tailscale' .env; then
    # Not the rest of this script as its input.
    docker compose exec -T studio node /app/docker/setup.mjs $french < /dev/null
  else
    say "
Studio est prêt. Sur votre PC, ouvrez ce tunnel et laissez-le ouvert :
  ssh -N -L 4088:127.0.0.1:3088 utilisateur@adresse-du-serveur
Puis ouvrez http://127.0.0.1:4088" "
Studio is ready. On your PC, open this tunnel and leave it open:
  ssh -N -L 4088:127.0.0.1:3088 user@server-address
Then open http://127.0.0.1:4088"
  fi
}
main "$@"
