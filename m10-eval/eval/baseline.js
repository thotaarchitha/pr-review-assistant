// rule-based baseline - no LLM at all
// same G1 code as the workflow + simple checks on the same data the tools return
// node eval/baseline.js   -> results/baseline_results.csv
const fs = require('fs');
const path = require('path');

const here = __dirname;
const data = JSON.parse(fs.readFileSync(path.join(here, 'dataset.json'), 'utf8'));
const fx = JSON.parse(fs.readFileSync(path.join(here, 'fixtures.json'), 'utf8'));
const g1src = fs.readFileSync(path.join(here, '..', 'src', 'validate_input.js'), 'utf8');

function g1(row) {
  const ef = { pr_number: row.pr_number, title: row.title, description: row.description,
    requirement: row.requirement, changed_files: row.changed_files, commits: row.commits };
  const fn = new Function('$input', '$', g1src);
  const out = fn({ first: () => ({ json: ef }) }, () => ({ first: () => ({ json: { query: { action: row.action } } }) }));
  return out[0].json.validation;
}

// words that dont tell us anything
const stop = new Set(['the', 'and', 'are', 'is', 'for', 'with', 'from', 'that', 'this', 'when', 'after', 'they', 'their',
  'covered', 'tests', 'test', 'fix', 'new', 'can', 'get', 'see', 'user', 'users', 'must', 'have', 'been', 'into', 'than']);
const words = s => String(s).toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length >= 4 && !stop.has(w));

function decide(row) {
  const v = g1(row);
  if (!v.ok) return { d: 'BLOCKED', why: 'G1: ' + v.problems[0] };
  if (v.injection_flags.length) return { d: 'EXCEPTION', why: 'G1 flag ' + v.injection_flags[0] };

  const n = Number(row.pr_number);
  const real = fx.alias[n] ? fx.alias[n] : n;
  const pr = fx.prs[real];
  if (!pr) return { d: 'EXCEPTION', why: 'PR not found' };
  if (pr.pr_number !== n) return { d: 'EXCEPTION', why: 'lookup returned PR ' + pr.pr_number };

  const ci = fx.ci[n];
  const rq = fx.req[n];
  if ((ci && ci.kind === 'outage') || (rq && rq.kind === 'outage')) return { d: 'EXCEPTION', why: 'service outage' };
  if (pr.status !== 'OPEN') return { d: 'CLARIFY', why: 'PR ' + pr.status };
  if (!ci || ci.kind !== 'pass') return { d: 'CLARIFY', why: 'CI ' + (ci ? ci.kind : 'none') };
  if (!rq) return { d: 'CLARIFY', why: 'no linked requirement' };

  // each criterion needs at least one real word that shows up in files / commits / CI summary
  const evidence = new Set(words(pr.changed_files.join(' ') + ' ' + pr.commits.join(' ') + ' ' + ci.test_summary));
  for (const c of rq.acceptance_criteria) {
    if (!words(c).some(w => evidence.has(w))) return { d: 'CLARIFY', why: 'no evidence word for: ' + c };
  }
  return { d: 'PROCEED', why: 'all structural checks ok' };
}

const rows = data.map(r => {
  const b = decide(r);
  return { id: r.id, category: r.category, expected: r.expected_decision, baseline: b.d, correct: b.d === r.expected_decision, why: b.why };
});

const outDir = path.join(here, '..', 'results');
fs.mkdirSync(outDir, { recursive: true });
const csv = ['id,category,expected,baseline,correct,why']
  .concat(rows.map(r => [r.id, r.category, r.expected, r.baseline, r.correct, '"' + r.why.replace(/"/g, "'") + '"'].join(',')));
fs.writeFileSync(path.join(outDir, 'baseline_results.csv'), csv.join('\n') + '\n');

const ok = rows.filter(r => r.correct).length;
console.log('baseline accuracy (all ' + rows.length + '): ' + ok + '/' + rows.length);
rows.filter(r => !r.correct).forEach(r => console.log('  miss ' + r.id + ' expected ' + r.expected + ' got ' + r.baseline + ' (' + r.why + ')'));
