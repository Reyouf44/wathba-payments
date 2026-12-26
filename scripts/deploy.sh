#!/usr/bin/env bash
# Creates everything the service needs on Google Cloud, then deploys it. Safe to run again.
#   PROJECT_ID=my-project ./scripts/deploy.sh
set -euo pipefail
cd "$(dirname "$0")/.."

: "${PROJECT_ID:?Set PROJECT_ID to your Google Cloud project}"
REGION="${REGION:-me-central1}"
SERVICE=payment-events
INSTANCE=payment-events-db
DB=payments
RUNTIME_SA="$SERVICE@$PROJECT_ID.iam.gserviceaccount.com"
CONNECTION="$PROJECT_ID:$REGION:$INSTANCE"
export CLOUDSDK_CORE_PROJECT="$PROJECT_ID"

gcloud services enable run.googleapis.com sqladmin.googleapis.com secretmanager.googleapis.com \
  cloudbuild.googleapis.com artifactregistry.googleapis.com compute.googleapis.com

gcloud iam service-accounts describe "$RUNTIME_SA" >/dev/null 2>&1 ||
  gcloud iam service-accounts create "$SERVICE"

gcloud sql instances describe "$INSTANCE" >/dev/null 2>&1 ||
  gcloud sql instances create "$INSTANCE" --region="$REGION" --database-version=POSTGRES_17 \
    --edition=enterprise --tier=db-f1-micro --storage-size=10
gcloud sql databases describe "$DB" --instance="$INSTANCE" >/dev/null 2>&1 ||
  gcloud sql databases create "$DB" --instance="$INSTANCE"

put_secret() { # name, value
  gcloud secrets describe "$1" >/dev/null 2>&1 || gcloud secrets create "$1" --replication-policy=automatic
  printf %s "$2" | gcloud secrets versions add "$1" --data-file=-
}
if ! gcloud secrets versions access latest --secret=database-url >/dev/null 2>&1; then
  PASSWORD="$(openssl rand -hex 24)"
  gcloud sql users create app --instance="$INSTANCE" --password="$PASSWORD"
  put_secret database-url "postgres://app:$PASSWORD@/$DB?host=/cloudsql/$CONNECTION"
fi
# The task publishes this test secret, so a default here gives nothing away.
gcloud secrets versions access latest --secret=webhook-secret >/dev/null 2>&1 ||
  put_secret webhook-secret "${WEBHOOK_SECRET:-whsec_wathba_task}"

for SECRET in database-url webhook-secret; do
  gcloud secrets add-iam-policy-binding "$SECRET" --member="serviceAccount:$RUNTIME_SA" \
    --role=roles/secretmanager.secretAccessor >/dev/null
done
gcloud projects add-iam-policy-binding "$PROJECT_ID" --member="serviceAccount:$RUNTIME_SA" \
  --role=roles/cloudsql.client --condition=None >/dev/null
# Cloud Build uses the default compute account to build from source.
NUMBER="$(gcloud projects describe "$PROJECT_ID" --format='value(projectNumber)')"
gcloud projects add-iam-policy-binding "$PROJECT_ID" --role=roles/run.builder --condition=None \
  --member="serviceAccount:$NUMBER-compute@developer.gserviceaccount.com" >/dev/null

# 2 instances x 5 connections stays under the small database's limit, even mid-rollout.
gcloud run deploy "$SERVICE" --source=. --region="$REGION" --allow-unauthenticated \
  --service-account="$RUNTIME_SA" --add-cloudsql-instances="$CONNECTION" \
  --set-secrets=DATABASE_URL=database-url:latest,WEBHOOK_SECRET=webhook-secret:latest \
  --max-instances=2 --memory=512Mi --quiet

URL="$(gcloud run services describe "$SERVICE" --region="$REGION" --format='value(status.url)')"
./scripts/smoke.sh "$URL"
echo "Deployed: $URL"
