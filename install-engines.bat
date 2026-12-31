@echo off
chcp 65001 >nul
title StreamVault — Installation des moteurs optionnels (yt-dlp & ffmpeg)
cd /d "%~dp0"

echo ================================================================
echo  Installation optionnelle de yt-dlp et ffmpeg pour StreamVault
echo  (Debloque 1000+ plateformes video et la fusion MP4 / MP3)
echo ================================================================
echo.

where winget >nul 2>nul
if errorlevel 1 (
    echo [INFO] winget n'est pas disponible sur ce PC.
    echo Vous pouvez telecharger manuellement :
    echo   - yt-dlp.exe : https://github.com/yt-dlp/yt-dlp/releases/latest
    echo   - ffmpeg.exe : https://www.gyan.dev/ffmpeg/builds/
    echo Placez les deux fichiers dans le dossier :
    echo   %~dp0bin\
    pause
    exit /b 1
)

echo [1/2] Installation / mise a jour de yt-dlp via winget...
winget install --id yt-dlp.yt-dlp -e --accept-package-agreements --accept-source-agreements

echo.
echo [2/2] Installation / mise a jour de ffmpeg via winget...
winget install --id Gyan.FFmpeg -e --accept-package-agreements --accept-source-agreements

echo.
echo Termine ! Fermez et relancez start.bat (ou cliquez sur "Re-verifier" dans StreamVault).
pause
