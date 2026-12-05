@echo off
cd /d "%~dp0.."
npm run dev > dev.log 2>&1
