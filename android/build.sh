#!/usr/bin/env bash
set -euo pipefail

project=$(cd "$(dirname "$0")" && pwd)
cd "$project"

sdk=${ANDROID_SDK_ROOT:-"$project/sdk"}
build_tools=${ANDROID_BUILD_TOOLS:-"$sdk/build-tools/35.0.0"}
if [[ ! -x "$build_tools/aapt2" && -x "$sdk/build-tools/android-15/aapt2" ]]; then
    build_tools="$sdk/build-tools/android-15"
fi
android="$sdk/platforms/android-35/android.jar"
: "${KSG_KEYSTORE:?Укажите путь к существующему хранилищу подписи}"
: "${KSG_KEYSTORE_PASSWORD:?Укажите пароль хранилища через окружение}"
alias_name=${KSG_KEY_ALIAS:-ksg-workspace}
output=${KSG_APK_OUTPUT:-"$project/build/KSG-CRM-1.0.1.apk"}

mkdir -p build/classes build/dex
"$build_tools/aapt2" compile --dir res -o build/resources.zip
"$build_tools/aapt2" link -I "$android" --manifest AndroidManifest.xml \
    -A assets -o build/resources.apk build/resources.zip

mapfile -t sources < <(find src -name '*.java' -print)
if command -v javac >/dev/null; then
    javac -encoding UTF-8 -source 8 -target 8 -bootclasspath "$android:$build_tools/core-lambda-stubs.jar" -d build/classes "${sources[@]}"
else
    java -jar "${KSG_ECJ_JAR:-$project/tools/ecj.jar}" -encoding UTF-8 -source 8 -target 8 \
        -bootclasspath "$android:$build_tools/core-lambda-stubs.jar" -d build/classes "${sources[@]}"
fi
mapfile -t classes < <(find build/classes -name '*.class' -print)
"$build_tools/d8" --min-api 26 --lib "$android" --output build/dex "${classes[@]}"
cp build/resources.apk build/unaligned.apk
(cd build/dex && zip -q ../unaligned.apk classes.dex)
"$build_tools/zipalign" -f -p 4 build/unaligned.apk build/aligned.apk
"$build_tools/apksigner" sign --ks "$KSG_KEYSTORE" --ks-key-alias "$alias_name" \
    --ks-pass env:KSG_KEYSTORE_PASSWORD --out "$output" build/aligned.apk
"$build_tools/apksigner" verify --verbose "$output"
