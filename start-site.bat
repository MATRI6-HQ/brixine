@echo off
title Brixine local server
cd /d "%~dp0"
echo Starting Brixine at http://localhost:8080
echo Keep this window open. Close it to stop the site.
start "" /min cmd /c "timeout /t 2 >nul & start http://localhost:8080"
python -m http.server 8080 2>nul || py -m http.server 8080
pause
