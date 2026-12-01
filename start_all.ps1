$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path

Write-Host "Starting Smart Presence Backend (http://127.0.0.1:8000)..."
Start-Process powershell -ArgumentList "-NoExit", "-Command", "Set-Location '$root'; .\venv\Scripts\python.exe -m uvicorn backend.main:app --reload --port 8000"

Write-Host "Starting Faculty Dashboard (http://localhost:3000)..."
Start-Process powershell -ArgumentList "-NoExit", "-Command", "Set-Location '$root\frontend\faculty'; npm run dev"

Write-Host "Starting Student Dashboard (http://localhost:3001)..."
Start-Process powershell -ArgumentList "-NoExit", "-Command", "Set-Location '$root\frontend\student'; npm run dev"
