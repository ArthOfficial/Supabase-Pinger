Set-Location $PSScriptRoot
Write-Host "Starting Supabase-Pinger Local Dashboard on http://127.0.0.1:4173 ..." -ForegroundColor Green
Start-Process "http://127.0.0.1:4173"
node server.mjs
