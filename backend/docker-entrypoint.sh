#!/bin/sh
set -eu

UPLOAD_DIR="${UPLOAD_DIR:-/app/backend/uploads}"

# Railway volume mounts can come up root-owned; make only the upload mount
# writable by the app user, then run the app as the non-root "node" user.
if [ "$(id -u)" = "0" ]; then
  mkdir -p "$UPLOAD_DIR"
  chown node:node "$UPLOAD_DIR"
  if command -v runuser >/dev/null 2>&1; then
    exec runuser -u node -- "$@"
  elif command -v setpriv >/dev/null 2>&1; then
    exec setpriv --reuid=node --regid=node --init-groups -- "$@"
  else
    exec su -s /bin/sh node -c 'exec "$@"' -- "$@"
  fi
fi

mkdir -p "$UPLOAD_DIR"
exec "$@"