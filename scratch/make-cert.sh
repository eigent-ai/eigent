#!/bin/bash
# A self-signed code signing certificate in a throwaway keychain.
# usage: make-cert.sh [common name]
set -euo pipefail
CN="${1:-Eigent Scratch Signing}"
D=$(mktemp -d); KC="$HOME/Library/Keychains/scratch.keychain-db"
cat > "$D/c.cnf" <<CNF
[req]
distinguished_name=dn
x509_extensions=ext
prompt=no
[dn]
CN=$CN
[ext]
basicConstraints=critical,CA:false
keyUsage=critical,digitalSignature
extendedKeyUsage=critical,codeSigning
CNF
/usr/bin/openssl req -x509 -newkey rsa:2048 -nodes -days 5 -config "$D/c.cnf" -keyout "$D/k.pem" -out "$D/c.pem"
/usr/bin/openssl pkcs12 -export -inkey "$D/k.pem" -in "$D/c.pem" -out "$D/c.p12" -passout pass:scratch
if [ ! -f "$KC" ]; then
  security create-keychain -p scratch "$KC"
  security set-keychain-settings "$KC"
  security list-keychains -d user -s "$KC" $(security list-keychains -d user | tr -d '"')
  security default-keychain -d user -s "$KC"
fi
security unlock-keychain -p scratch "$KC"
security import "$D/c.p12" -k "$KC" -P scratch -T /usr/bin/codesign >/dev/null
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k scratch "$KC" >/dev/null
security find-identity -p codesigning "$KC"
