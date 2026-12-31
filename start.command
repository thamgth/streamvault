#!/usr/bin/env bash
cd "$(dirname "$0")"
export PATH="/opt/homebrew/bin:/usr/local/bin:/opt/local/bin:$PATH"

if ! command -v node >/dev/null 2>&1; then
  echo "[ERREUR] Node.js n'est pas installé."
  echo "Installez Node.js LTS depuis https://nodejs.org/ ou via : brew install node"
  read -r -p "Appuyez sur Entrée pour fermer..."
  exit 1
fi

echo "Démarrage de StreamVault..."
node server.js --open
