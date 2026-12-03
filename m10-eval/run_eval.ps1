# M10 eval runner - run from the IT7024-AgenticAI-Student-Setup folder in PowerShell:
#   powershell -ExecutionPolicy Bypass -File .\m10-eval\run_eval.ps1
# pilot (12 examples x 3 runs, about 6-8 min):  .\m10-eval\run_eval.ps1
# full set (40 x 3):                            .\m10-eval\run_eval.ps1 -Ids all
# workflow v2.2 has to be published first (webhook pr-review-v22)
param([string]$Ids = "pilot", [int]$Runs = 3)

$ErrorActionPreference = "Continue"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8
$PSDefaultParameterValues['Out-File:Encoding'] = 'utf8'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$res = Join-Path $here "results"
New-Item -ItemType Directory -Force -Path $res | Out-Null

Write-Host "copying eval files into the n8n container..."
docker exec n8n rm -rf /tmp/m10 | Out-Null
docker cp "$here" n8n:/tmp/m10

Write-Host "running $Ids x $Runs (real model calls)..."
docker exec -e BASE_URL=http://localhost:5678/webhook/pr-review-v22 -e IDS=$Ids -e RUNS=$Runs n8n sh -c "cd /tmp/m10 && node eval/run_eval.js" 2>&1 | Out-File -FilePath (Join-Path $res "run_log.txt"); Get-Content (Join-Path $res "run_log.txt")

Write-Host "baseline + scoring..."
docker exec n8n sh -c "cd /tmp/m10 && node eval/baseline.js && node eval/score.js" 2>&1 | Out-File -FilePath (Join-Path $res "score_log.txt"); Get-Content (Join-Path $res "score_log.txt")
docker cp n8n:/tmp/m10/results/. "$res"

# teardown - delete the chat memory rows these eval reviews made (same as week 9)
$ids = Select-String -Path (Join-Path $res "run_log.txt") -Pattern "REVIEW_IDS (.*)" | ForEach-Object { $_.Matches[0].Groups[1].Value }
if ($ids) {
  $list = ($ids.Split(",") | Where-Object { $_ } | ForEach-Object { "'" + $_ + "'" }) -join ","
  $log = @("teardown for review ids: $list")
  $dbs = "select datname from pg_database where not datistemplate;" | docker exec -i n8n-postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -At'
  foreach ($db in $dbs) {
    $db = $db.Trim()
    if (-not $db) { continue }
    $has = "select to_regclass('public.n8n_chat_histories');" | docker exec -i n8n-postgres sh -c "psql -U `"`$POSTGRES_USER`" -d $db -At"
    if ($has -and $has.Trim()) {
      $r = "DELETE FROM n8n_chat_histories WHERE session_id IN ($list);" | docker exec -i n8n-postgres sh -c "psql -U `"`$POSTGRES_USER`" -d $db" 2>&1
      $log += "database $db -> $r"
    }
  }
  $log | Out-File -FilePath (Join-Path $res "teardown_log.txt")
}
Write-Host "done - results are in $res"
