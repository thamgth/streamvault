@echo off
chcp 65001 >nul
title StreamVault — Extracteur vidéo local
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
    echo [ERREUR] Node.js n'est pas installe ou introuvable dans le PATH.
    echo Installez Node.js LTS depuis https://nodejs.org/ puis relancez start.bat.
    pause
    exit /b 1
)

echo Demarrage de StreamVault...
node server.js --open
pause
