#!/usr/bin/env bash
# Copies recordings and photos from the app's R2 bucket into the backup bucket.
# Run by .github/workflows/backup.yml after the database dump.
#
# Layout in the backup bucket:
#   files/<key>          a copy of every file that exists in the app bucket today (no expiry)
#   files-deleted/<key>  files since deleted from the app (expire after 30 days via a lifecycle
#                        rule), so an accidental deletion can be undone, but a person's deleted
#                        recordings don't stay in backups for ever
#
# Only new files are copied, so a daily run stays quick as the bucket grows.
#
# Environment:
#   ENDPOINT, BUCKET, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY            the backup bucket
#   FILES_ENDPOINT (defaults to ENDPOINT), FILES_BUCKET,
#   FILES_ACCESS_KEY_ID, FILES_SECRET_ACCESS_KEY                          the app bucket (read-only)
set -euo pipefail

: "${ENDPOINT:?}" "${BUCKET:?}" "${AWS_ACCESS_KEY_ID:?}" "${AWS_SECRET_ACCESS_KEY:?}"
: "${FILES_BUCKET:?}" "${FILES_ACCESS_KEY_ID:?}" "${FILES_SECRET_ACCESS_KEY:?}"
FILES_ENDPOINT="${FILES_ENDPOINT:-$ENDPOINT}"

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

app() {
  AWS_ACCESS_KEY_ID="$FILES_ACCESS_KEY_ID" AWS_SECRET_ACCESS_KEY="$FILES_SECRET_ACCESS_KEY" \
    aws "$@" --endpoint-url "$FILES_ENDPOINT"
}
backup() { aws "$@" --endpoint-url "$ENDPOINT"; }

keys() { jq -r '.Contents[]?.Key' | LC_ALL=C sort; }

app s3api list-objects-v2 --bucket "$FILES_BUCKET" --output json | keys > "$work/app.txt"
backup s3api list-objects-v2 --bucket "$BUCKET" --prefix files/ --output json |
  keys | sed 's#^files/##' > "$work/backup.txt"

LC_ALL=C comm -23 "$work/app.txt" "$work/backup.txt" > "$work/new.txt"
LC_ALL=C comm -13 "$work/app.txt" "$work/backup.txt" > "$work/gone.txt"

mkdir -p "$work/new"
while IFS= read -r key; do
  [ -n "$key" ] || continue
  app s3 cp "s3://$FILES_BUCKET/$key" "$work/new/$key" --only-show-errors
done < "$work/new.txt"
if [ -s "$work/new.txt" ]; then
  backup s3 cp "$work/new" "s3://$BUCKET/files/" --recursive --only-show-errors
fi

while IFS= read -r key; do
  [ -n "$key" ] || continue
  backup s3 mv "s3://$BUCKET/files/$key" "s3://$BUCKET/files-deleted/$key" --only-show-errors
done < "$work/gone.txt"

echo "Files: $(wc -l < "$work/app.txt") in the app, $(wc -l < "$work/new.txt") copied, $(wc -l < "$work/gone.txt") moved to files-deleted/"
