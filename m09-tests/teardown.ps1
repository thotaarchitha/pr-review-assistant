# M09 teardown only (same as the end of run_tests.ps1) - run from the IT7024-AgenticAI-Student-Setup folder in PowerShell:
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
Write-Host "teardown done"
