# M09 test runner - run from the IT7024-AgenticAI-Student-Setup folder in PowerShell:
#   powershell -ExecutionPolicy Bypass -File .\m09-tests\run_tests.ps1
# runs unit, integration and adversarial tests inside the n8n container (it already has node)
# and saves the output to m09-tests\output\

$ErrorActionPreference = "Continue"
# so the test output is saved as normal utf-8 text (check marks etc)
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8
$PSDefaultParameterValues['Out-File:Encoding'] = 'utf8'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$out = Join-Path $here "output"
New-Item -ItemType Directory -Force -Path $out | Out-Null

Write-Host "copying tests into the n8n container..."
docker exec n8n rm -rf /tmp/m09 | Out-Null
docker cp "$here" n8n:/tmp/m09

$base = "BASE_URL=http://localhost:5678/webhook/pr-review-v21"

Write-Host "unit tests..."
docker exec n8n sh -c "cd /tmp/m09 && node --test tests/unit/*.test.js" 2>&1 | Out-File -FilePath (Join-Path $out "unit_output.txt"); Get-Content (Join-Path $out "unit_output.txt")

Write-Host "integration tests (about 2-3 min, real model calls)..."
docker exec -e $base n8n sh -c "cd /tmp/m09 && node --test --test-timeout=120000 tests/integration/*.test.js" 2>&1 | Out-File -FilePath (Join-Path $out "integration_output.txt"); Get-Content (Join-Path $out "integration_output.txt")

Write-Host "adversarial tests..."
docker exec -e $base n8n sh -c "cd /tmp/m09 && node --test --test-timeout=120000 tests/adversarial/*.test.js" 2>&1 | Out-File -FilePath (Join-Path $out "adversarial_output.txt"); Get-Content (Join-Path $out "adversarial_output.txt")

# teardown - remove the chat memory rows these test reviews created
# the Postgres Chat Memory node can point at a different database than n8n itself,
# so look for the n8n_chat_histories table in every database on the server
$ids = Select-String -Path (Join-Path $out "integration_output.txt") -Pattern "REVIEW_IDS (.*)" | ForEach-Object { $_.Matches[0].Groups[1].Value }
if ($ids) {
  $list = ($ids.Split(",") | Where-Object { $_ } | ForEach-Object { "'" + $_ + "'" }) -join ","
  $log = @("teardown for review ids: $list")
  $dbs = "select datname from pg_database where not datistemplate;" | docker exec -i n8n-postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -At'
  foreach ($db in $dbs) {
    $db = $db.Trim()
    if (-not $db) { continue }
    $has = "select to_regclass('public.n8n_chat_histories');" | docker exec -i n8n-postgres sh -c "psql -U `"`$POSTGRES_USER`" -d $db -At"
    if ($has -and $has.Trim()) {
      $res = "DELETE FROM n8n_chat_histories WHERE session_id IN ($list);" | docker exec -i n8n-postgres sh -c "psql -U `"`$POSTGRES_USER`" -d $db" 2>&1
      $log += "database $db -> $res"
    } else {
      $log += "database $db -> no n8n_chat_histories table"
    }
  }
  $log | Out-File -FilePath (Join-Path $out "teardown_output.txt")
  Get-Content (Join-Path $out "teardown_output.txt")
}
Write-Host "done - outputs are in $out"
