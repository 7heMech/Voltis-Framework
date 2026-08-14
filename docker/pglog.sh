#!/usr/bin/env bash
#
# pglog — turn PostgreSQL query visibility on and off from inside the container.
#
# Changes go through ALTER SYSTEM plus a config reload, so they apply
# cluster-wide — including connections Voltis is already holding open — and
# never need a server restart. That works because auto_explain is preloaded via
# shared_preload_libraries by the image; that one setting is the only thing here
# that would otherwise require a restart.
#
# "off" is deliberately a RESET rather than a write of the resting values. It
# clears the override so the image's conf.d drop-in takes over again, which
# means this script can never drift out of step with the Dockerfile.

set -euo pipefail

PG_MAJOR="${PG_MAJOR:-18}"
PG_CLUSTER="main"
LOG_FILE="/var/log/postgresql/postgresql-${PG_MAJOR}-${PG_CLUSTER}.log"

AUTO_EXPLAIN_SETTINGS=(
    "auto_explain.log_min_duration"
    "auto_explain.log_analyze"
    "auto_explain.log_buffers"
    "auto_explain.log_timing"
)

usage()
{
    cat <<'USAGE'
pglog — PostgreSQL query visibility for the Voltis dev container

  pglog status          show what is being logged right now
  pglog plans on|off    auto_explain — the plan the server actually used
  pglog sql on|off      log_statement — the SQL text as the server received it
  pglog on              both on (full visibility)
  pglog off             both back to the image's resting configuration
  pglog tail            follow the log file

Typical loop while working on the query builder:

  pglog sql on          # see the SQL your builder emits — cheap, leave it on
  pglog plans on        # add real plans when investigating — expensive
  pglog tail            # watch it happen
  pglog off             # back to resting
USAGE
}

fail()
{
    printf 'pglog: %s\n' "$*" >&2
    exit 1
}

require_running()
{
    if ! pg_isready --quiet --host=127.0.0.1 --port=5432
    then
        fail "PostgreSQL is not accepting connections. Start it with: pg_ctlcluster ${PG_MAJOR} ${PG_CLUSTER} start --skip-systemctl-redirect"
    fi
}

# ALTER SYSTEM needs superuser; the postgres role owns the cluster and reaches
# it over the local socket by peer authentication, so no password is involved.
execute()
{
    runuser -u postgres -- psql -X -q -v ON_ERROR_STOP=1 -d postgres -c "$1" > /dev/null
}

read_setting()
{
    runuser -u postgres -- psql -X -qtA -d postgres \
        -c "SELECT setting FROM pg_settings WHERE name = '$1'"
}

reload()
{
    execute "SELECT pg_reload_conf();"
}

# An unloaded module has no pg_settings rows at all, so ALTER SYSTEM would fail
# with "unrecognized configuration parameter". Catch that here and say why.
require_auto_explain()
{
    if [ -z "$(read_setting auto_explain.log_min_duration)" ]
    then
        fail "auto_explain is not loaded — check shared_preload_libraries in /etc/postgresql/${PG_MAJOR}/${PG_CLUSTER}/conf.d/ and restart the cluster."
    fi
}

plans_on()
{
    require_auto_explain

    execute "ALTER SYSTEM SET auto_explain.log_min_duration = 0;"
    execute "ALTER SYSTEM SET auto_explain.log_analyze = on;"
    execute "ALTER SYSTEM SET auto_explain.log_buffers = on;"
    execute "ALTER SYSTEM SET auto_explain.log_timing = on;"
    reload

    printf 'Plans ON — every statement logged with real measurements.\n'
    printf '\n'
    printf '  log_analyze instruments EVERY query executed, not just the ones it\n'
    printf '  logs, so the whole database gets slower while this is on. Run\n'
    printf '  `pglog plans off` when you are done investigating.\n'
}

plans_off()
{
    require_auto_explain

    for setting in "${AUTO_EXPLAIN_SETTINGS[@]}"
    do
        execute "ALTER SYSTEM RESET ${setting};"
    done
    reload

    printf 'Plans OFF — restored to the resting configuration from the image.\n'
}

sql_on()
{
    execute "ALTER SYSTEM SET log_statement = 'all';"
    reload

    printf 'SQL ON — every statement logged as the server receives it.\n'
}

sql_off()
{
    execute "ALTER SYSTEM RESET log_statement;"
    reload

    printf 'SQL OFF.\n'
}

describe_plans()
{
    local minimum_duration analyze_enabled detail

    minimum_duration="$(read_setting auto_explain.log_min_duration)"

    if [ -z "${minimum_duration}" ]
    then
        printf 'UNAVAILABLE  auto_explain is not loaded\n'
        return
    fi

    analyze_enabled="$(read_setting auto_explain.log_analyze)"

    if [ "${analyze_enabled}" = "on" ]
    then
        detail="with real measurements"
    else
        detail="estimated plans only"
    fi

    case "${minimum_duration}" in
        -1) printf 'OFF          nothing logged\n' ;;
        0)  printf 'ON           every statement, %s\n' "${detail}" ;;
        *)  printf 'RESTING      over %sms only, %s\n' "${minimum_duration}" "${detail}" ;;
    esac
}

describe_sql()
{
    local statement_logging

    statement_logging="$(read_setting log_statement)"

    if [ "${statement_logging}" = "all" ]
    then
        printf 'ON           every statement logged as received\n'
    else
        printf 'OFF          log_statement = %s\n' "${statement_logging}"
    fi
}

status()
{
    printf '\nPostgreSQL query visibility  (cluster %s/%s)\n\n' "${PG_MAJOR}" "${PG_CLUSTER}"

    printf '  Plans  '
    describe_plans
    printf '  SQL    '
    describe_sql

    printf '\n  auto_explain\n'
    for setting in "${AUTO_EXPLAIN_SETTINGS[@]}"
    do
        printf '    %-34s %s\n' "${setting}" "$(read_setting "${setting}")"
    done

    printf '\n  Log file  %s\n\n' "${LOG_FILE}"
}

case "${1:-}" in
    plans)
        require_running
        case "${2:-}" in
            on)  plans_on ;;
            off) plans_off ;;
            *)   fail "expected 'pglog plans on' or 'pglog plans off'" ;;
        esac
        ;;
    sql)
        require_running
        case "${2:-}" in
            on)  sql_on ;;
            off) sql_off ;;
            *)   fail "expected 'pglog sql on' or 'pglog sql off'" ;;
        esac
        ;;
    on)
        require_running
        plans_on
        sql_on
        ;;
    off)
        require_running
        plans_off
        sql_off
        ;;
    status)
        require_running
        status
        ;;
    tail)
        [ -f "${LOG_FILE}" ] || fail "no log file at ${LOG_FILE}"
        tail -f "${LOG_FILE}"
        ;;
    ""|-h|--help|help)
        usage
        ;;
    *)
        printf 'pglog: unknown command %s\n\n' "$1" >&2
        usage
        exit 1
        ;;
esac
