#!/bin/sh
# Writes config.json from the environment, then serves the static app. No secret is involved: the
# Signature client is public (PKCE) and every call carries the signed-in person's own token.
set -eu
: "${PROTO_URL:?set PROTO_URL}" "${SIGNIN_ISSUER:?set SIGNIN_ISSUER}" "${SIGNIN_CLIENT_ID:?set SIGNIN_CLIENT_ID}"
export PORT="${PORT:-8080}"
export SIGNIN_ORIGIN="$(printf '%s' "$SIGNIN_ISSUER" | sed -E 's#^(https://[^/]+).*#\1#')"
cat > /usr/share/nginx/html/config.json <<JSON
{"protoUrl": "${PROTO_URL}", "issuer": "${SIGNIN_ISSUER}", "clientId": "${SIGNIN_CLIENT_ID}",
 "scope": "${SIGNIN_SCOPE:-openid email profile}", "project": "${DEFAULT_PROJECT:-}", "defaultRoot": "${DEFAULT_ROOT_HASH:-}"}
JSON
envsubst '${PORT} ${PROTO_URL} ${SIGNIN_ORIGIN}' < /etc/nginx/viewer.conf.template > /etc/nginx/conf.d/default.conf
exec nginx -g 'daemon off;'
