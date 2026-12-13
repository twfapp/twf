#!/bin/bash
# Bouwt TWF.app: echte Mac-app (Electron 38.8.6, net als ShowCue en RigView) en zet hem in /Applications.
# Bron: mac/ (main.cjs, preload.cjs, offline.html, package.json, extend-info.plist).
# De app laadt de live site https://twfapp.github.io/twf/, dus na een wijziging aan de site hoeft de app NIET opnieuw gebouwd te worden.
# Gebruikt het bouwprogramma van RigView (~/Documents/rigview/node_modules) en de Electron-download in de cache (geen internet nodig).
set -e
cd "$(dirname "$0")/.."
ROOT="$(pwd)"
PACKAGER="$HOME/Documents/rigview/node_modules/@electron/packager/bin/electron-packager.mjs"
NODE=""
for n in "$HOME/Documents/ShowCue/runtime/node" "$(command -v node || true)"; do [ -n "$n" ] && [ -x "$n" ] && { NODE="$n"; break; }; done
[ -n "$NODE" ] || { echo "Geen node gevonden (verwacht ~/Documents/ShowCue/runtime/node)"; exit 1; }
ARCH="$(uname -m)"; [ "$ARCH" = "x86_64" ] && ARCH=x64
[ -f "$PACKAGER" ] || { echo "Bouwprogramma niet gevonden: $PACKAGER"; exit 1; }
TMP="$(mktemp -d)"

# icoon (scripts/TWF.icns) maken uit icon-512.png als hij er nog niet is:
# afgeronde Mac-vorm met marge (scripts/maak-icoon.swift), daarna alle formaten
ICNS=scripts/TWF.icns
if [ ! -f "$ICNS" ]; then
  BIG="$TMP/icoon-1024.png"
  swift scripts/maak-icoon.swift icon-512.png "$BIG"
  SET="$TMP/TWF.iconset"; mkdir -p "$SET"
  for s in 16 32 128 256 512; do
    sips -z $s $s "$BIG" --out "$SET/icon_${s}x${s}.png" >/dev/null
    d=$((s*2)); sips -z $d $d "$BIG" --out "$SET/icon_${s}x${s}@2x.png" >/dev/null
  done
  iconutil -c icns "$SET" -o "$ICNS"
fi

"$NODE" "$PACKAGER" mac TWF --platform=darwin --arch="$ARCH" --electron-version=38.8.6 --out="$TMP" --overwrite \
  --app-bundle-id=nl.floris.twf --app-version="$(grep '"version"' mac/package.json | sed 's/.*: "\(.*\)".*/\1/')" \
  --icon="$ICNS" --extend-info=mac/extend-info.plist --prune=false
NEW="$TMP/TWF-darwin-$ARCH/TWF.app"
[ -d "$NEW" ] || { echo "Bouwen mislukt"; exit 1; }

# Vaste handtekening (certs/twf-sign.p12, niet in git): macOS herkent de app dan ook na opnieuw bouwen,
# dus toestemmingen (meldingen e.d.) blijven gelden. Je eigen sleutelhanger wordt niet aangeraakt. NOOIT ad-hoc (-s -).
P12=certs/twf-sign.p12
if [ ! -f "$P12" ]; then
  mkdir -p certs
  printf '[req]\ndistinguished_name=dn\nx509_extensions=ext\nprompt=no\n[dn]\nCN=TWF lokaal\n[ext]\nbasicConstraints=critical,CA:false\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=critical,codeSigning\n' > "$TMP/sign.cnf"
  openssl req -x509 -newkey rsa:2048 -nodes -days 7300 -keyout certs/sign.key -out certs/sign.crt -config "$TMP/sign.cnf" 2>/dev/null
  openssl pkcs12 -export -legacy -inkey certs/sign.key -in certs/sign.crt -out "$P12" -passout pass:twf 2>/dev/null || openssl pkcs12 -export -inkey certs/sign.key -in certs/sign.crt -out "$P12" -passout pass:twf
fi
KC="$TMP/twf-sign.keychain-db"
OLDKC=(); while IFS= read -r l; do l="${l#"${l%%[![:space:]]*}"}"; l="${l%\"}"; l="${l#\"}"; [ -n "$l" ] && OLDKC+=("$l"); done < <(security list-keychains -d user)
[ ${#OLDKC[@]} -eq 0 ] && OLDKC=("$HOME/Library/Keychains/login.keychain-db")
herstel() { security list-keychains -d user -s "${OLDKC[@]}"; security delete-keychain "$KC" 2>/dev/null || true; }
trap herstel EXIT
security create-keychain -p tmp "$KC"; security set-keychain-settings "$KC"; security unlock-keychain -p tmp "$KC"
security import "$P12" -k "$KC" -P twf -T /usr/bin/codesign >/dev/null
security set-key-partition-list -S apple-tool:,apple: -s -k tmp "$KC" >/dev/null 2>&1 || true
security list-keychains -d user -s "${OLDKC[@]}" "$KC"
HASH=$(security find-identity -p codesigning "$KC" | awk '/TWF lokaal/{print $2; exit}')
[ -n "$HASH" ] || { echo "Certificaat niet gevonden in tijdelijke sleutelhanger"; exit 1; }
codesign --force --deep --keychain "$KC" -s "$HASH" "$NEW"
herstel; trap - EXIT

# oude TWF stoppen en de oude app bewaren in backups/ (niets weggooien)
pkill -TERM -x TWF 2>/dev/null || true
for i in $(seq 1 40); do pgrep -x TWF >/dev/null || break; sleep 0.25; done
pgrep -x TWF >/dev/null && pkill -9 -x TWF && sleep 1
DEST=/Applications/TWF.app
if [ -d "$DEST" ]; then mkdir -p backups; OLD="backups/TWF-oud-$(date +%Y%m%d-%H%M%S).app"; mv "$DEST" "$OLD"; echo "Oude app bewaard in: $ROOT/$OLD"; fi
mv "$NEW" "$DEST"
rm -rf "$TMP"
# alleen de laatste 2 oude apps bewaren (elk ~250 MB)
ls -dt backups/TWF-oud-*.app 2>/dev/null | tail -n +3 | while IFS= read -r d; do rm -rf "$d"; done
touch "$DEST"
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$DEST"
echo "TWF.app gebouwd en geïnstalleerd in /Applications (Electron $ARCH)"
