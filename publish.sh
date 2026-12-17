# Sourced by operations.sh publish on the M6
mainhost
host=live.getcdn.link
healthy || fail 'Local API unavailable'
curl -fsS "$base/v1/catalog" | grep -F '"setupRequired":false' >/dev/null || fail 'Create the Super Admin locally before publication.'
command -v cloudflared >/dev/null || brew install cloudflared
if [ ! -s "$HOME/.cloudflared/cert.pem" ]; then
 echo 'Authorize getcdn.link in the Cloudflare login page. Keep the generated certificate private.'
 cloudflared tunnel login
fi
name=getlive-m6
if [ ! -s "$state/tunnel-id" ]; then
 if [ ! -e "$state/tunnel-created" ]; then
  cloudflared tunnel create "$name"
  touch "$state/tunnel-created"
 fi
 cloudflared tunnel list --output json > "$state/list.json"
 id=$(docker compose exec -T live node -e 'const rows=JSON.parse(require("fs").readFileSync(0,"utf8")).filter(t=>t.name==="getlive-m6");if(rows.length!==1)process.exit(1);console.log(rows[0].id)' < "$state/list.json")
 rm "$state/list.json"
 echo "$id" > "$state/tunnel-id"
fi
id=$(cat "$state/tunnel-id")
[[ "$id" =~ ^[a-f0-9-]{36}$ ]] || fail 'Invalid tunnel ID'
creds="$HOME/.cloudflared/$id.json"
[ -s "$creds" ] || fail "Missing tunnel credentials for $id"
cat > "$state/tunnel.yml" <<YAML
tunnel: $id
credentials-file: "$creds"
ingress:
  - hostname: $host
    service: $base
  - service: http_status:404
YAML
cloudflared tunnel --config "$state/tunnel.yml" ingress validate
if [ ! -e "$state/dns-$id" ]; then
 cloudflared tunnel route dns "$id" "$host"
 touch "$state/dns-$id"
fi
if ! grep -Fxq "ORIGIN=https://$host" .env; then
 cp .env "$state/before-tunnel.env"
 chmod 600 "$state/before-tunnel.env"
 sed -i '' '/^ORIGIN=/d' .env
 printf '\nORIGIN=https://%s\n' "$host" >> .env
 docker compose up -d --no-build live
 waitready || fail "Local API failed after changing origin"
fi
agent tunnel
for i in {1..30}; do
 if curl -fsS --max-time 6 "https://$host/v1/catalog" 2>/dev/null | grep -F '"setupRequired":false' >/dev/null; then
  echo "PASS: https://$host/v1/catalog is reachable. Use https://$host/admin"
  exit 0
 fi
 sleep 4
done
fail "Public check pending. Check DNS and $state/tunnel.log. Rerun publish after DNS resolves."
