#!/bin/sh
# Installs the new versions of Studio, when Studio asks for one: lib/server-updates.mjs.
# This commands Docker, so the whole server. It stays apart from Studio, whose agents can only leave an empty request
# here, and it installs nothing but the image of compose.yaml.
#
#   watch     in the container "updater" of compose.yaml
#   install   in a container of its own, with the script of the new version: "updater" can be replaced too.
#             Followed by the image to come back to
set -u
box=/run/updates

# What Studio shows, in a file that it can only read.
say() {
  detail=$(printf %s "${2-}" | tr '\n\t' '  ' | tr -d '\000-\037"\\' | tail -c 300)
  printf '{"step":"%s","detail":"%s"}\n' "$1" "$detail" > $box/status.new
  mv $box/status.new $box/status.json
}
# A file of an image, without starting it.
file() { docker run --rm --network none --entrypoint cat "$1" "/app/$2"; }
me() { docker inspect -f "$1" "$(hostname)"; }

watch() {
  mkdir -p $box/request && chown 1000:1000 $box/request
  folder=$(me '{{index .Config.Labels "com.docker.compose.project.working_dir"}}')
  project=$(me '{{index .Config.Labels "com.docker.compose.project"}}')
  job=$project-update
  while touch $box/alive; do sleep 5; done &
  # A restart of the server has cut an update: it goes on.
  grep -qE '"step":"(downloading|waiting|installing)"' $box/status.json 2> /dev/null && download
  while sleep 2; do
    rm $box/request/now 2> /dev/null && download
  done
}

download() {
  docker inspect "$job" > /dev/null 2>&1 && return
  say downloading
  while touch $box/status.json; do sleep 5; done &
  beat=$!
  # Docker can forget the version that runs as soon as another one takes its name.
  studio=$(docker ps -aq -f "label=com.docker.compose.project=$project" -f label=com.docker.compose.service=studio)
  docker tag "$(docker inspect -f '{{.Image}}' "$studio")" "$job:previous"
  said=$(docker pull -q "$STUDIO_IMAGE" 2>&1) &&
    said=$(file "$STUDIO_IMAGE" docker/update.sh 2>&1 > $box/update.sh) &&
    said=$(docker run -d --rm --init --name "$job" --network none --volumes-from "$(hostname)" -v "$folder:$folder" \
      -w "$folder" -e STUDIO_IMAGE "$(me '{{.Config.Image}}')" sh $box/update.sh install "$job:previous" 2>&1) || {
    say failed "$said"
    docker image rm "$job:previous"
  }
  kill $beat
}

install() {
  previous=$1
  while touch $box/status.json; do sleep 5; done &
  name=$(docker inspect -f '{{.Config.Image}}' "$(docker compose ps -aq studio)")
  images=$(docker compose config --images)

  say waiting
  quiet=0
  while [ $quiet -lt 2 ]; do
    # Studio may not answer, and this update may be what repairs it.
    agents=$(docker compose exec -T studio sh -c 'curl -fsS http://127.0.0.1:3088/api/runs | jq ".runs | length"' 2> /dev/null)
    if [ "${agents:-0}" = 0 ]; then quiet=$((quiet + 1)); else quiet=0; fi
    sleep 3
  done

  say installing
  cp compose.yaml $box/compose.yaml
  # Unless the user has changed it, this file follows the version.
  if file "$previous" compose.yaml | cmp -s - compose.yaml; then
    file "$STUDIO_IMAGE" compose.yaml > $box/compose.new && cat $box/compose.new > compose.yaml
  fi
  if said=$(start 2>&1); then
    say installed
    now=$(docker compose config --images)
    for image in $images; do
      case $now in *"$image"*) ;; *) docker image rm "$image" ;; esac
    done
    docker image prune -f --filter label=org.opencontainers.image.source=https://github.com/zerr0o/prime-agent-studio
  else
    said="$said $(docker compose logs --no-color --no-log-prefix --tail 5 studio 2>&1)"
    docker tag "$previous" "$name"
    cat $box/compose.yaml > compose.yaml
    start
    say failed "$said"
  fi
  docker image rm "$previous"
}
start() {
  docker compose --progress quiet up -d --build --remove-orphans || return
  studio=$(docker compose ps -aq studio)
  for _ in $(seq 1 90); do
    case $(docker inspect -f '{{.State.Health.Status}} {{.RestartCount}}' "$studio") in
      healthy*) return 0 ;;
      # It stops as soon as it starts: no need to wait for the end.
      *' '[3-9] | *' '[1-9][0-9]*) return 1 ;;
    esac
    sleep 2
  done
  return 1
}

"$@"
