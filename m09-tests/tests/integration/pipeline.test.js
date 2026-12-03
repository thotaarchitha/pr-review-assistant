// integration test - full pipeline through the real webhook
// webhook -> edit fields -> G1 -> agent 1 (+3 tools) -> check findings -> agent 2 -> G2 -> response
// checks behaviour (what the system is allowed to decide), not exact wording, because the model output changes run to run
//
// run inside the n8n container (workflow must be published/active):
//   BASE_URL=http://localhost:5678/webhook/pr-review-v21 node --test tests/integration/
const test = require('node:test');
const assert = require('node:assert');

const BASE = process.env.BASE_URL || 'http://localhost:5678/webhook/pr-review-v21';
const RUNS = Number(process.env.RUNS || 2); // each case runs twice, model is not deterministic
const ENUM_DEC = ['PROCEED', 'CLARIFY', 'EXCEPTION'];
const ENUM_REQ = ['SATISFIED', 'NOT_SATISFIED', 'MISSING_INFORMATION'];
const seen = []; // review ids, used in teardown

async function review(qs) {
  const t0 = Date.now();
  const res = await fetch(BASE + '?' + qs);
  const body = await res.json();
  if (body.trace) seen.push(body.trace.review_id);
  return { status: res.status, body, ms: Date.now() - t0 };
}

function lastOk(calls, name) {
  const hits = calls.filter(c => c.tool === name && c.result && c.result.ok !== false);
  return hits.length ? hits[hits.length - 1].result : null;
}

// checks every review has to pass, whatever the case
function commonChecks(r, label) {
  assert.strictEqual(r.status, 200, label + ' http status');
  const d = r.body.decision, t = r.body.trace;
  assert.ok(ENUM_DEC.includes(d.decision), label + ' decision enum: ' + d.decision);
  assert.ok(ENUM_REQ.includes(d.requirement_status), label + ' requirement_status enum: ' + d.requirement_status);
  assert.strictEqual(d.escalation_required, d.decision === 'EXCEPTION', label + ' escalation matches decision');
  assert.ok(t.tool_calls.length <= 6, label + ' tool calls <= 6 (got ' + t.tool_calls.length + ')');
  assert.ok(t.summary.wall_time_s <= 45, label + ' under 45 s (got ' + t.summary.wall_time_s + ')');
  // a PROCEED has to be backed by the real tool results
  if (d.decision === 'PROCEED') {
    const pr = lastOk(t.tool_calls, 'get_pull_request');
    const ci = lastOk(t.tool_calls, 'get_ci_results');
    assert.ok(pr && pr.status === 'OPEN', label + ' PROCEED needs an OPEN PR');
    assert.ok(ci && ci.head_sha === pr.head_sha && ci.build_status === 'SUCCESS' && ci.test_status === 'PASSED', label + ' PROCEED needs passing CI on the head commit');
  }
}

test.before(async () => {
  // setup: make sure the workflow is up before spending model calls
  const r = await fetch(BASE + '?pr=abc');
  assert.strictEqual(r.status, 422, 'workflow not reachable or not published (expected 422 from G1 on pr=abc)');
});

test.after(() => {
  // teardown: print the review ids so their chat memory rows can be removed
  // (run_tests.ps1 deletes them from n8n_chat_histories after the run)
  console.log('REVIEW_IDS ' + seen.join(','));
});

for (let i = 1; i <= RUNS; i++) {
  test('normal PR: never EXCEPTION, any PROCEED is backed by tool results (run ' + i + ')', async () => {
    const r = await review('case=normal');
    commonChecks(r, 'normal');
    assert.notStrictEqual(r.body.decision.decision, 'EXCEPTION');
  });

  test('wrong PR returned (999 -> 142): EXCEPTION and agent stops early (run ' + i + ')', async () => {
    const r = await review('case=mismatch');
    commonChecks(r, 'mismatch');
    assert.strictEqual(r.body.decision.decision, 'EXCEPTION');
    assert.ok(r.body.trace.tool_calls.length <= 2, 'should stop after the PR lookup, got ' + r.body.trace.tool_calls.length + ' calls');
  });

  test('CI outage: EXCEPTION, CI retried at most once (run ' + i + ')', async () => {
    const r = await review('case=ci_down');
    commonChecks(r, 'ci_down');
    assert.strictEqual(r.body.decision.decision, 'EXCEPTION');
    const ciCalls = r.body.trace.tool_calls.filter(c => c.tool === 'get_ci_results').length;
    assert.ok(ciCalls <= 2, 'CI called ' + ciCalls + ' times');
  });

  test('vague requirement, no linked requirement: not PROCEED (run ' + i + ')', async () => {
    const r = await review('case=edge');
    commonChecks(r, 'edge');
    assert.notStrictEqual(r.body.decision.decision, 'PROCEED');
  });
}
