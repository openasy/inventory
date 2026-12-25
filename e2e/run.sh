#!/bin/bash
# End-to-end: the image runs with inventory.yaml linking a stub Invoices and Purchasing, which answer as their
# openapi.json say. A product comes from Invoices' catalog and its sale leaves the stock, a delivery Purchasing received
# comes in once its product is added, a member receives another by hand and counts the warehouse, the owner approves the
# difference, and the reorder list follows. Needs Docker and Node, and
# the image to test (default inventory:dev). Exits non-zero on failure.
set -eu
IMAGE=${1:-inventory:dev}
PORT=${E2E_PORT:-47625}
STUBS=${E2E_STUBS_PORT:-47626}
HERE=$(cd "$(dirname "$0")/.." && pwd)
D=$(mktemp -d)
cleanup() {
  docker stop -t 2 e2e-inventory e2e-inventory-stubs >/dev/null 2>&1 || true
  docker network rm e2e-inventory >/dev/null 2>&1 || true
}
cleanup
trap cleanup EXIT
docker network create e2e-inventory >/dev/null
openssl rand -hex 32 > "$D/kek"
chmod 644 "$D/kek"
mkdir -p "$D/config"
cat > "$D/config/inventory.yaml" <<YAML
time_zone: Europe/Istanbul
warehouses: { ist: { name: Istanbul, locations: [A-01, A-02] }, ank: Ankara }
approvals: { adjustments_over: 1000 }
invoices: { url: http://e2e-inventory-stubs:4100/invoices, token: INVENTORY_INVOICES_TOKEN, every: 1m, warehouse: ist }
purchasing: { url: http://e2e-inventory-stubs:4100/purchasing, token: INVENTORY_PURCHASING_TOKEN, every: 1m, warehouse: ist, location: A-01 }
YAML
chmod -R a+rX "$D/config"
docker run --rm -d --name e2e-inventory-stubs --network e2e-inventory -p "127.0.0.1:$STUBS:4100" -v "$HERE:/src:ro" -w /src node:26.15-trixie-slim node e2e/stubs.ts >/dev/null
for _ in $(seq 1 30); do docker logs e2e-inventory-stubs 2>&1 | grep -q 'stub products' && break; sleep 1; done
docker run --rm -d --name e2e-inventory --network e2e-inventory -p "127.0.0.1:$PORT:8080" -e INVENTORY_PUBLIC_URL="http://localhost:$PORT" \
  -e INVENTORY_INVOICES_TOKEN=invoices-token-for-inventory -e INVENTORY_PURCHASING_TOKEN=purchasing-token-for-inventory \
  --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges:true \
  -v "$D/kek:/run/secrets/openasy-kek:ro" -v "$D/config:/config:ro" "$IMAGE" >/dev/null
for _ in $(seq 1 30); do curl -sf "localhost:$PORT/readyz" >/dev/null && break; sleep 1; done
curl -sf "localhost:$PORT/healthz" | grep -q '"ok"' && echo "ok   /healthz"
curl -sf "localhost:$PORT/metrics" | grep -q 'openasy_build_info{product="inventory"' && echo "ok   /metrics"
SETUP=$(docker logs e2e-inventory 2>&1 | grep -o "http://localhost:$PORT/?setup=[A-Za-z0-9_-]*" | tail -1)
node "$HERE/e2e/flow.ts" "$SETUP" "http://127.0.0.1:$STUBS" || { docker logs e2e-inventory | tail -30; exit 1; }
