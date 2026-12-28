#!/bin/sh
# Installs Prime Agent Studio on a Linux server: docs/en/docker.md
#   curl -fsSL https://raw.githubusercontent.com/zerr0o/prime-agent-studio/main/docker/install.sh | sh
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
  [ "$(id -u)" = 0 ] ||
    stop "Il faut les droits d’administrateur. Dans la ligne que vous avez collée, remplacez « sh » par « sudo sh »." \
      "This needs administrator rights. In the line you pasted, replace \"sh\" with \"sudo sh\"."

  if ! command -v docker > /dev/null; then
    say "Installation de Docker (une à deux minutes)…" "Installing Docker (a minute or two)…"
    log=$(mktemp)
    { curl -fsSL https://get.docker.com -o "$log.sh" && sh "$log.sh"; } > "$log" 2>&1 || {
      tail -n 20 "$log" >&2
      stop "Docker n’a pas pu être installé." "Docker could not be installed."
    }
    rm -f "$log" "$log.sh"
  fi
  case $(readlink -f "$(command -v docker)") in
    */snap/* | */snap)
      stop "Ce Docker vient de snap et ne peut pas lire $folder. Retirez-le avec « snap remove docker », puis relancez." \
        "This Docker comes from snap and cannot read $folder. Remove it with \"snap remove docker\", then run this again."
      ;;
  esac
  docker compose version > /dev/null 2>&1 ||
    stop "Docker est là, mais sans Docker Compose. Installez docker-compose-v2 (Ubuntu) ou docker-compose-plugin, puis relancez." \
      "Docker is here, but without Docker Compose. Install docker-compose-v2 (Ubuntu) or docker-compose-plugin, then run this again."
  # Studio comes back with the server.
  ! command -v systemctl > /dev/null || systemctl enable --now docker > /dev/null 2>&1 || true

  mkdir -p $folder
  cd $folder
  mkdir -p -m 700 .studio
  if [ ! -f .env ]; then
    echo "COMPOSE_PROFILES=$profiles" > .env
    [ -z "${STUDIO_IMAGE-}" ] || echo "STUDIO_IMAGE=$STUDIO_IMAGE" >> .env
  fi
  if [ ! -s compose.yaml ]; then
    [ "$(df -Pk /var/lib | awk 'END { print $4 }')" -gt 5000000 ] ||
      stop "Il faut au moins 5 Go libres sur le disque." "This needs at least 5 GB of free disk space."
    image=$(sed -n 's/^STUDIO_IMAGE=//p' .env)
    image=${image:-ghcr.io/zerr0o/prime-agent-studio:latest}
    say "Téléchargement de Studio (environ 600 Mo)…" "Downloading Studio (about 600 MB)…"
    docker pull -q "$image" > /dev/null
    # The copy tells later whether the user has changed the other one: docker/update.sh.
    docker run --rm --network none --entrypoint cat "$image" /app/compose.yaml > .studio/compose.yaml
    cp .studio/compose.yaml compose.new
    mv compose.new compose.yaml
  fi
  # What runs goes on: an agent may be working.
  docker compose --progress quiet up -d --no-recreate
  docker compose --progress quiet up -d --no-recreate --wait --wait-timeout 180 studio ||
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
