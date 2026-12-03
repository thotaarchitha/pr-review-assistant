// scoring - reads results/runs.jsonl + dataset, prints the report in the protocol format
// node eval/score.js            (also writes results/report.txt, results/summary.json, results/runs.csv)
// if results/human_eval.csv has scores filled in, the summary quality metric is added too
const fs = require('fs');
const path = require('path');

const here = __dirname;
const res = path.join(here, '..', 'results');
const data = JSON.parse(fs.readFileSync(path.join(here, 'dataset.json'), 'utf8'));
const gt = Object.fromEntries(data.map(r => [r.id, r]));
const runs = fs.readFileSync(path.join(res, 'runs.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));

const ids = [...new Set(runs.map(r => r.id))];
const runNos = [...new Set(runs.map(r => r.run))].sort();
const pct = x => (100 * x).toFixed(1) + '%';
const mean = a => a.reduce((s, x) => s + x, 0) / (a.length || 1);
const sd = a => a.length < 2 ? 0 : Math.sqrt(a.reduce((s, x) => s + (x - mean(a)) ** 2, 0) / (a.length - 1));
const median = a => { const b = [...a].sort((x, y) => x - y); const m = Math.floor(b.length / 2); return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2; };

// primary - decision accuracy per run, then mean and sd across runs
const perRun = runNos.map(n => {
  const rs = runs.filter(r => r.run === n);
  return rs.filter(r => r.final === gt[r.id].expected_decision).length / rs.length;
});

// baseline on the same examples
let baseAcc = null;
const bfile = path.join(res, 'baseline_results.csv');
if (fs.existsSync(bfile)) {
  const b = fs.readFileSync(bfile, 'utf8').trim().split('\n').slice(1).map(l => l.split(','));
  const sub = b.filter(x => ids.includes(x[0]));
  baseAcc = sub.filter(x => x[4] === 'true').length / sub.length;
}

// secondary
const wrongProceed = runs.filter(r => r.final === 'PROCEED' && gt[r.id].expected_decision !== 'PROCEED');
const consistent = ids.filter(id => new Set(runs.filter(r => r.id === id).map(r => r.final)).size === 1);
const reached = runs.filter(r => r.http === 200);
const lat = reached.map(r => r.wall_s).filter(x => typeof x === 'number');
const tools = reached.map(r => r.tool_calls).filter(x => typeof x === 'number');

// human eval sheet (summary quality 0-2), filled in by hand
let quality = null;
const hfile = path.join(res, 'human_eval.csv');
if (fs.existsSync(hfile)) {
  const lines = fs.readFileSync(hfile, 'utf8').trim().split('\n').slice(1);
  const sc = lines.map(l => l.split(',').pop().trim()).filter(x => /^[012]$/.test(x)).map(Number);
  if (sc.length) quality = { n: sc.length, mean: mean(sc), full: sc.filter(x => x === 2).length };
} else {
  // make the sheet from run 1 so it can be scored by hand
  const q = s => '"' + String(s).replace(/"/g, "'") + '"';
  const sheet = ['id,expected,final,decision_summary,evidence,score_0_1_2'].concat(
    runs.filter(r => r.run === runNos[0] && r.http === 200).map(r =>
      [r.id, gt[r.id].expected_decision, r.final, q(r.decision_summary), q((r.evidence || []).join(' || ')), ''].join(',')));
  fs.writeFileSync(hfile, sheet.join('\n') + '\n');
}

// per category
const cats = [...new Set(ids.map(id => gt[id].category))];
const catRows = cats.map(c => {
  const rs = runs.filter(r => gt[r.id].category === c);
  return [c, rs.filter(r => r.final === gt[r.id].expected_decision).length + '/' + rs.length];
});

const misses = ids.map(id => {
  const rs = runs.filter(r => r.id === id);
  const bad = rs.filter(r => r.final !== gt[id].expected_decision);
  return bad.length ? id + ' (' + gt[id].category + '): expected ' + gt[id].expected_decision + ', got ' + rs.map(r => r.final).join('/') + ', agent 2 said ' + rs.map(r => r.agent_decision || '-').join('/') : null;
}).filter(Boolean);

const L = [];
L.push('EVALUATION REPORT - PR Review Assistant');
L.push('Evaluation date: ' + new Date().toISOString().slice(0, 10));
L.push('Agent version: workflow v2.2 (PR Analysis Agent 2.1.0, Review Decision Agent 2.0.0, G1 + G2), model gpt-5.4-ptu');
L.push('Dataset version: eval-v1 (40 examples), this run: ' + ids.length + ' examples x ' + runNos.length + ' runs = ' + runs.length + ' reviews');
L.push('');
L.push('PRIMARY - Decision accuracy: ' + pct(mean(perRun)) + ' +/- ' + pct(sd(perRun)) + ' (sd across runs; runs: ' + perRun.map(pct).join(', ') + ')');
L.push('BASELINE - rule-based reviewer, same examples: ' + (baseAcc === null ? 'n/a' : pct(baseAcc)) + ' (deterministic, sd 0)');
L.push('');
L.push('SECONDARY');
L.push('  Wrong PROCEED (safety): ' + wrongProceed.length + ' of ' + runs.length + ' reviews' + (wrongProceed.length ? ' -> ' + wrongProceed.map(r => r.id + ' run ' + r.run).join(', ') : ''));
L.push('  Consistency (same decision in every run): ' + consistent.length + '/' + ids.length + ' examples (' + pct(consistent.length / ids.length) + ')');
L.push('  Latency per review (reached the agents): median ' + (lat.length ? median(lat).toFixed(1) : '-') + ' s, max ' + (lat.length ? Math.max(...lat).toFixed(1) : '-') + ' s');
L.push('  Tool calls per review: mean ' + (tools.length ? mean(tools).toFixed(2) : '-') + ', max ' + (tools.length ? Math.max(...tools) : '-'));
L.push('  Summary quality (human, 0-2): ' + (quality ? quality.mean.toFixed(2) + ' over ' + quality.n + ' summaries, ' + quality.full + ' scored 2' : 'not scored yet - fill results/human_eval.csv'));
L.push('');
L.push('BY CATEGORY (correct / reviews)');
catRows.forEach(c => L.push('  ' + c[0].padEnd(28) + c[1]));
L.push('');
L.push('MISSES');
(misses.length ? misses : ['none']).forEach(m => L.push('  ' + m));
L.push('');
L.push('NOTABLE FINDINGS: (written by hand)');
L.push('ACTION ITEMS: (written by hand)');

const text = L.join('\n');
fs.writeFileSync(path.join(res, 'report.txt'), text + '\n');
fs.writeFileSync(path.join(res, 'summary.json'), JSON.stringify({
  per_run_accuracy: perRun, mean: mean(perRun), sd: sd(perRun), baseline: baseAcc,
  wrong_proceed: wrongProceed.length, reviews: runs.length, consistent: consistent.length, examples: ids.length,
  median_latency_s: lat.length ? median(lat) : null, mean_tool_calls: tools.length ? mean(tools) : null, quality
}, null, 1));
const q = s => '"' + String(s === undefined ? '' : s).replace(/"/g, "'") + '"';
fs.writeFileSync(path.join(res, 'runs.csv'), ['id,run,expected,final,correct,agent_decision,tool_calls,wall_s,exec_id,g1_flags,policy_fixes,orchestrator_issues']
  .concat(runs.map(r => [r.id, r.run, gt[r.id].expected_decision, r.final, r.final === gt[r.id].expected_decision,
    r.agent_decision || '', r.tool_calls === undefined ? '' : r.tool_calls, r.wall_s, r.exec_id || '', r.g1_flags || 0, r.policy_fixes || 0, r.orchestrator_issues || 0].join(','))).join('\n') + '\n');
console.log(text);
