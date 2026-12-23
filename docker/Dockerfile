# syntax=docker/dockerfile:1
# check=skip=SecretsUsedInArgOrEnv

# =============================================================================
# Voltis development environment
# =============================================================================
#
# The SecretsUsedInArgOrEnv check is skipped deliberately. POSTGRES_PASSWORD is
# a local development credential for a database that holds no real data,
# reached through the ports your machine publishes (on every network interface
# unless PUBLISH_ADDRESS in .env.docker limits them) — it is not a secret, and
# treating it as one (build secrets, or a runtime bootstrap) would buy nothing
# but complexity. If this image ever grows a credential that genuinely matters,
# remove the skip above rather than adding to the exception.
#
# A single, VPS-style container: shell in with `docker exec` and treat it like
# an ordinary server. PostgreSQL runs inside this same container rather than
# alongside it — a deliberate simplification for local development.
#
# Deliberate choices worth knowing before you edit:
#
#   * LANG/LC_ALL are pinned to C.UTF-8 BEFORE PostgreSQL is installed. An
#     unset locale makes initdb produce a SQL_ASCII cluster, which silently
#     breaks the UTF-8-end-to-end invariant the framework holds everywhere
#     else. The cluster is then dropped and recreated explicitly anyway, so
#     the encoding is asserted rather than inherited.
#
#   * PostgreSQL comes from the PGDG apt repository, not Ubuntu's archive, so
#     the major version is ours to choose and does not move under us when the
#     base image changes.
#
#   * The database is baked into the image at build time. There is no volume,
#     so a rebuild or a `compose down` starts from a clean, fully-provisioned
#     database. See the note in docker-compose.yml on what preserves data.
#
# Build arguments are supplied by docker-compose.yml from .env — change them
# there, not here.
# =============================================================================

FROM ubuntu:26.04

# --- Versions ----------------------------------------------------------------
ARG NODE_MAJOR=24
ARG BUN_VERSION=1.5.0
ARG PG_MAJOR=18

# --- Database bootstrap ------------------------------------------------------
# Baked in at build time. Changing any of these requires a rebuild, not a restart.
ARG POSTGRES_USER=voltis
ARG POSTGRES_PASSWORD=voltis
ARG POSTGRES_DB=voltis_dev
ARG POSTGRES_TEST_DB=voltis_test

# --- Host environment --------------------------------------------------------
ARG TZ=Europe/London

# ARG rather than ENV: apt should be non-interactive during the build without
# that leaking into interactive shells later.
ARG DEBIAN_FRONTEND=noninteractive

# C.UTF-8 is built into glibc, so it needs no locale generation, and its
# collation is bytewise and therefore stable across glibc upgrades — unlike
# locale-based collations, which can silently invalidate text indexes when the
# base image's glibc moves.
ENV LANG=C.UTF-8 \
    LC_ALL=C.UTF-8 \
    LANGUAGE=C.UTF-8

# System-wide rather than ~/.bun, so bun resolves in non-interactive
# `docker exec` shells and scripts, not only in interactive ones.
ENV BUN_INSTALL=/usr/local/bun
ENV PATH=$BUN_INSTALL/bin:$PATH

# -----------------------------------------------------------------------------
# Base system
# -----------------------------------------------------------------------------
RUN <<'EOF'
set -eux

apt-get update
apt-get install -y --no-install-recommends \
    ca-certificates curl wget gnupg apt-transport-https \
    build-essential pkg-config git git-lfs \
    nano less tree jq \
    unzip zip tar xz-utils brotli gzip zstd \
    openssl rsync tzdata \
    procps iproute2 iputils-ping netcat-openbsd lsof dnsutils htop

git lfs install --system

ln -snf "/usr/share/zoneinfo/${TZ}" /etc/localtime
echo "${TZ}" > /etc/timezone

rm -rf /var/lib/apt/lists/*
EOF

# -----------------------------------------------------------------------------
# Node.js (NodeSource)
# -----------------------------------------------------------------------------
# NodeSource publishes a single distro-agnostic suite ("nodistro"), so this is
# not tied to the Ubuntu release and survives a base-image bump.
RUN <<'EOF'
set -eux

curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key \
    | gpg --dearmor -o /usr/share/keyrings/nodesource.gpg

echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/nodesource.gpg] https://deb.nodesource.com/node_${NODE_MAJOR}.x nodistro main" \
    > /etc/apt/sources.list.d/nodesource.list

apt-get update
apt-get install -y --no-install-recommends nodejs
rm -rf /var/lib/apt/lists/*

node --version
npm --version
EOF

# -----------------------------------------------------------------------------
# Bun
# -----------------------------------------------------------------------------
# Pinned to match the repo's .bun-version, which CI also reads via
# oven-sh/setup-bun — keep the two in step.
RUN <<'EOF'
set -eux

curl -fsSL https://bun.com/install | bash -s "bun-v${BUN_VERSION}"

installed="$(bun --version)"
if [ "${installed}" != "${BUN_VERSION}" ]; then
    echo "Bun version mismatch: wanted ${BUN_VERSION}, got ${installed}" >&2
    exit 1
fi
EOF

# -----------------------------------------------------------------------------
# PostgreSQL (PGDG)
# -----------------------------------------------------------------------------
RUN <<'EOF'
set -eux

# Stop the postgresql postinst trying to start a service via invoke-rc.d;
# there is no init system here. Removed again immediately afterwards so
# `service ... start` still behaves normally for you at runtime.
printf '#!/bin/sh\nexit 101\n' > /usr/sbin/policy-rc.d
chmod +x /usr/sbin/policy-rc.d

install -d /usr/share/postgresql-common/pgdg
curl -fsSL -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc \
    https://www.postgresql.org/media/keys/ACCC4CF8.asc

. /etc/os-release
cat > /etc/apt/sources.list.d/pgdg.sources <<SOURCES
Types: deb
URIs: https://apt.postgresql.org/pub/repos/apt
Suites: ${VERSION_CODENAME}-pgdg
Components: main
Signed-By: /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc
SOURCES

apt-get update
# Contrib extensions (pgcrypto, citext, pg_trgm, hstore, …) ship inside the
# postgresql-N package itself; only pgvector needs its own.
apt-get install -y --no-install-recommends \
    "postgresql-${PG_MAJOR}" \
    "postgresql-client-${PG_MAJOR}" \
    "postgresql-${PG_MAJOR}-pgvector"

rm -rf /var/lib/apt/lists/*
rm -f /usr/sbin/policy-rc.d
EOF

# -----------------------------------------------------------------------------
# PostgreSQL cluster: recreate with a known encoding, then configure it
# -----------------------------------------------------------------------------
# Replaces the cluster the package auto-created, writes the server tuning
# drop-in, and opens TCP password authentication. No data is created here —
# that is the next block's job.
# -----------------------------------------------------------------------------
RUN <<'EOF'
set -eux

CONF_DIR="/etc/postgresql/${PG_MAJOR}/main"

# The package auto-creates a cluster during install. Drop it and build our own
# so the encoding and locale are asserted explicitly rather than inherited from
# whatever the build environment happened to have set.
pg_dropcluster --stop "${PG_MAJOR}" main || true
pg_createcluster --locale=C.UTF-8 --encoding=UTF8 --port=5432 "${PG_MAJOR}" main

mkdir -p "${CONF_DIR}/conf.d"
cat > "${CONF_DIR}/conf.d/10-voltis-dev.conf" <<CONF
# ---------------------------------------------------------------------------
# Voltis development overrides. Edit freely; reload with:
#   pg_ctlcluster ${PG_MAJOR} main reload      (most settings)
#   pg_ctlcluster ${PG_MAJOR} main restart     (shared_preload_libraries, max_connections)
# ---------------------------------------------------------------------------

# Accept connections through the published container port, not just the socket.
listen_addresses = '*'

# UTC in the database; presentation timezone is the application's concern.
timezone = 'UTC'
log_timezone = 'UTC'

# Headroom for exercising connection pooling from the Database module.
max_connections = 200

# Query introspection: SELECT * FROM pg_stat_statements ORDER BY total_exec_time DESC;
shared_preload_libraries = 'pg_stat_statements,auto_explain'
pg_stat_statements.track = all

# auto_explain logs the *plan* of a statement, not just its text — the
# difference between seeing the SQL you emitted and seeing what the planner did
# with it. Plans go to /var/log/postgresql/postgresql-${PG_MAJOR}-main.log.
#
# It is deliberately preloaded above but left resting here: a slow-query canary
# at near-zero cost. Only statements over the threshold are logged, and their
# plans are estimates rather than measurements.
#
# Preloading is what makes that cheap escalation possible — shared_preload_
# libraries is the one setting that needs a full server restart, so having the
# module already loaded means every adjustment below is a reload or a session
# SET instead.
#
# WHY log_analyze IS OFF: it is not filtered by the threshold. With it on,
# per-plan-node timing runs on EVERY statement executed, logged or not, which
# the PostgreSQL manual describes as potentially having "an extremely negative
# impact on performance". A threshold does not buy back that cost.
auto_explain.log_min_duration = 100
auto_explain.log_analyze = off
auto_explain.log_nested_statements = on
auto_explain.log_format = 'text'

# Escalating to real measurements, when you are actually investigating:
#
#   Just your psql session — costs nothing elsewhere, needs no reload:
#       SET auto_explain.log_min_duration = 0;
#       SET auto_explain.log_analyze = on;
#
#   Cluster-wide, so Voltis's own connections are captured too:
#       ALTER SYSTEM SET auto_explain.log_min_duration = 0;
#       ALTER SYSTEM SET auto_explain.log_analyze = on;
#       ALTER SYSTEM SET auto_explain.log_buffers = on;
#       SELECT pg_reload_conf();
#
#   ...and back to resting afterwards:
#       ALTER SYSTEM RESET auto_explain.log_min_duration;
#       ALTER SYSTEM RESET auto_explain.log_analyze;
#       ALTER SYSTEM RESET auto_explain.log_buffers;
#       SELECT pg_reload_conf();
#
# log_timing = off is the middle setting: keeps real row counts while dropping
# the per-node clock reads that are most of log_analyze's cost.

# --- DEVELOPMENT ONLY ------------------------------------------------------
# Trades crash-safety for speed. A hard kill of this container can leave the
# cluster unrecoverable — which is acceptable precisely because this database
# is disposable. Delete these three lines if you ever point real data here.
fsync = off
synchronous_commit = off
full_page_writes = off

# Uncomment to echo every statement the server receives to
# /var/log/postgresql/postgresql-${PG_MAJOR}-main.log — invaluable when
# verifying the SQL a query builder actually emits, noisy the rest of the time.
#log_statement = 'all'
#log_min_duration_statement = 0
CONF

# Guarantee the drop-in directory is read regardless of packaging defaults.
echo "include_dir = 'conf.d'" >> "${CONF_DIR}/postgresql.conf"

# Password auth over TCP from anywhere. Safe only because this cluster is
# reachable solely through a container port you publish on your own machine.
cat >> "${CONF_DIR}/pg_hba.conf" <<HBA

# --- Voltis development ----------------------------------------------------
host    all             all             0.0.0.0/0               scram-sha-256
host    all             all             ::/0                    scram-sha-256
HBA
EOF

# -----------------------------------------------------------------------------
# PostgreSQL provisioning: role, databases and extensions
# -----------------------------------------------------------------------------
# Starts the cluster just long enough to create the voltis role, the dev and
# test databases and their extensions, verifies the encoding came out as UTF8,
# then shuts it back down. Everything created here is baked into the image, so
# a fresh container always starts fully provisioned with no first-run setup.
# -----------------------------------------------------------------------------
RUN <<'EOF'
set -eux

pg_ctlcluster "${PG_MAJOR}" main start --skip-systemctl-redirect

# SUPERUSER is a dev-environment convenience: it lets the test suite create
# extensions and drop/recreate databases without permission friction. Narrow
# it if you ever want to rehearse least-privilege behaviour.
cat > /tmp/bootstrap.sql <<SQL
CREATE ROLE ${POSTGRES_USER} WITH LOGIN SUPERUSER CREATEDB CREATEROLE PASSWORD '${POSTGRES_PASSWORD}';

CREATE DATABASE ${POSTGRES_DB}      OWNER ${POSTGRES_USER} ENCODING 'UTF8' TEMPLATE template0;
CREATE DATABASE ${POSTGRES_TEST_DB} OWNER ${POSTGRES_USER} ENCODING 'UTF8' TEMPLATE template0;

ALTER DATABASE ${POSTGRES_DB}      SET timezone TO 'UTC';
ALTER DATABASE ${POSTGRES_TEST_DB} SET timezone TO 'UTC';
SQL

# No uuid-ossp: PostgreSQL ${PG_MAJOR} has gen_random_uuid() and uuidv7()
# built in, so the extension is redundant.
# Extensions are per-database, not cluster-wide, which is why this file is
# applied to each database in turn rather than run once.
#
# Every one of these is a PostgreSQL contrib module bundled inside the
# postgresql-${PG_MAJOR} package, except `vector`, which comes from
# postgresql-${PG_MAJOR}-pgvector. Nothing here needs a further install.
cat > /tmp/extensions.sql <<SQL
-- Types and indexing --------------------------------------------------------
CREATE EXTENSION IF NOT EXISTS pgcrypto;            -- digests, random bytes
CREATE EXTENSION IF NOT EXISTS citext;              -- case-insensitive text
CREATE EXTENSION IF NOT EXISTS hstore;              -- key/value type
CREATE EXTENSION IF NOT EXISTS intarray;            -- fast integer-array operators
CREATE EXTENSION IF NOT EXISTS ltree;               -- hierarchical label paths
CREATE EXTENSION IF NOT EXISTS vector;              -- pgvector embeddings
CREATE EXTENSION IF NOT EXISTS pg_trgm;             -- trigram / fuzzy matching
CREATE EXTENSION IF NOT EXISTS unaccent;            -- accent-insensitive search
CREATE EXTENSION IF NOT EXISTS btree_gin;           -- scalar columns in GIN indexes
CREATE EXTENSION IF NOT EXISTS btree_gist;          -- scalar columns in GiST indexes
CREATE EXTENSION IF NOT EXISTS bloom;               -- bloom-filter index access method
CREATE EXTENSION IF NOT EXISTS tablefunc;           -- crosstab() and friends

-- Cross-database querying ---------------------------------------------------
-- PostgreSQL cannot join across databases natively; these are the two ways
-- round it. postgres_fdw presents a remote table as a local one, dblink issues
-- ad-hoc remote queries. Both still need a SERVER and USER MAPPING defined
-- before they do anything.
CREATE EXTENSION IF NOT EXISTS postgres_fdw;
CREATE EXTENSION IF NOT EXISTS dblink;

-- Introspection and diagnostics ---------------------------------------------
-- These expose superuser-only functions, which the voltis role has.
CREATE EXTENSION IF NOT EXISTS pg_stat_statements;  -- query statistics
CREATE EXTENSION IF NOT EXISTS amcheck;             -- index integrity verification
CREATE EXTENSION IF NOT EXISTS pgstattuple;         -- table / index bloat measurement
CREATE EXTENSION IF NOT EXISTS pageinspect;         -- raw page internals
SQL

chmod 0644 /tmp/bootstrap.sql /tmp/extensions.sql

su postgres -c "psql -v ON_ERROR_STOP=1 --quiet -f /tmp/bootstrap.sql"

for database in "${POSTGRES_DB}" "${POSTGRES_TEST_DB}"; do
    su postgres -c "psql -v ON_ERROR_STOP=1 --quiet -d ${database} -f /tmp/extensions.sql"
done

# Fail the build rather than ship a mis-encoded cluster.
encoding="$(su postgres -c "psql -tAc \"SELECT pg_encoding_to_char(encoding) FROM pg_database WHERE datname = '${POSTGRES_DB}'\"")"
if [ "${encoding}" != "UTF8" ]; then
    echo "Expected UTF8 database encoding, got '${encoding}'" >&2
    exit 1
fi

rm -f /tmp/bootstrap.sql /tmp/extensions.sql
pg_ctlcluster "${PG_MAJOR}" main stop --skip-systemctl-redirect
EOF

# -----------------------------------------------------------------------------
# Shell
# -----------------------------------------------------------------------------
# Ubuntu's root .bashrc is minimal; the skel copy brings the ll/la/l aliases
# and coloured prompt you are used to. Bun is already on PATH via ENV, so it
# needs no export here and resolves in non-interactive shells too.
RUN <<'EOF'
set -eux

cp /etc/skel/.bashrc /root/.bashrc

cat >> /root/.bashrc <<'BASHRC'

# --- Voltis dev container --------------------------------------------------
# Land docker-exec shells in the framework repo, but only when starting from
# the default directory, so `docker exec -w <dir>` is still respected.
if [ "$PWD" = "/" ] && [ -d /projects/Voltis-Framework ]; then
    cd /projects/Voltis-Framework
fi
BASHRC
EOF

COPY --chmod=0755 entrypoint.sh /usr/local/bin/entrypoint.sh

# Installed without its extension because it is a command you type, not a
# script you run: `pglog status`, `pglog plans on`, `pglog off`.
COPY --chmod=0755 pglog.sh /usr/local/bin/pglog

# Container-side ports. Host mappings live in docker-compose.yml.
EXPOSE 80 443 5173 5174 5432

WORKDIR /projects

# PG_MAJOR is a build arg and would not survive into the running container,
# so the entrypoint and healthcheck get it as a real environment variable.
ENV PG_MAJOR=${PG_MAJOR}

HEALTHCHECK --interval=10s --timeout=5s --start-period=30s --retries=5 \
    CMD pg_isready --quiet --host=127.0.0.1 --port=5432 || exit 1

ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
