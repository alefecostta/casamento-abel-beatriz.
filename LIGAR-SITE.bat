@echo off
chcp 65001 >nul
title Site Abel e Beatriz
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo Node.js nao encontrado neste computador.
  echo Instale a versao LTS em https://nodejs.org e depois abra este arquivo de novo.
  start "" https://nodejs.org/pt-br/download
  echo.
  pause
  exit /b
)
echo.
echo Ligando o site... NAO feche esta janela enquanto estiver usando.
echo.
start "" cmd /c "timeout /t 2 >nul & start http://localhost:3000/adminconsole"
node server.js
echo.
echo O servidor parou.
pause
