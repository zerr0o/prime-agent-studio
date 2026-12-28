#!/bin/sh
# Installs the new versions of Studio, when Studio asks for one: lib/server-updates.mjs.
# This commands Docker, so the whole server. It stays apart from Studio, whose agents can only leave an empty request
# here, and it installs nothing but the image of compose.yaml.
#
#   watch     in the container "updater" of compose.yaml
#   install   in a container of its own, with the script of the new version: "updater" can be replaced too
#
# What was there before is noted once, and forgotten at the end. An update that a restart of the server has cut goes on,
# and can still come back to it: the images $job:studio and $job:base, and .studio/before.yaml in the folder of Studio.
set -u
box=/run/updates

# What Studio shows, in a file that it can only read.
say() {
  detail=$(printf %s "${2-}" | tr '\n\t' '  ' | tr -d '\000-\037"\\' | tail -c 300)
  printf '{"step":"%s","detail":"%s"}\n' "$1" "$detail" > $box/status.new
  mv $box/status.new $box/status.json
}
# As long as this file moves, Studio knows that the work goes on.
beat() { while touch "$1"; do sleep 5; done; }
# A file of an image, without starting it.
file() { docker run --rm --network none --entrypoint cat "$1" "/app/$2"; }
busy() { [ "$(docker inspect -f '{{.State.Running}}' "$job" 2> /dev/null)" = true ]; }
studio() {
  docker ps -aq -f "label=com.docker.compose.project=$project" -f label=com.docker.compose.service=studio \
    -f label=com.docker.compose.oneoff=False
}

watch() {
  mkdir -p $box/request && chown 1000:1000 $box/request
  me=$(hostname)
  project=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' "$me")
  folder=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' "$me")
  job=$project-update
  export project job
  beat $box/alive &
  case $(cat $box/status.json 2> /dev/null) in
    *'"step":"downloading"'*) download ;;
    *'"step":"waiting"'* | *'"step":"installing"'*) launch ;;
  esac
  while sleep 2; do
    mv $box/request/now $box/taken 2> /dev/null && rm -rf $box/taken && download
  done
}

download() {
  busy && return
  say downloading
  beat $box/status.json &
  beating=$!
  if [ "$(df -Pk / | awk 'END { print $4 }')" -lt 2000000 ]; then
    say failed disk
  else
    # Docker can forget an image as soon as another one takes its name.
    if ! docker image inspect "$job:base" > /dev/null 2>&1; then
      docker tag "$(docker inspect -f '{{.Image}}' "$(studio)")" "$job:studio"
      docker tag "$STUDIO_IMAGE" "$job:base"
    fi
    if said=$(docker pull -q "$STUDIO_IMAGE" 2>&1) &&
      said=$(file "$STUDIO_IMAGE" docker/update.sh 2>&1 > $box/update.sh); then
      launch
    else
      docker tag "$job:base" "$STUDIO_IMAGE"
      docker image rm "$job:studio" "$job:base"
      say failed "$said"
    fi
  fi
  kill $beating
}

launch() {
  busy && return
  docker rm -f "$job" > /dev/null 2>&1
  said=$(docker run -d --rm --init --name "$job" --network none --volumes-from "$me" -v "$folder:$folder" -w "$folder" \
    -e STUDIO_IMAGE -e project -e job "$(docker inspect -f '{{.Config.Image}}' "$me")" sh $box/update.sh install 2>&1) ||
    say failed "$said"
}

install() {
  beat $box/status.json &
  mkdir -p -m 700 .studio
  name=$(docker compose config --images studio)
  images=$(docker compose config --images)
  if [ ! -s .studio/before.yaml ]; then
    if ! cp compose.yaml .studio/before.new || ! mv .studio/before.new .studio/before.yaml; then
      come_back disk
      return
    fi
    # Unless the user has changed it, compose.yaml follows the version.
    if cmp -s compose.yaml .studio/compose.yaml && file "$STUDIO_IMAGE" compose.yaml > .studio/new.yaml; then
      put .studio/new.yaml
    fi
  fi
  # Everything that takes time, before Studio stops.
  if ! said=$(docker compose --progress quiet pull --policy missing --ignore-buildable 2>&1 &&
    docker compose --progress quiet build 2>&1); then
    come_back "$said"
    return
  fi

  say waiting
  quiet=0
  while [ $quiet -lt 20 ]; do
    sleep 3
    # Stopped by hand, for a backup for example: it stays so.
    if [ -z "$(docker compose ps -q --status running updater)" ]; then
      come_back stopped
      return
    fi
    agents=$(docker compose exec -T studio \
      sh -c 'curl -q -m 10 -fsS http://127.0.0.1:3088/api/runs | jq ".runs | length"' 2> /dev/null)
    case $agents in
      0) quiet=$((quiet + 10)) ;;
      # No answer: Studio is busy, or this version is what will repair it.
      '') quiet=$((quiet + 1)) ;;
      *) quiet=0 ;;
    esac
  done

  say installing
  if said=$(start 2>&1); then
    forget
    now=$(docker compose config --images)
    for image in $images; do
      case $now in *"$image"*) ;; *) docker image rm "$image" ;; esac
    done
    docker image prune -f --filter label=org.opencontainers.image.source=https://github.com/zerr0o/prime-agent-studio
    say installed
  else
    said="$said $(docker compose logs --no-color --no-log-prefix --tail 5 studio 2>&1)"
    come_back "$said" start
  fi
}
# In one move: a full disk or a cut never leaves half a file.
put() {
  [ -s "$1" ] && cp "$1" compose.new && mv compose.new compose.yaml && cp "$1" .studio/compose.new &&
    mv .studio/compose.new .studio/compose.yaml
}
forget() {
  rm -f .studio/before.yaml .studio/new.yaml
  docker image rm "$job:studio" "$job:base"
}
come_back() {
  docker tag "$job:studio" "$name"
  docker tag "$job:base" "$STUDIO_IMAGE"
  [ ! -s .studio/before.yaml ] || cmp -s .studio/before.yaml compose.yaml || put .studio/before.yaml
  [ -z "${2-}" ] || start
  forget
  say failed "$1"
}
start() {
  docker compose --progress quiet up -d --no-build --remove-orphans || return
  for _ in $(seq 1 90); do
    case $(docker inspect -f '{{.State.Health.Status}} {{.RestartCount}}' "$(studio)") in
      healthy*) return 0 ;;
      # It stops as soon as it starts: no need to wait for the end.
      unhealthy* | *' '[3-9] | *' '[1-9][0-9]*) return 1 ;;
    esac
    sleep 2
  done
  return 1
}

"$1"
