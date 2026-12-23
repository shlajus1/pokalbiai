#!/bin/bash
# Nusiskundimų programėlės testai naršyklėje (~5 s). Reikia: node + playwright, python3 + Pillow, ffmpeg.
cd "$(dirname "$0")/.."
t=$(mktemp -d)
python3 tests/barcode.py "$t" && ffmpeg -loglevel error -y -loop 1 -i "$t/bar.png" -t 1 -r 10 -pix_fmt yuvj420p "$t/bar.mjpeg" || exit 1
python3 -m http.server 8123 >/dev/null 2>&1 & server=$!
trap 'kill $server; rm -rf "$t"' EXIT
sleep 1
jobs=()
for part in valid scan send native; do timeout 50 node tests/nusiskundimai.js "$t" $part >"$t/$part.log" 2>&1 & jobs+=($!); done
wait "${jobs[@]}"
cat "$t"/{valid,scan,send,native}.log
ok=$(cat "$t"/*.log | grep -c '^ok')
echo "Praėjo $ok iš 16"
[ "$ok" = 16 ] && ! grep -qE '^(FAIL|PAGEERR|CONSOLE)' "$t"/*.log
