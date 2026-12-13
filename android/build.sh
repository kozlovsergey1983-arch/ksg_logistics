#!/usr/bin/env bash
set -euo pipefail

project=$(cd "$(dirname "$0")" && pwd)
cd "$project"

: "${ANDROID_SDK_ROOT:?Укажите путь к Android SDK}"
: "${KSG_KEYSTORE:?Укажите путь к существующему хранилищу подписи}"
gradle=${KSG_GRADLE:-gradle}
build_tools=${ANDROID_BUILD_TOOLS:-"$ANDROID_SDK_ROOT/build-tools/35.0.0"}
output=${KSG_APK_OUTPUT:-"$project/build/KSG-CRM-1.0.11.apk"}
alias_name=${KSG_KEY_ALIAS:-ksg-workspace}
expected_signer=9dd3cc2d4dbd114b80f702a0845217cb6778f75d24cb1cbfc1f47617bf83392d

if [[ -n ${KSG_KEYSTORE_PASSWORD_FILE:-} ]]; then
    password_source="file:$KSG_KEYSTORE_PASSWORD_FILE"
else
    : "${KSG_KEYSTORE_PASSWORD:?Укажите пароль хранилища через окружение или файл}"
    password_source=env:KSG_KEYSTORE_PASSWORD
fi

"$gradle" --no-daemon assembleRelease
mkdir -p "$(dirname "$output")"
candidate=$(mktemp "$(dirname "$output")/.ksg-release.XXXXXX")
trap 'rm -f -- "$candidate"' EXIT
"$build_tools/apksigner" sign --ks "$KSG_KEYSTORE" --ks-key-alias "$alias_name" \
    --ks-pass "$password_source" --v1-signing-enabled false --v2-signing-enabled true \
    --v3-signing-enabled true --v4-signing-enabled false \
    --out "$candidate" build/outputs/apk/release/*-unsigned.apk
verification=$("$build_tools/apksigner" verify --verbose --print-certs "$candidate")
printf '%s\n' "$verification"
for check in 'Verified using v2 scheme.*: true$' 'Verified using v3 scheme.*: true$' \
        '^Number of signers: 1$' "^Signer #1 certificate SHA-256 digest: $expected_signer$"; do
    if ! grep -Eq "$check" <<<"$verification"; then
        printf '%s\n' 'Проверка схем подписи или сертификата Release не прошла.' >&2
        exit 1
    fi
done
badging=$("$build_tools/aapt" dump badging "$candidate")
if ! grep -q "^package: name='ru.ksglogistics.crm.workspace' " <<<"$badging" ||
        grep -q '^application-debuggable' <<<"$badging"; then
    printf '%s\n' 'Неверный пакет или включена отладка.' >&2
    exit 1
fi
mv -- "$candidate" "$output"
