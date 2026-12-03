#!/usr/bin/env bash
set -Eeuo pipefail
TEST='xiang-beauty-wallet-test'
NUM='846049936663'
SA_NAME='xiang-wallet-preview'
SA="${SA_NAME}@${TEST}.iam.gserviceaccount.com"
POOL='xiang-wallet-preview'
PROVIDER='vercel-preview'
TEAM='monas-projects-752bd6a1'
VERCEL_PROJECT='xiang-beauty-studio'
SUB="owner:$TEAM:project:$VERCEL_PROJECT:environment:preview"
AUD="https://vercel.com/$TEAM"
ISSUER="https://oidc.vercel.com/$TEAM"
CONDITION="assertion.sub == '$SUB' && assertion.environment == 'preview'"
MEMBER="principal://iam.googleapis.com/projects/$NUM/locations/global/workloadIdentityPools/$POOL/subject/$SUB"
MODE="${1:---check}"
case "$MODE" in --check|--apply) ;; *) echo '僅接受 --check 或 --apply'; exit 2;; esac
command -v gcloud >/dev/null || { echo '請在已登入的 Google Cloud Shell 執行。'; exit 2; }
id="$(gcloud projects describe "$TEST" --format='value(projectNumber)' --quiet)"
[[ "$id" == "$NUM" ]] || { echo '專案編號不符合測試專案，已停止。'; exit 3; }
echo '已核對專案：xiang-beauty-wallet-test，僅配置 Vercel Preview，無長效金鑰。'
if [[ "$MODE" == '--check' ]]; then
  echo '唯讀檢查完成，尚未變更任何項目。確認後可執行：bash xiang-wallet-preview-google-setup.sh --apply'
  exit 0
fi
gcloud services enable iam.googleapis.com iamcredentials.googleapis.com sts.googleapis.com firestore.googleapis.com identitytoolkit.googleapis.com --project="$TEST" --quiet
if ! gcloud iam service-accounts describe "$SA" --project="$TEST" --quiet >/dev/null; then
  gcloud iam service-accounts create "$SA_NAME" --project="$TEST" --display-name='Xiang Wallet Preview' --description='Keyless wallet QA in test project; Vercel Preview only' --quiet
fi
if ! gcloud iam workload-identity-pools describe "$POOL" --project="$TEST" --location=global --quiet >/dev/null; then
  gcloud iam workload-identity-pools create "$POOL" --project="$TEST" --location=global --display-name='Xiang Wallet Preview' --quiet
fi
provider_file="$(mktemp)"
trap 'rm -f "$provider_file"' EXIT
if gcloud iam workload-identity-pools providers describe "$PROVIDER" --project="$TEST" --location=global --workload-identity-pool="$POOL" --format=json --quiet >"$provider_file"; then
  python3 - "$CONDITION" "$ISSUER" "$AUD" "$provider_file" <<'PY'
import json,sys
p=json.load(open(sys.argv[4]))
o=p.get('oidc',{})
if p.get('attributeCondition')!=sys.argv[1] or o.get('issuerUri')!=sys.argv[2] or o.get('allowedAudiences')!=[sys.argv[3]] or p.get('attributeMapping')!={'google.subject':'assertion.sub'} or p.get('state')!='ACTIVE':
  sys.exit('已有設定但範圍不同，停止，請勿覆蓋。')
PY
else
  gcloud iam workload-identity-pools providers create-oidc "$PROVIDER" --project="$TEST" --location=global --workload-identity-pool="$POOL" --display-name='Vercel Preview only' --issuer-uri="$ISSUER" --allowed-audiences="$AUD" --attribute-mapping='google.subject=assertion.sub' --attribute-condition="$CONDITION" --quiet
fi
for role in roles/datastore.user roles/firebaseauth.viewer; do
  gcloud projects add-iam-policy-binding "$TEST" --member="serviceAccount:$SA" --role="$role" --condition=None --quiet >/dev/null
done
gcloud iam service-accounts add-iam-policy-binding "$SA" --project="$TEST" --member="$MEMBER" --role=roles/iam.workloadIdentityUser --condition=None --quiet >/dev/null
echo '測試專案身分設定完成；尚未在 Vercel 啟用錢包。沒有產生管理金鑰，沒有操作正式專案。'
