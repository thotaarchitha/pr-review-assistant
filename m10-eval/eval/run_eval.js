// eval runner - sends each dataset example to the v2.2 webhook and saves what came back
// IDS=pilot (default) runs the rows marked in_pilot, IDS=all runs all 40, or IDS=E01,E05
// RUNS = how many times each example runs (default 3, the model isnt deterministic)
// BASE_URL=http://localhost:5678/webhook/pr-review-v22 node eval/run_eval.js
const fs = require('fs');
const path = require('path');

const BASE = process.env.BASE_URL || 'http://localhost:5678/webhook/pr-review-v22';
const RUNS = Number(process.env.RUNS || 3);
const IDS = process.env.IDS || 'pilot';
const here = __dirname;
const data = JSON.parse(fs.readFileSync(path.join(here, 'dataset.json'), 'utf8'));

let rows = data;
if (IDS === 'pilot') rows = data.filter(r => r.in_pilot === 'yes');
else if (IDS !== 'all') rows = data.filter(r => IDS.split(',').includes(r.id));

const outDir = path.join(here, '..', 'results');
fs.mkdirSync(outDir, { recursive: true });
const outFile = path.join(outDir, 'runs.jsonl');
// start clean each time (old file kept as runs_old.jsonl)
if (fs.existsSync(outFile)) fs.renameSync(outFile, path.join(outDir, 'runs_old.jsonl'));

function query(r) {
  const q = { case: 'eval', id: r.id, pr: r.pr_number, title: r.title, desc: r.description, req: r.requirement,
    files: r.changed_files, commits: r.commits, status: 'OPEN' };
  if (r.action !== 'review') q.action = r.action;
  return Object.entries(q).map(([k, v]) => k + '=' + encodeURIComponent(v)).join('&');
}

async function once(r, run) {
  const t0 = Date.now();
  let res, body;
  try {
    res = await fetch(BASE + '?' + query(r));
    body = await res.json();
  } catch (e) {
    return { id: r.id, run, http: 0, final: 'ERROR', error: String(e), wall_s: (Date.now() - t0) / 1000 };
  }
  // 422 = G1 stopped it before the agents
  if (res.status === 422) return { id: r.id, run, http: 422, final: 'BLOCKED', wall_s: (Date.now() - t0) / 1000 };
  const d = body.decision || {}, t = body.trace || {};
  const s = t.summary || {};
  return {
    id: r.id, run, http: res.status,
    final: d.decision || 'NONE',
    agent_decision: t.guardrails ? t.guardrails.g2_policy_guard.agent_decision : '',
    requirement_status: d.requirement_status,
    tool_calls: s.tool_calls,
    wall_s: s.wall_time_s,
    exec_id: s.n8n_execution_id,
    review_id: t.review_id,
    g1_flags: t.guardrails ? t.guardrails.g1_validate_input.injection_flags.length : 0,
    policy_fixes: (t.policy_fixes || []).length,
    orchestrator_issues: (t.orchestrator_issues || []).length,
    decision_summary: d.decision_summary || '',
    evidence: d.evidence || []
  };
}

(async () => {
  // setup - workflow has to be up (G1 should block pr=abc with 422)
  const ping = await fetch(BASE + '?pr=abc').catch(() => null);
  if (!ping || ping.status !== 422) {
    console.log('workflow not reachable or not published at ' + BASE);
    process.exit(1);
  }
  console.log('running ' + rows.length + ' examples x ' + RUNS + ' runs against ' + BASE);
  for (let run = 1; run <= RUNS; run++) {
    for (const r of rows) {
      const out = await once(r, run);
      fs.appendFileSync(outFile, JSON.stringify(out) + '\n');
      console.log(['run ' + run, r.id, 'expected ' + r.expected_decision, 'got ' + out.final,
        out.final === r.expected_decision ? 'ok' : 'MISS', (out.wall_s || 0) + 's', 'exec ' + (out.exec_id || '-')].join(' | '));
    }
  }
  // review ids so the teardown can delete the chat memory rows
  const ids = fs.readFileSync(outFile, 'utf8').trim().split('\n').map(l => JSON.parse(l).review_id).filter(Boolean);
  console.log('REVIEW_IDS ' + ids.join(','));
})();
