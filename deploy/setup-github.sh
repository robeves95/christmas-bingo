#!/usr/bin/env bash
# One-time setup so the GitHub Actions "Deploy" workflow can ship merges to main.
# Run ./deploy/deploy.sh first. Safe to re-run. Needs gcloud (project owner). With the GitHub CLI (gh) it also sets the two repo variables;
# without it, it prints them for you to add on the website.
# No keys are created or stored: GitHub proves who it is to Google with Workload Identity.
set -euo pipefail
PROJECT="${PROJECT:-race-night-app}"
REPO="${REPO:-robeves95/christmas-bingo}"
g() { gcloud --project "$PROJECT" --quiet "$@"; }
N=$(g projects describe "$PROJECT" --format='value(projectNumber)')
DEPLOY_SA="bongo-bingo-deploy@$PROJECT.iam.gserviceaccount.com"
POOL="projects/$N/locations/global/workloadIdentityPools/github"
PROVIDER="github-bingo" # its own provider: Race Night's only trusts the Race Night repo

echo "==> Workload Identity provider ($REPO main only)"
g iam workload-identity-pools describe github --location=global >/dev/null 2>&1 || \
  g iam workload-identity-pools create github --location=global --display-name="GitHub Actions"
g iam workload-identity-pools providers describe "$PROVIDER" --location=global --workload-identity-pool=github >/dev/null 2>&1 || \
  g iam workload-identity-pools providers create-oidc "$PROVIDER" --location=global --workload-identity-pool=github \
    --display-name="GitHub (Bongo Bingo)" --issuer-uri="https://token.actions.githubusercontent.com" \
    --attribute-mapping="google.subject=assertion.sub,attribute.repository=assertion.repository,attribute.ref=assertion.ref" \
    --attribute-condition="assertion.repository=='$REPO' && assertion.ref=='refs/heads/main'"

echo "==> Deploy service account"
g iam service-accounts describe "$DEPLOY_SA" >/dev/null 2>&1 || \
  g iam service-accounts create bongo-bingo-deploy --display-name="Bongo Bingo (GitHub deploy)"
for role in roles/run.admin roles/cloudbuild.builds.editor roles/storage.admin roles/artifactregistry.repoAdmin \
            roles/serviceusage.serviceUsageConsumer roles/logging.viewer; do
  g projects add-iam-policy-binding "$PROJECT" --member="serviceAccount:$DEPLOY_SA" --role="$role" --condition=None >/dev/null
done
for acct in bongo-bingo-run bongo-bingo-run-build; do
  g iam service-accounts add-iam-policy-binding "$acct@$PROJECT.iam.gserviceaccount.com" \
    --member="serviceAccount:$DEPLOY_SA" --role=roles/iam.serviceAccountUser >/dev/null
done
g iam service-accounts add-iam-policy-binding "$DEPLOY_SA" --role=roles/iam.workloadIdentityUser \
  --member="principalSet://iam.googleapis.com/$POOL/attribute.repository/$REPO" >/dev/null

echo "==> GitHub repo variables"
if command -v gh >/dev/null 2>&1 && gh variable set GCP_WIF_PROVIDER --repo "$REPO" --body "$POOL/providers/$PROVIDER" \
   && gh variable set GCP_DEPLOY_SA --repo "$REPO" --body "$DEPLOY_SA"; then
  echo "Done. Merges to main are now tested and deployed."
else
  # No GitHub CLI (or not logged in): the same two values can be typed in on the website.
  echo "The Google side is ready. Now add two variables on GitHub:"
  echo "  https://github.com/$REPO/settings/variables/actions  ->  New repository variable"
  echo
  echo "  Name : GCP_WIF_PROVIDER"
  echo "  Value: $POOL/providers/$PROVIDER"
  echo
  echo "  Name : GCP_DEPLOY_SA"
  echo "  Value: $DEPLOY_SA"
  echo
  echo "After that, merges to main are tested and deployed."
fi
