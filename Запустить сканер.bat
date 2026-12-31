@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo Запускаю сканер... Не закрывай это окно.
start "" http://localhost:3000
node scanner.js
pause
