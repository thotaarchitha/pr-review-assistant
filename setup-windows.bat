@echo off
setlocal
cd /d "%~dp0"
title IT7024 Agentic AI Setup

echo ======================================================
echo IT7024 Agentic AI Student Setup
echo n8n + PostgreSQL + ngrok
echo ======================================================
echo.

where docker >nul 2>&1
if errorlevel 1 (
  echo ERROR: Docker was not found.
  echo Install Docker Desktop, start it, and run this file again.
  start "" "https://www.docker.com/products/docker-desktop/"
  pause
  exit /b 1
)

docker info >nul 2>&1
if errorlevel 1 (
  echo ERROR: Docker Desktop is installed but is not running.
  echo Start Docker Desktop and wait until it says the engine is running.
  pause
  exit /b 1
)

if not exist ".env" copy /Y ".env.example" ".env" >nul

echo [1/6] Starting PostgreSQL and n8n...
docker compose up -d postgres n8n
if errorlevel 1 goto :failed

echo [2/6] Waiting for PostgreSQL...
:waitdb
docker exec n8n-postgres pg_isready -U n8n_user -d n8n_database >nul 2>&1
if errorlevel 1 (
  timeout /t 2 /nobreak >nul
  goto :waitdb
)

echo [3/6] Creating agent_memory database if needed...
docker exec n8n-postgres psql -U n8n_user -d n8n_database -tAc "SELECT 1 FROM pg_database WHERE datname='agent_memory'" | findstr /x "1" >nul
if errorlevel 1 (
  docker exec n8n-postgres psql -U n8n_user -d n8n_database -c "CREATE DATABASE agent_memory;"
)

where ngrok >nul 2>&1
if errorlevel 1 (
  echo.
  echo ngrok is not installed. Attempting installation with WinGet...
  where winget >nul 2>&1
  if errorlevel 1 (
    echo ERROR: WinGet is unavailable. Install ngrok manually, then rerun this setup.
    start "" "https://ngrok.com/download/windows"
    pause
    exit /b 1
  )
  winget install ngrok -s msstore --accept-source-agreements --accept-package-agreements
  echo.
  echo If Windows installed ngrok successfully but this window cannot find it yet,
  echo close this window and double-click setup-windows.bat again.
  where ngrok >nul 2>&1
  if errorlevel 1 (
    pause
    exit /b 0
  )
)

echo [4/6] Checking ngrok authentication...
ngrok config check >nul 2>&1
if errorlevel 1 (
  echo.
  echo A free ngrok account and authtoken are required.
  echo Your browser will open the ngrok setup page.
  start "" "https://dashboard.ngrok.com/get-started/your-authtoken"
  echo.
  set /p NGROK_TOKEN=Paste your ngrok authtoken here and press Enter: 
  if "%NGROK_TOKEN%"=="" (
    echo No token entered.
    pause
    exit /b 1
  )
  ngrok config add-authtoken "%NGROK_TOKEN%"
)

echo [5/6] Starting ngrok in a separate Command Prompt...
start "IT7024 ngrok - KEEP THIS WINDOW OPEN" cmd /k "title IT7024 ngrok - KEEP THIS WINDOW OPEN && ngrok http 5678"

echo Waiting for ngrok to publish the HTTPS address...
timeout /t 3 /nobreak >nul

set "NGROK_URL="
for /l %%i in (1,1,20) do (
  for /f "usebackq delims=" %%u in (`powershell -NoProfile -Command "$ErrorActionPreference='SilentlyContinue'; try { (Invoke-RestMethod http://127.0.0.1:4040/api/tunnels).tunnels ^| Where-Object {$_.proto -eq 'https'} ^| Select-Object -First 1 -ExpandProperty public_url } catch {}"`) do set "NGROK_URL=%%u"
  if defined NGROK_URL goto :goturl
  timeout /t 1 /nobreak >nul
)

echo ERROR: Could not read the ngrok HTTPS URL.
echo Look at the ngrok Command Prompt window for the Forwarding address.
pause
exit /b 1

:goturl
echo.
echo Public ngrok URL: %NGROK_URL%
echo.

echo [6/6] Updating n8n WEBHOOK_URL and restarting n8n...
powershell -NoProfile -Command "$p='.env'; $c=Get-Content $p; $c=$c -replace '^WEBHOOK_URL=.*$', 'WEBHOOK_URL=%NGROK_URL%/'; Set-Content -Path $p -Value $c -Encoding ascii"
docker compose up -d --force-recreate n8n
if errorlevel 1 goto :failed

echo.
echo ======================================================
echo SETUP COMPLETE
echo ======================================================
echo n8n local address:  http://localhost:5678
echo Public HTTPS URL:   %NGROK_URL%
echo PostgreSQL host:    postgres
echo Main database:      n8n_database
echo Agent memory DB:    agent_memory
echo.
echo IMPORTANT: Keep the ngrok Command Prompt window open.
echo Closing it stops the public HTTPS tunnel.
echo.
echo Opening n8n now...
start "" "http://localhost:5678"
echo.
pause
exit /b 0

:failed
echo.
echo SETUP FAILED. Run this command for details:
echo docker compose logs
pause
exit /b 1
