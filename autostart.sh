#!/bin/bash
# Liga o Glass Deck sozinho sempre que o Mac iniciar (e reinicia se ele cair).
#   ./autostart.sh          instala e liga
#   ./autostart.sh remover  desliga e remove
set -e
LABEL="com.glassdeck.server"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
SRC="$(cd "$(dirname "$0")" && pwd)"
# O macOS bloqueia serviços em segundo plano em Documentos/Mesa/Downloads,
# então o servidor roda de uma cópia em Application Support.
DIR="$HOME/Library/Application Support/Glass Deck"
NODE="$(command -v node || true)"
UID_NUM="$(id -u)"

launchctl bootout "gui/$UID_NUM/$LABEL" 2>/dev/null || true

if [ "$1" = "remover" ]; then
  rm -f "$PLIST"
  echo "Glass Deck não inicia mais sozinho. (Seus dados continuam em $DIR)"
  exit 0
fi

if [ -z "$NODE" ]; then echo "Node.js não encontrado. Instale em https://nodejs.org"; exit 1; fi

mkdir -p "$DIR"
cp "$SRC/server.js" "$DIR/server.js"
rm -rf "$DIR/public" && cp -R "$SRC/public" "$DIR/public"
# PIN e botões: leva os do projeto só na primeira vez (depois o editor do celular salva lá).
if [ ! -f "$DIR/data/config.json" ] && [ -d "$SRC/data" ]; then cp -R "$SRC/data" "$DIR/data"; fi
: > "$DIR/server.log"

esc() { sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g' <<<"$1"; }

mkdir -p "$HOME/Library/LaunchAgents"
cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$(esc "$NODE")</string>
    <string>$(esc "$DIR/server.js")</string>
  </array>
  <key>WorkingDirectory</key><string>$(esc "$DIR")</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>5</integer>
  <key>StandardOutPath</key><string>$(esc "$DIR/server.log")</string>
  <key>StandardErrorPath</key><string>$(esc "$DIR/server.log")</string>
</dict>
</plist>
EOF

launchctl bootstrap "gui/$UID_NUM" "$PLIST"
sleep 2
echo "Glass Deck ligado e vai iniciar sozinho com o Mac."
echo "Rodando de: $DIR  (rode ./autostart.sh de novo depois de mudar o código)"
echo
grep -E "Endereço fixo|PIN" "$DIR/server.log" | tail -2
