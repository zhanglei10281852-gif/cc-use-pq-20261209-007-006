import { attributeAnchor } from '../images/catalog.js';

export const roleImages = new Map([
  ['reference', new Set(['pulse-bench'])],
  ['probe', new Set(['reference.so', 'offset.so'])],
]);
export const roleSymbols = new Map([
  ['reference', 'bench_reference'],
  ['probe', 'probe_response'],
]);
export const expectedProbe = 'reference.so';

export function anchored(step, catalog) {
  const seen = new Set();
  const observations = [];
  const issues = new Set();
  for (const anchor of step.anchors) {
    const result = attributeAnchor(step.maps, catalog, anchor.pc);
    observations.push({ role: anchor.label, pc: anchor.pc.toString(16), ...result });
    if (seen.has(anchor.label)) issues.add('duplicate-role:' + anchor.label);
    seen.add(anchor.label);
    const accepted = roleImages.get(anchor.label);
    if (!accepted) issues.add('unrecognized-role:' + anchor.label);
    if (result.state !== 'attributed') {
      issues.add(anchor.label + ':' + result.state);
    } else if (accepted && (!accepted.has(result.image) || !result.names.includes(roleSymbols.get(anchor.label)))) {
      issues.add('unexpected-entry:' + anchor.label);
    }
  }
  for (const required of roleImages.keys()) {
    if (!seen.has(required)) issues.add('missing-role:' + required);
  }
  return { observations, issues: [...issues] };
}

export function evaluateStep(step, catalog, extraIssues = []) {
  const { observations, issues } = anchored(step, catalog);
  issues.push(...extraIssues);
  const probe = observations.find(mark => mark.role === 'probe');
  const proof = issues.length ? 'unresolved' : 'attributed';
  const difference = step.measured - step.reference;
  const measurement = difference === 0 ? 'matches-gauge' : 'off-gauge';
  const hardware = proof !== 'attributed' ? 'unknown' :
    probe.image === expectedProbe ? 'reference-part' : 'alternate-part';
  return {
    name: step.name,
    input: step.input,
    gauge: { expected: step.reference, sampled: step.measured, difference, state: measurement },
    proof,
    hardware,
    observations,
    issues,
  };
}

export function countFindings(steps) {
  const counts = { attributed: 0, unresolved: 0, alternate: 0, offGauge: 0 };
  for (const step of steps) {
    if (step.proof === 'attributed') counts.attributed++;
    else counts.unresolved++;
    if (step.hardware === 'alternate-part') counts.alternate++;
    if (step.gauge.state === 'off-gauge') counts.offGauge++;
  }
  return counts;
}
