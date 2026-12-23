#!/bin/bash
# Sukompiliuoja APK be Gradle. Reikia: JDK 17+, Android SDK (platforms;android-34, build-tools;36.0.0).
# ANDROID_HOME=... KEYSTORE=raktas.jks KEYSTORE_PASS=... android/build.sh rezultatas.apk
# DEBUG=1 leidžia prisijungti per chrome://inspect (tik bandymams).
# Naujinimui padidinkite VERSION ir pasirašykite TUO PAČIU raktu, kitaip Android neleis atnaujinti.
set -euo pipefail
VERSION=1
out=$(realpath -m "$1"); cd "$(dirname "$0")"
bt=$ANDROID_HOME/build-tools/36.0.0; jar=$ANDROID_HOME/platforms/android-34/android.jar
t=$(mktemp -d); trap 'rm -rf "$t"' EXIT
mkdir "$t"/{assets,classes,dex}
cp ../nusiskundimai/{index.html,app.js,style.css,zxing.min.js,manifest.webmanifest,icon-180.png,icon-192.png} "$t/assets"
"$bt/aapt2" compile --dir res -o "$t/res.zip"
"$bt/aapt2" link -o "$t/a.apk" -I "$jar" --manifest AndroidManifest.xml -A "$t/assets" \
  --min-sdk-version 26 --target-sdk-version 34 --version-code $VERSION --version-name 1.$VERSION ${DEBUG:+--debug-mode} "$t/res.zip"
javac -nowarn --release 11 -encoding UTF-8 -cp "$jar" -d "$t/classes" $(find src -name '*.java')
"$bt/d8" --release --min-api 26 --lib "$jar" --output "$t/dex" $(find "$t/classes" -name '*.class')
(cd "$t/dex" && zip -q "$t/a.apk" classes.dex)
"$bt/zipalign" -f 4 "$t/a.apk" "$t/b.apk"
"$bt/apksigner" sign --ks "$KEYSTORE" --ks-pass env:KEYSTORE_PASS --out "$out" "$t/b.apk"
rm -f "$out.idsig"
