import { decodeCapture } from '../acquisition/protocol.js';
import { createCatalog } from '../images/catalog.js';
import { countFindings, evaluateStep } from './steps.js';

export const swapProfiles = Object.freeze(['swap', 'swap-unstable', 'swap-interrupted']);
export const STIMULUS_LIMIT = 12;

const SWAP_INPUT = 12;

function expectedName(index) {
  if (index === 0) return 'baseline';
  if (index === 1) return 'candidate';
  return 'return-' + (index - 1);
}

function matchesSchedule(steps) {
  return steps.length >= 3 &&
    steps.every((step, index) => step.name === expectedName(index) && step.input === SWAP_INPUT);
}

function swapSession(capture, parsed, steps) {
  const exit = capture.exit;
  if (parsed.integrity === 'invalid') {
    return { state: 'invalid', reason: parsed.issue };
  }
  if (parsed.pid !== null && parsed.pid !== exit.pid) {
    return { state: 'invalid', reason: 'bench PID differs from the supervised process' };
  }
  if (exit.issue) return { state: 'partial', reason: exit.issue };
  if (exit.signal) return { state: 'partial', reason: 'process signal: ' + exit.signal };
  if (exit.code !== 0) return { state: 'partial', reason: 'process exit: ' + exit.code };
  if (!parsed.ended) return { state: 'partial', reason: parsed.issue };
  if (!matchesSchedule(steps)) {
    return { state: 'invalid', reason: 'sealed schedule differs from the swap procedure' };
  }
  return { state: 'sealed', reason: null };
}

function probeIdentity(step) {
  if (step.proof !== 'attributed') return null;
  const mark = step.observations.find(entry => entry.role === 'probe');
  return { image: mark.image, buildId: mark.buildId, sha256: mark.sha256 };
}

function sameProbe(left, right) {
  return left !== null && right !== null && left.sha256 === right.sha256;
}

/* The three phases are decided by the recorded probe identities, not by the
   step labels: one reference segment, one candidate segment, then segments
   whose probe build matches the reference again. */
export function determinePhases(steps) {
  const [baselineStep, candidateStep, ...returnSteps] = steps;
  const phases = {
    baseline: { steps: [], probe: null },
    candidate: { steps: [], probe: null },
    return: { steps: [], probe: null },
    pattern: 'unresolved',
    issue: null,
  };
  if (baselineStep) {
    phases.baseline = { steps: [baselineStep.name], probe: probeIdentity(baselineStep) };
  }
  if (candidateStep) {
    phases.candidate = { steps: [candidateStep.name], probe: probeIdentity(candidateStep) };
  }
  phases.return.steps = returnSteps.map(step => step.name);
  if (!baselineStep || !candidateStep || !returnSteps.length) {
    phases.issue = 'sealed evidence lacks the reference, candidate or return phase';
    return phases;
  }
  const unresolved = steps.find(step => step.proof !== 'attributed');
  if (unresolved) {
    phases.issue = 'attribution unresolved in step ' + unresolved.name;
    return phases;
  }
  const baselineProbe = phases.baseline.probe;
  const restored = returnSteps.every(step => sameProbe(probeIdentity(step), baselineProbe));
  if (restored) phases.return.probe = baselineProbe;
  if (sameProbe(phases.candidate.probe, baselineProbe)) {
    phases.pattern = 'no-swap';
    phases.issue = 'candidate phase loaded the same build as the reference part; no swap observed';
  } else if (!restored) {
    const stray = returnSteps.find(step => !sameProbe(probeIdentity(step), baselineProbe));
    phases.pattern = 'not-restored';
    phases.issue = 'reference part not restored: step ' + stray.name +
      ' loaded ' + probeIdentity(stray).image;
  } else {
    phases.pattern = 'reference-candidate-reference';
  }
  return phases;
}

/* Recovery needs two consecutive return readings that agree with each other
   and with the pre-swap baseline; the first return reading alone is never
   treated as recovery. */
export function establishRecovery(steps, phases) {
  const pending = (state, detail) => ({ state, stableStep: null, confirmedBy: null, detail });
  if (phases.pattern !== 'reference-candidate-reference') {
    return pending('not-applicable', phases.issue);
  }
  const [baselineStep, , ...returnSteps] = steps;
  for (let index = 1; index < returnSteps.length; index++) {
    const previous = returnSteps[index - 1];
    const current = returnSteps[index];
    if (current.input !== previous.input || current.gauge.sampled !== previous.gauge.sampled) {
      continue;
    }
    if (current.gauge.sampled === baselineStep.gauge.sampled) {
      return { state: 'recovered', stableStep: previous.name, confirmedBy: current.name, detail: null };
    }
    return pending('stabilized-off-baseline',
      'reference stabilized at ' + current.gauge.sampled + ' in step ' + previous.name +
      ' but the baseline measured ' + baselineStep.gauge.sampled +
      '; fixture drift, not a candidate deviation');
  }
  return pending('not-stabilized',
    'reference did not stabilize within ' + returnSteps.length + ' return measurements');
}

function segment(step, probe) {
  return {
    step: step.name,
    input: step.input,
    expected: step.gauge.expected,
    measured: step.gauge.sampled,
    probe: { image: probe.image, buildId: probe.buildId, sha256: probe.sha256 },
  };
}

export function comparePhases(steps, phases, recovery) {
  if (recovery.state !== 'recovered') return { state: 'not-comparable', rows: [] };
  const [baselineStep, candidateStep] = steps;
  const stable = steps.find(step => step.name === recovery.stableStep);
  const row = {
    input: baselineStep.input,
    reference: segment(baselineStep, phases.baseline.probe),
    candidate: segment(candidateStep, phases.candidate.probe),
    return: { ...segment(stable, phases.return.probe), confirmedBy: recovery.confirmedBy },
    difference: candidateStep.gauge.sampled - baselineStep.gauge.sampled,
  };
  return { state: 'comparable', rows: [row] };
}

function conclude(session, stimuli, steps, phases, recovery, comparison) {
  if (session.state === 'invalid') return { state: 'evidence-invalid', reason: session.reason };
  if (session.state === 'partial') {
    return { state: 'insufficient-evidence',
      reason: 'capture interrupted before the swap trial sealed: ' + session.reason };
  }
  if (stimuli.used > stimuli.limit) {
    return { state: 'budget-exceeded',
      reason: 'probe stimuli ' + stimuli.used + ' exceed the ' + stimuli.limit +
        '-stimulus trial budget' };
  }
  if (phases.pattern !== 'reference-candidate-reference') {
    return { state: 'insufficient-evidence', reason: phases.issue };
  }
  if (steps[0].gauge.state !== 'matches-gauge') {
    return { state: 'insufficient-evidence',
      reason: 'baseline reference measurement was off-gauge before the swap' };
  }
  if (recovery.state !== 'recovered') {
    return { state: 'insufficient-evidence', reason: recovery.detail };
  }
  const [row] = comparison.rows;
  const recovered = 'reference recovered in ' + recovery.stableStep +
    ' (confirmed by ' + recovery.confirmedBy + ')';
  if (row.difference !== 0) {
    return { state: 'candidate-deviation',
      reason: 'candidate part deviates by ' + row.difference + ' at input ' + row.input +
        '; ' + recovered };
  }
  return { state: 'parts-agree',
    reason: 'candidate matches the reference at input ' + row.input + '; ' + recovered };
}

export function assessSwap(capture) {
  const catalog = createCatalog(capture.images);
  const wire = decodeCapture(capture.stdout);
  const steps = wire.steps.map(step => evaluateStep(step, catalog));
  const session = swapSession(capture, wire, steps);
  const used = steps.reduce((total, step) =>
    total + step.observations.filter(mark => mark.role === 'probe').length, 0);
  const stimuli = { used, limit: STIMULUS_LIMIT, remaining: STIMULUS_LIMIT - used };
  const phases = determinePhases(steps);
  const recovery = establishRecovery(steps, phases);
  const comparison = comparePhases(steps, phases, recovery);
  const conclusion = conclude(session, stimuli, steps, phases, recovery, comparison);
  return {
    schema: 1,
    profile: capture.profile,
    startedAt: capture.startedAt,
    session,
    disposition: conclusion.state,
    observedSteps: steps.length,
    stimuli,
    counts: countFindings(steps),
    steps,
    phases,
    recovery,
    comparison,
    conclusion,
  };
}
