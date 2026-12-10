#!/usr/bin/env bash
set -euo pipefail

project=$(cd "$(dirname "$0")" && pwd)
cd "$project"

: "${ANDROID_SDK_ROOT:?Укажите путь к Android SDK}"
: "${KSG_KEYSTORE:?Укажите путь к существующему хранилищу подписи}"
: "${KSG_KEYSTORE_PASSWORD:?Укажите пароль хранилища через окружение}"
gradle=${KSG_GRADLE:-gradle}
build_tools=${ANDROID_BUILD_TOOLS:-"$ANDROID_SDK_ROOT/build-tools/35.0.0"}
output=${KSG_APK_OUTPUT:-"$project/build/KSG-CRM-1.0.6.apk"}
alias_name=${KSG_KEY_ALIAS:-ksg-workspace}

"$gradle" --no-daemon assembleRelease
"$build_tools/apksigner" sign --ks "$KSG_KEYSTORE" --ks-key-alias "$alias_name" \
    --ks-pass env:KSG_KEYSTORE_PASSWORD --out "$output" build/outputs/apk/release/*-unsigned.apk
"$build_tools/apksigner" verify --verbose "$output"
