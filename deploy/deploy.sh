#!/usr/bin/env bash
# Deploys Bongo Bingo to Google Cloud and puts it on bingo.fordycechristmas.app. Safe to re-run.
#   ./deploy/deploy.sh                            (first time: sets everything up, then deploys)
#   ADMIN_PASSWORD='my pass' ./deploy/deploy.sh   (sets or changes the admin password)
#   DEPLOY_ONLY=1 ./deploy/deploy.sh              (just ships the code: used by GitHub Actions)
#   DOMAIN= ./deploy/deploy.sh                    (no custom domain: use the run.app address)
#
# It lives beside Race Night in the same project but shares nothing with it: its own Cloud Run
# service, service accounts, bucket and secrets, and its own Firestore collections (prefix bb_).
set -euo pipefail

PROJECT="${PROJECT:-race-night-app}"
# europe-west1 (Belgium), not london: Cloud Run can only attach a custom domain in some regions,
# and europe-west2 is not one of them.
REGION="${REGION:-europe-west1}"
SERVICE="${SERVICE:-bongo-bingo}"
DOMAIN="${DOMAIN-bingo.fordycechristmas.app}"
# The whole night's main screen and host panel: the same service under a second name.
NIGHT_DOMAIN="${NIGHT_DOMAIN-night.fordycechristmas.app}"
# The Christmas Day jukebox, the same way.
JUKEBOX_DOMAIN="${JUKEBOX_DOMAIN-jukebox.fordycechristmas.app}"
[ -z "$DOMAIN" ] && NIGHT_DOMAIN="" && JUKEBOX_DOMAIN=""
BUCKET="${BUCKET:-${PROJECT}-bongo-bingo}"
SA_NAME="${SA_NAME:-bongo-bingo-run}"
SA="${SA_NAME}@${PROJECT}.iam.gserviceaccount.com"
BUILD_SA="${SA_NAME}-build@${PROJECT}.iam.gserviceaccount.com"
cd "$(dirname "$0")/.."

g() { gcloud --project "$PROJECT" --quiet "$@"; }
# A brand-new service account takes a few seconds to be known everywhere, so the first
# attempt to give it a role can fail with "does not exist". Try again for up to a minute.
retry() {
  local n
  for n in 1 2 3 4 5 6; do
    "$@" 2>/dev/null && return 0
    sleep 10
  done
  "$@"
}

if [ -z "${DEPLOY_ONLY:-}" ]; then
echo "==> Enabling APIs"
g services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com \
  secretmanager.googleapis.com firestore.googleapis.com storage.googleapis.com iamcredentials.googleapis.com dns.googleapis.com

echo "==> Firestore (the project's existing (default) database, collections prefixed bb_)"
g firestore databases describe --database='(default)' >/dev/null 2>&1 || \
  g firestore databases create --database='(default)' --location=europe-west2 --type=firestore-native

echo "==> Runtime service account"
g iam service-accounts describe "$SA" >/dev/null 2>&1 || \
  g iam service-accounts create "$SA_NAME" --display-name="Bongo Bingo (Cloud Run)"
retry g projects add-iam-policy-binding "$PROJECT" --member="serviceAccount:$SA" --role=roles/datastore.user --condition=None >/dev/null
# Lets the service sign playback URLs for the songs and host clips.
retry g iam service-accounts add-iam-policy-binding "$SA" --member="serviceAccount:$SA" --role=roles/iam.serviceAccountTokenCreator >/dev/null

echo "==> Build service account (Cloud Build)"
g iam service-accounts describe "$BUILD_SA" >/dev/null 2>&1 || \
  g iam service-accounts create "${SA_NAME}-build" --display-name="Bongo Bingo (Cloud Build)"
for role in roles/run.builder roles/logging.logWriter; do
  retry g projects add-iam-policy-binding "$PROJECT" --member="serviceAccount:$BUILD_SA" --role="$role" --condition=None >/dev/null
done
for acct in "$BUILD_SA" "$SA"; do
  g iam service-accounts add-iam-policy-binding "$acct" --member="user:$(gcloud config get-value account 2>/dev/null)" --role=roles/iam.serviceAccountUser >/dev/null 2>&1 || true
done

echo "==> Media bucket gs://$BUCKET (songs and host clips, private)"
g storage buckets describe "gs://$BUCKET" >/dev/null 2>&1 || \
  g storage buckets create "gs://$BUCKET" --location="$REGION" --uniform-bucket-level-access --public-access-prevention
CORS=$(mktemp)
cat > "$CORS" <<'JSON'
[{"origin": ["*"], "method": ["GET", "HEAD"], "responseHeader": ["Content-Type", "Content-Range", "Range", "Accept-Ranges"], "maxAgeSeconds": 3600}]
JSON
g storage buckets update "gs://$BUCKET" --cors-file="$CORS" >/dev/null
rm -f "$CORS"
g storage buckets add-iam-policy-binding "gs://$BUCKET" --member="serviceAccount:$SA" --role=roles/storage.objectAdmin >/dev/null

echo "==> Secrets"
secret() { # name value-if-new
  if ! g secrets describe "$1" >/dev/null 2>&1; then
    g secrets create "$1" --replication-policy=automatic >/dev/null
    printf '%s' "$2" | g secrets versions add "$1" --data-file=- >/dev/null
    echo "    created $1"
  fi
  g secrets add-iam-policy-binding "$1" --member="serviceAccount:$SA" --role=roles/secretmanager.secretAccessor >/dev/null
}
secret bb-session-secret "$(openssl rand -hex 32)"
if [ -n "${ADMIN_PASSWORD:-}" ]; then
  g secrets describe bb-admin-password >/dev/null 2>&1 && printf '%s' "$ADMIN_PASSWORD" | g secrets versions add bb-admin-password --data-file=- >/dev/null
fi
secret bb-admin-password "${ADMIN_PASSWORD:-$(openssl rand -base64 18 | tr -dc 'a-zA-Z0-9' | head -c 14)}"

fi

echo "==> Building and deploying Cloud Run service (scales to zero)"
# One instance at most: the phones and the TV are kept in step from that instance's memory.
ENVS="MEDIA_BUCKET=$BUCKET,FIRESTORE_PREFIX=bb_"
[ -n "$DOMAIN" ] && ENVS="$ENVS,PUBLIC_URL=https://$DOMAIN"
g run deploy "$SERVICE" --source . --region "$REGION" \
  --service-account "$SA" \
  --build-service-account "projects/$PROJECT/serviceAccounts/$BUILD_SA" \
  --allow-unauthenticated --no-invoker-iam-check \
  --min-instances 0 --max-instances 1 \
  --concurrency 500 --cpu 1 --memory 512Mi --timeout 3600 --cpu-boost --no-cpu-throttling \
  --set-env-vars "$ENVS" \
  --set-secrets "ADMIN_PASSWORD=bb-admin-password:latest,SESSION_SECRET=bb-session-secret:latest"

URL=$(g run services describe "$SERVICE" --region "$REGION" --format='value(status.url)')

map_domain() {
  local DOMAIN="$1"
  echo "==> Custom domain $DOMAIN"
  if g beta run domain-mappings describe --domain "$DOMAIN" --region "$REGION" >/dev/null 2>&1; then
    echo "    already mapped"
  elif ! g beta run domain-mappings create --service "$SERVICE" --domain "$DOMAIN" --region "$REGION"; then
    echo "    !! Could not map $DOMAIN. If it says the domain is not verified, run:"
    echo "         gcloud domains verify ${DOMAIN#*.}"
    echo "       with the Google account that owns the domain, then run this script again."
  fi
  # The DNS record: this name -> Google's front door. Only this one name is touched.
  PARENT="${DOMAIN#*.}"
  ZONE=$(g dns managed-zones list --filter="dnsName=$PARENT." --format='value(name)' 2>/dev/null | head -n1 || true)
  if [ -n "$ZONE" ]; then
    if g dns record-sets describe "$DOMAIN." --zone "$ZONE" --type CNAME >/dev/null 2>&1; then
      echo "    DNS record already there"
    else
      g dns record-sets create "$DOMAIN." --zone "$ZONE" --type CNAME --ttl 300 --rrdatas ghs.googlehosted.com. && echo "    DNS record created in zone $ZONE"
    fi
  else
    echo "    !! No Cloud DNS zone for $PARENT in this project. Wherever its DNS is hosted, add:"
    echo "         ${DOMAIN%%.*}   CNAME   ghs.googlehosted.com."
  fi
  echo "    Google now issues the HTTPS certificate. That takes 15 minutes to an hour the first time;"
  echo "    until then https://$DOMAIN will not load. Check with:"
  echo "      gcloud beta run domain-mappings describe --domain $DOMAIN --region $REGION --project $PROJECT"
}
if [ -z "${DEPLOY_ONLY:-}" ]; then
  for d in $DOMAIN $NIGHT_DOMAIN $JUKEBOX_DOMAIN; do map_domain "$d"; done
fi

SITE="$URL"; [ -n "$DOMAIN" ] && SITE="https://$DOMAIN"
echo
if [ -n "$NIGHT_DOMAIN" ]; then
  echo
  echo "The night:"
  echo "  Main screen: https://$NIGHT_DOMAIN        (open once on the TV)"
  echo "  Host panel : https://$NIGHT_DOMAIN/admin"
fi
if [ -n "$JUKEBOX_DOMAIN" ]; then
  echo
  echo "The jukebox:"
  echo "  TV       : https://$JUKEBOX_DOMAIN        (open once on the TV)"
  echo "  Controls : https://$JUKEBOX_DOMAIN/admin"
fi
echo "Bongo Bingo is live:"
echo "  Players    : $SITE   (the ticket QR codes open $SITE/t/<code>)"
echo "  TV display : $SITE/display"
echo "  Admin      : $SITE/admin"
echo "  Direct     : $URL"
echo "Admin password: gcloud secrets versions access latest --secret=bb-admin-password --project $PROJECT"
