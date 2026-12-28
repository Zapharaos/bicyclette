#!/bin/sh
# Usage: ./deploy.sh <backend-tag> [ui-tag]   e.g. ./deploy.sh v0.4.2  or  ./deploy.sh sha-abc1234 v0.4.1
#        ./deploy.sh rollback                  puts back the tags of the previous deployment (code only)
#        ./deploy.sh restore <dump-file>       restores a database dump (after a bad migration)
# Every deployment first dumps the database into ./backups and records the tags it replaced.
set -eu
umask 077 # the dumps hold accounts, password hashes and tokens
cd "$(dirname "$0")"

KEEP_BACKUPS=${KEEP_BACKUPS:-20}
mkdir -p backups
chmod 700 backups

get() { sed -n "s/^$1=//p" .env | tail -n1; }
# set_tag NAME VALUE: writes NAME=VALUE in .env, removes the line when VALUE is empty
set_tag() {
  sed -i "/^$1=/d" .env
  if [ -n "$2" ]; then echo "$1=$2" >> .env; fi
}

dump() {
  file="backups/bicyclette-$(date +%Y%m%d-%H%M%S)-$(get BICYCLETTE_TAG).sql.gz"
  echo "==> Dump of the database to $file"
  # pg_dump compresses by itself: behind a pipe to gzip, its failure would go unseen
  docker compose exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists -Z 6' > "$file.tmp" ||
    { rm -f "$file.tmp"; echo "The dump failed: nothing was deployed" >&2; exit 1; }
  mv "$file.tmp" "$file"
  ls -1t backups/*.sql.gz | tail -n +"$((KEEP_BACKUPS + 1))" | xargs -r rm --
}

up() {
  echo "==> Pull images"
  docker compose pull backend frontend
  echo "==> Restart, the backend migrates on start (waits for the healthchecks)"
  docker compose up -d --wait --wait-timeout 180
  docker compose ps
}

case "${1:-}" in
  rollback)
    [ -f .previous-tags ] || { echo "No previous deployment recorded"; exit 1; }
    . ./.previous-tags
    echo "==> Rollback to backend=$BICYCLETTE_TAG_PREV ui=${BICYCLETTE_UI_TAG_PREV:-$BICYCLETTE_TAG_PREV}"
    echo "    (if the bad version ran a migration, restore the dump taken before it: ./deploy.sh restore backups/<file>)"
    set_tag BICYCLETTE_TAG "$BICYCLETTE_TAG_PREV"
    set_tag BICYCLETTE_UI_TAG "$BICYCLETTE_UI_TAG_PREV"
    up
    ;;
  restore)
    file=${2:?dump file}
    gunzip -t "$file" # a cut dump must not replace the database
    echo "==> Stop the app and restore $file"
    docker compose stop frontend backend
    gunzip -c "$file" | docker compose exec -T postgres sh -c 'psql -v ON_ERROR_STOP=1 --single-transaction -U "$POSTGRES_USER" -d "$POSTGRES_DB"'
    docker compose up -d --wait --wait-timeout 180
    ;;
  ""|-h|--help)
    sed -n 2,5p "$0"; exit 1 ;;
  *)
    new_back=$1
    new_ui=${2:-}
    printf 'BICYCLETTE_TAG_PREV=%s\nBICYCLETTE_UI_TAG_PREV=%s\n' "$(get BICYCLETTE_TAG)" "$(get BICYCLETTE_UI_TAG)" > .previous-tags.new
    docker compose up -d --wait postgres
    dump
    mv .previous-tags.new .previous-tags
    set_tag BICYCLETTE_TAG "$new_back"
    set_tag BICYCLETTE_UI_TAG "$new_ui"
    echo "==> Deploy backend=$new_back ui=${new_ui:-$new_back}"
    up
    ;;
esac
