#!/usr/bin/env bash
export PATH="/opt/homebrew/bin:/usr/local/bin:/opt/local/bin:$PATH"

echo "================================================================"
echo "  Installation optionnelle de yt-dlp & ffmpeg (macOS / Homebrew)"
echo "  Débloque 1 000+ plateformes vidéo et la fusion MP4 / MP3"
echo "================================================================"
echo ""

if ! command -v brew >/dev/null 2>&1; then
  echo "[INFO] Homebrew n'est pas installé sur ce Mac."
  echo "Installez-le depuis https://brew.sh/ puis relancez ce script."
  echo ""
  echo "Commande rapide :"
  echo '  /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"'
  read -r -p "Appuyez sur Entrée pour fermer..."
  exit 1
fi

echo "[1/2] Installation / mise à jour de yt-dlp..."
brew install yt-dlp || brew upgrade yt-dlp || true

echo ""
echo "[2/2] Installation / mise à jour de ffmpeg..."
brew install ffmpeg || brew upgrade ffmpeg || true

echo ""
echo "Terminé ! Cliquez sur « Re-vérifier » dans StreamVault (onglet Moteurs & Aide)."
read -r -p "Appuyez sur Entrée pour fermer..."
