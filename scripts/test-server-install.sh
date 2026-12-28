#!/bin/sh
# Installs Studio for real, then updates it, on a machine with Docker that nothing else uses: the one of
# .github/workflows/docker-image.yml, or a container of docker:dind.
#   sh scripts/test-server-install.sh <image of Studio>
set -eu
here=$(cd "$(dirname "$0")/.." && pwd)
image=$1
studio=localhost:5000/studio:latest
# The same place under another name: what is built here must not take the name of what is installed.
published=127.0.0.1:5000/studio:latest

expect() {
  if [ "$2" = "$3" ]; then echo "ok      $1"; else
    echo "NOT OK  $1: '$3' expected, '$2' found"
    docker compose ps -a
    docker compose logs --no-color --tail 30
    docker images
    exit 1
  fi
}
in_studio() { docker compose exec -T studio "$@" < /dev/null; }
build() { in_studio printenv PRIME_STUDIO_BUILD; }
health() { docker inspect -f '{{.State.Health.Status}}' "$(docker compose ps -aq studio)"; }
said() { docker run --rm -v prime-agent-studio_updates:/updates --entrypoint jq "$image" -r "$1" /updates/status.json; }
# A new version: this one, with these lines more.
publish() {
  { echo "FROM $image" && cat && echo "ENV PRIME_STUDIO_BUILD=$1"; } | docker build -q -t $published - > /dev/null
  docker push -q $published > /dev/null
}
ask() { in_studio touch /run/updates/request/now; }
reach() {
  for _ in $(seq 1 280); do
    [ "$(said .step)" != "$1" ] || return 0
    sleep 1
  done
  expect "the update reaches this step" "$(said .step)" "$1"
}
# What Studio answers when it is asked how many agents work.
agents() {
  docker compose exec -T -u root studio sh -c "[ -f /usr/bin/curl.real ] || mv /usr/bin/curl /usr/bin/curl.real
    printf '#!/bin/sh\necho \"{\\\\\"runs\\\\\":$1}\"\n' > /usr/bin/curl && chmod +x /usr/bin/curl" < /dev/null
}
from() { docker run --rm --network "$1" --entrypoint curl "$image" -s -o /dev/null -w '%{http_code}' -H 'Host: localhost' "$2"; }

docker run -d -p 5000:5000 --name studio-registry registry:2 > /dev/null
echo | publish first

STUDIO_IMAGE=$studio sh -s -- tunnel < "$here/docker/install.sh"
cd /opt/prime-agent-studio
expect "the installation leaves two files and a folder" "$(ls -A | tr '\n' ' ')" ".env .studio compose.yaml "
expect "Studio answers" "$(build) $(health)" "first healthy"
expect "to the machine" "$(from host http://127.0.0.1:3088/api/health)" 200
expect "and not to its neighbors" "$(from prime-agent-studio_default http://studio:3088/api/health)" 403
# What an agent has running, that the user opens in the browser of Studio.
in_studio mkdir /tmp/site
docker compose cp "$here/scripts/fixtures/server-page.html" studio:/tmp/site/index.html 2> /dev/null
docker compose exec -d studio python3 -m http.server -d /tmp/site 8000 < /dev/null
browse() {
  docker run --rm --network host -v "$here/scripts:/scripts:ro" --entrypoint node "$image" \
    /scripts/test-server-browser.mjs http://127.0.0.1:3088 http://localhost:8000 "$1"
}
expect "a page of the server shows on a device" "$(browse new)" "shown, new"
expect "whose site remembers it, once the browser was stopped" \
  "$(docker compose restart browser 2> /dev/null && browse back)" "shown, back"
docker compose cp "$here/scripts/fixtures/server-model.mjs" studio:/tmp/model.mjs 2> /dev/null
docker compose exec -d studio node /tmp/model.mjs < /dev/null
in_studio sh -c 'sleep 1; curl -q -s http://127.0.0.1:3088/api/runs -H "Content-Type: application/json" \
  -d "{\"cwd\":\"/projects\",\"message\":\"Sign in\",\"model\":\"test/one\"}" > /dev/null
  for _ in $(seq 1 120); do [ ! -s /tmp/said ] || break; sleep 1; done'
expect "a command of an agent opens a page for the user" "$(in_studio grep -c 'Opened in the browser' /tmp/said)" 1
expect "the browser has no network" "$(docker compose exec -T browser curl -q -m 3 -s http://studio:3088 < /dev/null || echo $?)" 6
in_studio sh -c 'echo kept > /projects/file && echo kept > ~/file'
expect "the agents cannot speak for the updater" "$(in_studio sh -c 'echo x > /run/updates/status.json' 2>&1 | grep -c denied)" 1

echo "An update, while an agent works"
publish second << 'EOF'
USER root
RUN sed -i 's/^  updater:/  updater:\n    labels: [changed]/' /app/compose.yaml
USER node
EOF
updater=$(docker compose ps -q updater)
agents '[{}]'
ask
reach waiting
sleep 12
expect "it waits for the agent" "$(said .step) $(build)" "waiting first"
sh "$here/docker/install.sh" > /dev/null
expect "the installation, run again, does not cut it" "$(said .step) $(build)" "waiting first"
agents '[]'
reach installed
expect "the new version runs" "$(build) $(health)" "second healthy"
expect "with its own compose.yaml" "$(grep -c 'labels: \[changed\]' compose.yaml)" 1
expect "and its own updater" "$([ "$(docker compose ps -q updater)" != "$updater" ] && echo new)" new
expect "what was there remains" "$(in_studio sh -c 'cat /projects/file ~/file' | tr '\n' ' ')" "kept kept "

echo "A version that does not start"
publish broken << 'EOF'
ENTRYPOINT ["sh", "-c", "echo 'a \"broken\" version' >&2; exit 1"]
EOF
in_studio mkdir /run/updates/request/now
reach failed
expect "the previous one is back" "$(build) $(health)" "second healthy"
expect "with the reason" "$(said .detail | grep -c 'a broken version')" 1
expect "and its compose.yaml" "$(grep -c 'labels: \[changed\]' compose.yaml)" 1

echo "An update that the user stops"
echo | publish third
agents '[{}]'
ask
reach waiting
docker compose stop 2> /dev/null
reach failed
sleep 8
expect "Studio stays stopped" "$(said .detail) $(docker compose ps -q --status running)" "stopped "
docker compose up -d 2> /dev/null
sleep 8
expect "then comes back as it was" "$(build) $(health)" "second healthy"
agents '[]'

echo "The tools of the user, and a changed compose.yaml"
echo "# mine" >> compose.yaml
cat > compose.override.yaml << 'EOF'
services:
  studio:
    image: studio-with-tools
    build:
      dockerfile_inline: |
        FROM ${STUDIO_IMAGE:-ghcr.io/zerr0o/prime-agent-studio:latest}
        USER root
        RUN apt-get update && apt-get install -y --no-install-recommends tree
        USER node
EOF
ask
reach installed
expect "the new version runs, with the tools" "$(build) $(in_studio sh -c 'command -v tree')" "third /usr/bin/tree"
expect "the changed file stays" "$(tail -n 1 compose.yaml)" "# mine"
expect "nothing is left of the previous versions" "$(docker images -qf dangling=true | wc -l | tr -d ' ')" 0

echo "A version that never answers, and a restart of the server in the middle"
publish silent << 'EOF'
ENTRYPOINT ["sleep", "3600"]
EOF
ask
reach installing
sleep 4
docker kill prime-agent-studio-update > /dev/null
docker compose restart updater 2> /dev/null
reach failed
expect "the previous one is back, with the tools" "$(build) $(health) $(in_studio sh -c 'command -v tree')" "third healthy /usr/bin/tree"
docker compose down -v 2> /dev/null
docker rm -f studio-registry > /dev/null
echo "All is well"
