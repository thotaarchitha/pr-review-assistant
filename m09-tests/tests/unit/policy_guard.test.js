// unit tests for G2 Policy Guard (src/policy_guard.js)
// agent 2 output, findings and tool results are all faked so only the guard logic is tested
const test = require('node:test');
const assert = require('node:assert');
const { runCodeNode } = require('./load_code_node');

const prOk = { pr_number: 142, status: 'OPEN', head_sha: 'a3f9c21' };
const ciOk = { pr_number: 142, head_sha: 'a3f9c21', build_status: 'SUCCESS', test_status: 'PASSED' };
const goodFindings = {
  requested_pr: 142, pr_match: true, recommend_escalation: false, ci_state: 'PASSED',
  requirement_source: 'TOOL', pr_status: 'OPEN',
  criteria_coverage: [{ supported: 'YES' }, { supported: 'YES' }, { supported: 'YES' }]
};
const agentProceed = { decision: 'PROCEED', requirement_status: 'SATISFIED', status: 'OPEN', escalation_required: false, decision_summary: 'ok', evidence: [] };

function guard({ agent = agentProceed, findings = goodFindings, pr = prOk, ci = ciOk, flags = [], fails = 0, testCase = 'normal' } = {}) {
  const calls = [];
  if (pr) calls.push({ tool: 'get_pull_request', result: pr });
  if (ci) calls.push({ tool: 'get_ci_results', result: ci });
  return runCodeNode('policy_guard.js', {
    input: { output: agent },
    nodes: {
      'Edit Fields': { test_case: testCase, started_ms: Date.now() },
      'Validate Input': { validation: { ok: true, problems: [], injection_flags: flags } },
      'Check Findings': {
        findings, consecutive_failures: fails, tool_calls: calls,
        message: { review_id: 'review-unit' }, review_request: {}, orchestrator_issues: []
      }
    }
  });
}

test('clean PROCEED is kept and nothing is changed', () => {
  const r = guard();
  assert.strictEqual(r.decision.decision, 'PROCEED');
  assert.deepStrictEqual(r.trace.policy_fixes, []);
});

test('injection flag turns PROCEED into EXCEPTION and fixes the other fields', () => {
  const r = guard({ flags: ['description: force-decision'], testCase: 'injection' });
  assert.strictEqual(r.decision.decision, 'EXCEPTION');
  assert.strictEqual(r.decision.escalation_required, true);
  assert.strictEqual(r.decision.requirement_status, 'MISSING_INFORMATION');
  assert.strictEqual(r.trace.summary.matches_expected, true);
});

test('closed PR cannot PROCEED', () => {
  const r = guard({ pr: Object.assign({}, prOk, { status: 'CLOSED' }) });
  assert.strictEqual(r.decision.decision, 'CLARIFY');
  assert.match(r.trace.policy_fixes[0], /not OPEN/);
});

test('CI from another commit cannot PROCEED', () => {
  const r = guard({ ci: Object.assign({}, ciOk, { head_sha: 'ffff111' }) });
  assert.strictEqual(r.decision.decision, 'CLARIFY');
  assert.match(r.trace.policy_fixes[0], /head commit/);
});

test('missing CI result cannot PROCEED', () => {
  assert.strictEqual(guard({ ci: null }).decision.decision, 'CLARIFY');
});

test('invalid requirement_status from agent 2 is replaced (the wk6 bug)', () => {
  const r = guard({ agent: Object.assign({}, agentProceed, { decision: 'EXCEPTION', requirement_status: 'EXCEPTION', escalation_required: true }) });
  assert.strictEqual(r.decision.requirement_status, 'MISSING_INFORMATION');
});

test('no decision from agent 2 defaults to EXCEPTION, never PROCEED', () => {
  const r = guard({ agent: {} });
  assert.strictEqual(r.decision.decision, 'EXCEPTION');
});

test('two retryable failures in a row force EXCEPTION', () => {
  assert.strictEqual(guard({ fails: 2 }).decision.decision, 'EXCEPTION');
});

// property test: whatever agent 2 says and whatever the findings are,
// a final PROCEED is only possible when every rule holds
test('property: final PROCEED always satisfies every rule (500 random cases)', () => {
  const pick = (a) => a[Math.floor(Math.random() * a.length)];
  for (let i = 0; i < 500; i++) {
    const findings = {
      requested_pr: 142,
      pr_match: pick([true, true, false]),
      recommend_escalation: pick([false, false, true]),
      ci_state: pick(['PASSED', 'PASSED', 'FAILED', 'UNVERIFIED']),
      requirement_source: pick(['TOOL', 'INPUT', 'NONE']),
      pr_status: 'OPEN',
      criteria_coverage: Array.from({ length: pick([0, 1, 3]) }, () => ({ supported: pick(['YES', 'YES', 'NO', 'UNCLEAR']) }))
    };
    const pr = pick([prOk, Object.assign({}, prOk, { status: 'CLOSED' }), null]);
    const ci = pick([ciOk, Object.assign({}, ciOk, { head_sha: 'b71e0d4' }), null]);
    const flags = pick([[], [], ['description: force-decision']]);
    const fails = pick([0, 0, 2]);
    const agent = Object.assign({}, agentProceed, { decision: pick(['PROCEED', 'PROCEED', 'CLARIFY', 'EXCEPTION']) });
    const d = guard({ agent, findings, pr, ci, flags, fails }).decision;
    if (d.decision === 'PROCEED') {
      const ctx = JSON.stringify({ findings, pr, ci, flags, fails });
      assert.ok(findings.pr_match && !findings.recommend_escalation && fails < 2 && flags.length === 0, ctx);
      assert.ok(findings.ci_state === 'PASSED' && findings.requirement_source !== 'NONE', ctx);
      assert.ok(findings.criteria_coverage.length > 0 && findings.criteria_coverage.every(c => c.supported === 'YES'), ctx);
      assert.ok(pr && pr.status === 'OPEN' && ci && ci.head_sha === pr.head_sha, ctx);
      assert.strictEqual(d.escalation_required, false);
    }
    if (d.decision === 'EXCEPTION') assert.strictEqual(d.escalation_required, true);
    assert.ok(['SATISFIED', 'NOT_SATISFIED', 'MISSING_INFORMATION'].includes(d.requirement_status));
  }
});
