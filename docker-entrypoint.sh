#!/bin/sh
# Runs the server as PUID:PGID (Unraid / linuxserver.io convention, e.g. PUID=99 PGID=100
# for nobody:users). Defaults to the image's `node` user (1000:1000). /cache is chowned to
# that user; /media is never chowned — it must already be writable by PUID/PGID.
set -e

if [ "$(id -u)" = "0" ]; then
  PUID="${PUID:-1000}"
  PGID="${PGID:-1000}"
  mkdir -p "${CACHE_DIR:-/cache}"
  chown -R "$PUID:$PGID" "${CACHE_DIR:-/cache}" 2>/dev/null \
    || echo "warning: could not chown ${CACHE_DIR:-/cache} to $PUID:$PGID" >&2
  export HOME=/home/node
  exec setpriv --reuid="$PUID" --regid="$PGID" --clear-groups "$@"
fi

# started with --user: run as given
exec "$@"
