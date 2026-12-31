$ErrorActionPreference = "Stop"
Set-Location -Path $PSScriptRoot

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Write-Host "[ERREUR] Node.js est introuvable. Installez Node.js LTS depuis https://nodejs.org/." -ForegroundColor Red
    exit 1
}

Write-Host "Démarrage de StreamVault..." -ForegroundColor Cyan
node server.js --open
