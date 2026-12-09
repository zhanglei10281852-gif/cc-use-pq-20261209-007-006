import { decodeCapture } from '../acquisition/protocol.js';
import { createCatalog } from '../images/catalog.js';
import { countFindings, evaluateStep } from './steps.js';
import { assessSwap, swapProfiles } from './swap.js';

const checkpoints = Object.freeze([
  { name: 'warmup', input: 12 },
  { name: 'reload', input: -7 },
  { name: 'return', input: 24 },
]);

function assessStep(step, expected, catalog) {
  const matchesSchedule = step.name === expected?.name && step.input === expected.input;
  return evaluateStep(step, catalog, matchesSchedule ? [] : ['unexpected-bench-step']);
}

function sessionState(capture, parsed, steps) {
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
  if (steps.length !== checkpoints.length || steps.some(step => step.issues.includes('unexpected-bench-step'))) {
    return { state: 'invalid', reason: 'sealed schedule differs from the maintenance procedure' };
  }
  return { state: 'sealed', reason: null };
}

function disposition(session, steps, counts) {
  if (session.state === 'invalid') return 'evidence-invalid';
  if (session.state === 'partial') return 'repeat-capture';
  if (counts.unresolved) return 'verify-attribution';
  if (counts.alternate || counts.offGauge) return 'service-required';
  if (steps.length === checkpoints.length) return 'reference-confirmed';
  return 'repeat-capture';
}

export function assess(capture) {
  if (swapProfiles.includes(capture.profile)) return assessSwap(capture);
  const catalog = createCatalog(capture.images);
  const wire = decodeCapture(capture.stdout);
  const steps = wire.steps.map((step, index) => assessStep(step, checkpoints[index], catalog));
  const session = sessionState(capture, wire, steps);
  const counts = countFindings(steps);
  return {
    schema: 1,
    profile: capture.profile,
    startedAt: capture.startedAt,
    session,
    disposition: disposition(session, steps, counts),
    observedSteps: steps.length,
    scheduledSteps: checkpoints.length,
    counts,
    steps,
  };
}
