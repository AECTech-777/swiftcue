#!/bin/sh
# Hosts such as Fly.io mount volumes owned by root. Started as root, this takes ownership of /data,
# then runs the server as the unprivileged "node" user (uid 1000 in the official Node images).
# exec keeps the server as process 1, so it receives SIGTERM and shuts down cleanly.
set -e
if [ "$(id -u)" = "0" ]; then
  mkdir -p /data
  chown -R node:node /data
  exec setpriv --reuid=1000 --regid=1000 --clear-groups "$@"
fi
exec "$@"
