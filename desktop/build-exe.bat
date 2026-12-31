@echo off
chcp 65001 >nul
title StreamVault — Compilation de StreamVault.exe
cd /d "%~dp0\.."

set CSC=C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe
if not exist "%CSC%" (
    echo [ERREUR] Compilateur .NET Framework csc.exe introuvable.
    pause
    exit /b 1
)

echo Compilation de StreamVault.exe avec son icone personnalisee...
"%CSC%" /nologo /target:winexe /optimize+ /out:StreamVault.exe /win32icon:assets\streamvault.ico desktop\StreamVaultLauncher.cs /r:System.Windows.Forms.dll /r:System.Drawing.dll
if errorlevel 1 (
    echo [ERREUR] La compilation a echoue.
    pause
    exit /b 1
)

echo [OK] StreamVault.exe cree avec succes !
