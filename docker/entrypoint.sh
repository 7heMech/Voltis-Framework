#!/usr/bin/env bash
#
# Voltis development container entrypoint.
#
# Starts PostgreSQL, then holds the container open so it can be treated like a
# long-running server you shell into. This is PID 1's child: the SIGTERM that
# `docker stop` sends arrives here, and the trap below turns it into a clean
# database shutdown rather than a kill.
#
# Anything passed as arguments is run instead of the idle hold, so
# `docker compose run --rm voltis-dev bun test` still works.

set -euo pipefail

PG_MAJOR="${PG_MAJOR:-18}"
PG_CLUSTER="main"

log()
{
    printf '[voltis-dev] %s\n' "$*"
}

# fsync is off in this cluster, so an unclean stop can leave it unrecoverable.
# A fast-mode shutdown here is what keeps `docker stop` from costing you the
# database. stop_grace_period in docker-compose.yml must stay long enough for
# this to finish.
stop_postgres()
{
    log "Signal received — shutting PostgreSQL down cleanly..."

    if ! pg_ctlcluster "${PG_MAJOR}" "${PG_CLUSTER}" stop --mode=fast --skip-systemctl-redirect
    then
        log "WARNING: PostgreSQL did not stop cleanly; the cluster may need recovery on next start."
    fi

    log "Stopped."
    exit 0
}

trap stop_postgres SIGTERM SIGINT

start_postgres()
{
    if pg_isready --quiet --host=127.0.0.1 --port=5432
    then
        log "PostgreSQL is already running."
        return
    fi

    log "Starting PostgreSQL ${PG_MAJOR}/${PG_CLUSTER}..."

    # --skip-systemctl-redirect is required because systemd is installed as a
    # package dependency but is not running as PID 1 here; without it
    # pg_ctlcluster tries to hand off to systemctl and fails.
    if ! pg_ctlcluster "${PG_MAJOR}" "${PG_CLUSTER}" start --skip-systemctl-redirect
    then
        log "ERROR: PostgreSQL failed to start. Recent log output:"
        tail -n 30 "/var/log/postgresql/postgresql-${PG_MAJOR}-${PG_CLUSTER}.log" || true
        exit 1
    fi

    log "PostgreSQL is accepting connections on port 5432."
}

start_postgres

log "Ready. Shell in with:  docker exec -it Voltis-Dev bash"

# Run in the background and wait, rather than exec — exec would replace this
# shell and discard the trap above, so `docker stop` would kill the database
# instead of shutting it down.
if [ "$#" -gt 0 ]
then
    "$@" &
else
    sleep infinity &
fi

wait $!
