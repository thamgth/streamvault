<p align="center">
  <img src="assets/icon-1024.png" width="110" alt="StreamVault Logo" />
</p>

<h1 align="center">StreamVault</h1>

<p align="center">
  <strong>Presse à vidéos locale, moderne et open-source pour Windows, macOS, Linux &amp; Android.</strong><br/>
  Collez l’URL d’un site web, d’une vidéo directe ou d’un flux HLS/DASH : récupérez les pistes vidéo + audio fusionnées et choisissez exactement où les enregistrer.
</p>

<p align="center">
  <a href="https://github.com/thamgth/streamvault/releases/latest"><strong>⬇ Télécharger (Windows .exe · macOS .dmg · Android .apk)</strong></a>
</p>

---

## ✨ Fonctionnalités

- **Application Windows native (`StreamVault.exe`)** : icône personnalisée, fenêtre dédiée sans barre de navigateur, icône dans la zone de notification (system tray) et arrêt propre.
- **Application macOS universelle (`StreamVault.app` / `.dmg`)** : native **Apple Silicon (M1–M4) & Intel**, icône `.icns` Retina, barre de menus macOS, stockage dans `~/Library/Application Support/StreamVault` & `~/Downloads/StreamVault`, détection automatique Homebrew (`/opt/homebrew/bin` & `/usr/local/bin`).
- **Application Android & Tablette (`StreamVault-Android.apk`)** : **moteurs `yt-dlp` et `ffmpeg` embarqués directement dans l’APK** (aucun PC requis !) + extraction HTML5/HLS/DASH, **4 onglets** (*Extracteur*, *Téléchargements*, *Historique*, *Moteurs*), filtres, fusion vidéo + audio sur toutes les résolutions, progression en direct + annulation, lecteur vidéo intégré (**Lire**) et enregistrement via `MediaStore` dans le dossier choisi.
- **Choix du dossier de destination (« Enregistrer sous… »)** : barre dédiée dans l’onglet *Téléchargements* avec sélecteur natif **Parcourir…**, raccourcis (`StreamVault`, `Téléchargements`, `Vidéos`, `Bureau`) et mode optionnel **« Demander à chaque fois »**.
- **Vidéo + Audio fusionnés automatiquement** : avec `yt-dlp` et `ffmpeg`, chaque résolution YouTube/DASH (4K, 2K, 1080p, 720p, 480p, 360p…) télécharge directement la vidéo **et** l’audio fusionnés en `.mp4` — plus un raccourci **MP3 haute qualité**.
- **Annulation fiable** : arrêt immédiat de l’arbre complet de processus (`yt-dlp` + `ffmpeg`) et nettoyage des fichiers partiels.
- **Interface moderne chaleureuse** : design éditorial crème/espresso inspiré de *Ciao Kombucha* (+ mode sombre **Espresso**).
- **100 % local & sans dépendance npm** : fonctionne directement avec Node.js 20+, écoute uniquement sur `127.0.0.1`, protection SSRF/CSRF/CSP.

---

## 🖥 Installation — Windows

1. Téléchargez **`StreamVault-Windows.zip`** depuis la [dernière Release GitHub](https://github.com/thamgth/streamvault/releases/latest) (ou clonez ce dépôt).
2. Extrayez l’archive dans le dossier de votre choix.
3. Assurez-vous que [Node.js LTS (20+)](https://nodejs.org/) est installé.
4. Double-cliquez sur **`StreamVault.exe`** (ou `start.bat`).
5. *(Optionnel)* Lancez **`install-engines.bat`** pour installer `yt-dlp` et `ffmpeg` via `winget` et débloquer 1 000+ plateformes vidéo.

## 🍎 Installation — macOS (Apple Silicon M1–M4 & Intel)

1. Téléchargez **`StreamVault-macOS.dmg`** depuis la [dernière Release GitHub](https://github.com/thamgth/streamvault/releases/latest).
2. Ouvrez le `.dmg` et glissez **`StreamVault.app`** dans le dossier **Applications**.
3. Assurez-vous que [Node.js LTS (20+)](https://nodejs.org/) est installé (ou `brew install node`).
4. **Première ouverture** : faites **Clic droit → Ouvrir** sur `StreamVault.app` (ou exécutez `xattr -cr /Applications/StreamVault.app` dans Terminal si macOS affiche une alerte Gatekeeper pour une app open-source non notarisée).
5. *(Optionnel)* Depuis l’icône **StreamVault** dans la barre de menus macOS, cliquez sur **« Installer yt-dlp & ffmpeg… »** (ou `brew install yt-dlp ffmpeg`) pour débloquer YouTube + 1 000 plateformes en vidéo + audio fusionnés.

> Les vidéos sont enregistrées par défaut dans **`~/Downloads/StreamVault`** et les réglages dans **`~/Library/Application Support/StreamVault`** (modifiable à tout moment depuis l’onglet *Téléchargements* avec le sélecteur Finder natif).

### Lancer depuis les sources (Windows / macOS / Linux)

```bash
git clone https://github.com/thamgth/streamvault.git
cd streamvault
node server.js --open
```

---

## 📱 Installation — Android (Téléphone & Tablette)

1. Téléchargez **`StreamVault-Android.apk`** depuis la [dernière Release GitHub](https://github.com/thamgth/streamvault/releases/latest).
2. Ouvrez le fichier `.apk` sur votre téléphone ou tablette Android et autorisez l’installation depuis cette source.
3. Collez un lien dans **StreamVault**, ou utilisez le bouton **Partager → StreamVault** depuis Chrome, Firefox ou Samsung Internet.

*(Le projet Android complet se trouve dans le dossier `android/` et l’APK est compilé automatiquement via GitHub Actions.)*

---

## 🛡 Sécurité & Respect des protections

- Le serveur local écoute **uniquement sur `127.0.0.1`**.
- Protections intégrées : validation SSRF (blocage des IP locales/privées et redirections), vérification `Host`/`Origin`, jeton CSRF, en-têtes CSP stricts, zéro `shell: true`.
- **Aucune contournement DRM** : StreamVault ne contourne pas Widevine, PlayReady, FairPlay, ClearKey, les flux chiffrés, les paywalls, les comptes privés ni les CAPTCHAs/anti-bots.

---

## 🧪 Tests

```bash
npm test
```

## Licence

MIT
