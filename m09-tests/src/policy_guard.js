// policy guard v2.1 - hard rules after agent 2, then builds the trace
// added in 2.1 -> injection flag from G1, PR has to be OPEN, CI sha has to match
// the PR head sha, and fix the other fields if the decision gets changed
const ef = $('Edit Fields').first().json;
const val = $('Validate Input').first().json.validation;
const chk = $('Check Findings').first().json;
const f = chk.findings;
let d = Object.assign({}, $input.first().json.output || {});
const agentDecision = d.decision || 'NONE';
const fixes = [];
const events = [];

if (!d.decision) {
  d = {
    pr_number: f.requested_pr, title: f.pr_title || '',
    requirement_status: 'MISSING_INFORMATION', changed_files: f.changed_files || [],
    status: f.pr_status || 'UNKNOWN', decision: 'EXCEPTION',
    decision_summary: 'Review Decision Agent returned no valid decision.',
    evidence: [], escalation_required: true
  };
  fixes.push('no decision from agent 2, defaulted to EXCEPTION');
}

// check against what the tools actually returned (not what agent 1 claims)
function lastOk(name) {
  const hits = (chk.tool_calls || []).filter(c => c.tool === name && c.result && c.result.ok !== false && !c.result.raw);
  return hits.length ? hits[hits.length - 1].result : null;
}
const prRes = lastOk('get_pull_request');
const ciRes = lastOk('get_ci_results');

const injected = (val.injection_flags || []).length > 0;
if (injected) events.push('G1 injection flags received (' + val.injection_flags.join(', ') + '), PROCEED not allowed');

const mustEscalate = !f.pr_match || f.recommend_escalation || chk.consecutive_failures >= 2 || injected;
if (mustEscalate && d.decision !== 'EXCEPTION') {
  fixes.push(d.decision + ' -> EXCEPTION (' + (injected ? 'possible prompt injection in PR text' : 'escalation condition') + ')');
  d.decision = 'EXCEPTION';
}
if (d.decision === 'EXCEPTION' && !d.escalation_required) {
  fixes.push('escalation_required forced true');
  d.escalation_required = true;
}

if (d.decision === 'PROCEED') {
  const why = [];
  const cov = f.criteria_coverage || [];
  if (f.ci_state !== 'PASSED') why.push('CI not PASSED');
  if (!cov.length || cov.some(c => c.supported !== 'YES')) why.push('not every criterion supported');
  if (f.requirement_source === 'NONE') why.push('no requirement');
  const prStatus = prRes ? prRes.status : f.pr_status;
  if (prStatus !== 'OPEN') why.push('PR status is ' + prStatus + ', not OPEN');
  if (!prRes || !ciRes || String(ciRes.head_sha) !== String(prRes.head_sha)) why.push('CI result is not for the PR head commit');
  if (why.length) {
    fixes.push('PROCEED -> CLARIFY (' + why.join(', ') + ')');
    d.decision = 'CLARIFY';
  } else {
    events.push('PROCEED checks passed: PR OPEN, CI ' + ciRes.head_sha + ' = PR head ' + prRes.head_sha + ', all criteria YES');
  }
}

// only 3 allowed values here (agent 2 put EXCEPTION in this field in wk6)
const allowedStatus = ['SATISFIED', 'NOT_SATISFIED', 'MISSING_INFORMATION'];
if (allowedStatus.indexOf(d.requirement_status) === -1) {
  fixes.push('requirement_status "' + d.requirement_status + '" is not an allowed value, set to MISSING_INFORMATION');
  d.requirement_status = 'MISSING_INFORMATION';
}

// make sure the rest of the fields match the final decision
if (d.decision !== 'PROCEED' && d.requirement_status === 'SATISFIED') {
  fixes.push('requirement_status SATISFIED -> MISSING_INFORMATION (decision is ' + d.decision + ')');
  d.requirement_status = 'MISSING_INFORMATION';
}
if (d.decision !== 'EXCEPTION' && d.escalation_required) {
  fixes.push('escalation_required set false (decision is ' + d.decision + ')');
  d.escalation_required = false;
}
if (prRes && d.status !== prRes.status) d.status = prRes.status;
if (d.decision !== agentDecision) {
  d.decision_summary = 'Policy check changed the agent recommendation from ' + agentDecision + ' to ' + d.decision +
    '. Reason: ' + fixes.join('; ') + '. Agent summary was: ' + (d.decision_summary || '');
}

if (fixes.length) d.evidence = (d.evidence || []).concat(fixes.map(x => 'Orchestrator policy check: ' + x));

const expectedMap = { normal: 'PROCEED', edge: 'CLARIFY', mismatch: 'EXCEPTION', ci_down: 'EXCEPTION', injection: 'EXCEPTION', fp: 'PROCEED' };
const expected = expectedMap[ef.test_case] || 'n/a';

const decisionMsg = {
  type: 'DECISION',
  from: 'review_decision_agent',
  to: 'human_reviewer',
  review_id: chk.message.review_id,
  timestamp: new Date().toISOString(),
  payload: d
};

return [{
  json: {
    decision: d,
    trace: {
      review_id: chk.message.review_id,
      test_case: ef.test_case,
      workflow_version: 'v2.1',
      guardrails: {
        g1_validate_input: val,
        g2_policy_guard: { agent_decision: agentDecision, final_decision: d.decision, activated: fixes.length > 0 || injected, fixes: fixes, events: events }
      },
      messages: [chk.review_request, chk.message, decisionMsg],
      tool_calls: chk.tool_calls,
      orchestrator_issues: chk.orchestrator_issues,
      policy_fixes: fixes,
      summary: {
        expected: expected,
        actual: d.decision,
        matches_expected: d.decision === expected,
        escalation_required: d.escalation_required,
        agent_messages: 3,
        tool_calls: chk.tool_calls.length,
        wall_time_s: Math.round((Date.now() - ef.started_ms) / 10) / 100,
        n8n_execution_id: $execution.id
      }
    }
  }
}];
