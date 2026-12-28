#!/bin/sh
# Installs Studio for real, then updates it, on a machine with Docker that nothing else uses: the one of
# .github/workflows/docker-image.yml, or a container of docker:dind.
#   sh scripts/test-server-install.sh <image of Studio>
set -eu
here=$(cd "$(dirname "$0")/.." && pwd)
studio=localhost:5000/studio:latest
# The same place under another name: what is built here must not take the name of what is installed.
published=127.0.0.1:5000/studio:latest

expect() {
  if [ "$2" = "$3" ]; then echo "ok      $1"; else
    echo "NOT OK  $1: '$3' expected, '$2' found"
    docker compose logs --no-color --tail 30
    exit 1
  fi
}
in_studio() { docker compose exec -T studio "$@" < /dev/null; }
revision() { in_studio printenv PRIME_STUDIO_REVISION; }
health() { docker inspect -f '{{.State.Health.Status}}' "$(docker compose ps -aq studio)"; }
# A new version: this one, with these lines more.
publish() {
  { echo "FROM $1"; cat; } | docker build -q -t $published - > /dev/null
  docker push -q $published > /dev/null
}
ask() { in_studio touch /run/updates/request/now; }
step() { in_studio jq -r .step /run/updates/status.json 2> /dev/null || true; }
reach() {
  for _ in $(seq 1 180); do
    [ "$(step)" != "$1" ] || return 0
    sleep 1
  done
  expect "the update reaches this step" "$(step)" "$1"
}

docker run -d -p 5000:5000 --name studio-registry registry:2 > /dev/null
docker tag "$1" $published && docker push -q $published > /dev/null

STUDIO_IMAGE=$studio sh -s -- tunnel < "$here/docker/install.sh"
cd /opt/prime-agent-studio
expect "the installation leaves two files" "$(ls -A | tr '\n' ' ')" ".env compose.yaml "
expect "Studio answers" "$(health)" healthy
first=$(revision)
in_studio sh -c 'echo kept > /projects/file && echo kept > ~/file'
expect "the agents cannot speak for the updater" "$(in_studio sh -c 'echo x > /run/updates/status.json' 2>&1 | grep -c denied)" 1
sh "$here/docker/install.sh" > /dev/null
expect "a second installation changes nothing" "$(revision)" "$first"

echo "An update, while an agent works"
publish "$1" << 'EOF'
USER root
RUN sed -i 's/^  updater:/  updater:\n    labels: [changed]/' /app/compose.yaml
USER node
ENV PRIME_STUDIO_REVISION=second
EOF
# Its number of agents, as this file says.
docker compose exec -T -u root studio sh -c 'mv /usr/bin/curl /usr/bin/curl.real
  echo "{\"runs\":[{}]}" > /tmp/runs; printf "#!/bin/sh\ncat /tmp/runs\n" > /usr/bin/curl; chmod +x /usr/bin/curl; chmod 666 /tmp/runs' < /dev/null
updater=$(docker compose ps -q updater)
ask
reach waiting
sleep 12
expect "it waits for the agent" "$(step) $(revision)" "waiting $first"
in_studio sh -c 'echo "{\"runs\":[]}" > /tmp/runs'
reach installed
expect "the new version runs" "$(revision) $(health)" "second healthy"
expect "with its own compose.yaml" "$(grep -c 'labels: \[changed\]' compose.yaml)" 1
expect "and its own updater" "$([ "$(docker compose ps -q updater)" != "$updater" ] && echo new)" new
expect "what was there remains" "$(in_studio sh -c 'cat /projects/file ~/file' | tr '\n' ' ')" "kept kept "

echo "A version that does not start"
publish "$1" << 'EOF'
ENV PRIME_STUDIO_REVISION=broken
ENTRYPOINT ["sh", "-c", "echo 'a \"broken\" version' >&2; exit 1"]
EOF
ask
reach failed
expect "the previous one is back" "$(revision) $(health)" "second healthy"
expect "with the reason" "$(in_studio jq -r .detail /run/updates/status.json | grep -c 'a broken version')" 1
expect "and its compose.yaml" "$(grep -c 'labels: \[changed\]' compose.yaml)" 1

echo "The choices of the user"
echo "# mine" >> compose.yaml
cat > compose.override.yaml << EOF
services:
  studio:
    image: studio-with-tools
    build:
      dockerfile_inline: |
        FROM $studio
        USER root
        RUN apt-get update && apt-get install -y --no-install-recommends tree
        USER node
EOF
publish "$1" << 'EOF'
ENV PRIME_STUDIO_REVISION=third
EOF
ask
reach installed
expect "the new version runs, with the tools of the user" "$(revision) $(in_studio sh -c 'command -v tree')" "third /usr/bin/tree"
expect "a changed compose.yaml stays" "$(tail -n 1 compose.yaml)" "# mine"
publish "$1" << 'EOF'
ENV PRIME_STUDIO_REVISION=fourth
EOF
ask
reach installing
reach installed
expect "and again" "$(revision) $(in_studio sh -c 'command -v tree')" "fourth /usr/bin/tree"
expect "nothing is left of the previous versions" "$(docker images -qf dangling=true | wc -l | tr -d ' ')" 0
docker compose down -v
docker rm -f studio-registry > /dev/null
echo "All is well"
