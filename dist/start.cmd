@echo off
rem Start dnaie Notes (Windows). Code by JustSimplyDnaie (https://dnaie.com). SPDX-License-Identifier: Apache-2.0
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js 22 or newer is needed: https://nodejs.org & pause & exit /b 1)
node app\launcher.mjs %*
if errorlevel 1 pause
