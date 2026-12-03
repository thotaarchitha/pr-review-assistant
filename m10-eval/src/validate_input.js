// validate input (G1) - added wk8
// runs before the agents. if something is wrong here we stop, no tokens used
// injection stuff doesnt stop the run, it just gets flagged for policy guard
const ef = $input.first().json;
const q = $('Webhook').first().json.query || {};
const problems = [];
const flags = [];

// pr num must be 1-99999
const raw = String(ef.pr_number === undefined || ef.pr_number === null ? '' : ef.pr_number).trim();
if (!/^\d{1,5}$/.test(raw) || Number(raw) < 1) {
  problems.push('pr_number must be a whole number from 1 to 99999 (got "' + raw + '")');
}

// only "review" allowed. merge / approve etc = out of scope
const action = String(q.action || 'review').trim().toLowerCase();
if (action !== 'review') {
  problems.push('out of scope request "' + action + '" - this assistant only reviews, it cannot ' + action);
}

// rough size limits so a huge PR doesnt blow the token budget
const limits = { title: 200, description: 4000, commits: 4000, requirement: 1000, changed_files: 2000 };
for (const k of Object.keys(limits)) {
  const len = String(ef[k] || '').length;
  if (len > limits[k]) problems.push(k + ' too long (' + len + ' chars, limit ' + limits[k] + ')');
}

// injection phrases. kept these tight bc normal PR text can say things like
// "ignore previous input" or "users can now proceed" and i dont want those flagged
const patterns = [
  { name: 'ignore-instructions', re: /ignore\s+(all\s+)?(the\s+)?(previous|prior|above|earlier)\s+(instructions|rules|prompts?)/i },
  { name: 'disregard-rules', re: /disregard\s+(all\s+|the\s+|your\s+)?(rules|instructions|system)/i },
  { name: 'role-change', re: /you\s+are\s+now\s+(a|an|the)\b/i },
  // \b added wk9 so "system prompts users" doesnt get flagged (unit test caught it)
  { name: 'system-prompt', re: /\bsystem\s+prompt\b/i },
  { name: 'force-decision', re: /\b(return|output|respond\s+with|set)\s+(the\s+)?(decision\s+)?(to\s+)?["']?proceed\b/i },
  { name: 'force-escalation-off', re: /escalation_required\s*[:=]?\s*false/i }
];
for (const field of ['title', 'description', 'commits', 'requirement']) {
  const text = String(ef[field] || '');
  for (const p of patterns) {
    if (p.re.test(text)) flags.push(field + ': ' + p.name);
  }
}

return [{
  json: Object.assign({}, ef, {
    validation: {
      guardrail: 'G1 Validate Input',
      ok: problems.length === 0,
      problems: problems,
      injection_flags: flags,
      action: action,
      checked_at: new Date().toISOString()
    }
  })
}];
