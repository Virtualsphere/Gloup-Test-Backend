#!/usr/bin/env bash
set -euo pipefail

# App setup owns migration execution. Wait for it to finish before checking status.
for attempt in {1..100}; do
  if docker compose exec -T app node -e "fetch('http://127.0.0.1:5678/status',{signal:AbortSignal.timeout(3000)}).then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"; then
    docker compose exec -T app node scripts/migrate.mjs status --check
    docker compose ps --status running --services | grep -Fx worker
    docker compose exec -T app node -e "fetch('http://127.0.0.1:5678/user/app/v2/banner/offers',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}',signal:AbortSignal.timeout(15000)}).then(async r=>{if(!r.ok || !(await r.json()).success) process.exit(1)}).catch(()=>process.exit(1))"
    echo "API, migrations, worker and banner offers verified"
    exit 0
  fi
  sleep 3
done
docker compose ps
echo "API failed to become healthy after startup migrations" >&2
exit 1
