import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { captureBench } from '../acquisition/capture.js';
import { sealCase } from '../archive/vault.js';
import { main } from '../bin/pulse-bench.js';
import { assess } from '../review/assessment.js';
import { determinePhases, establishRecovery, STIMULUS_LIMIT } from '../review/swap.js';

async function directoryFor(context) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'bench-swap-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

async function request(...args) {
  let output = '';
  await main(args, value => { output += value; });
  return JSON.parse(output);
}

function probe(step) {
  return step.observations.find(entry => entry.role === 'probe');
}

function attributedStep(name, image, measured, input = 12) {
  return {
    name,
    input,
    proof: 'attributed',
    hardware: image === 'reference.so' ? 'reference-part' : 'alternate-part',
    gauge: {
      expected: 3 * input,
      sampled: measured,
      difference: measured - 3 * input,
      state: measured === 3 * input ? 'matches-gauge' : 'off-gauge',
    },
    observations: [
      { role: 'reference', state: 'attributed', image: 'pulse-bench', buildId: 'g'.repeat(40), sha256: 'g'.repeat(64) },
      { role: 'probe', state: 'attributed', image, buildId: image === 'reference.so' ? 'a'.repeat(40) : 'c'.repeat(40), sha256: image === 'reference.so' ? 'a'.repeat(64) : 'c'.repeat(64) },
    ],
    issues: [],
  };
}

function duplicatedReturnBlocks(capture, sourceName, copies) {
  const text = capture.stdout.toString('utf8');
  const start = text.indexOf('BEGIN ' + sourceName + ' ');
  assert.notEqual(start, -1);
  const end = text.indexOf('\n', text.indexOf('END ' + sourceName + ' ')) + 1;
  const block = text.slice(start, end);
  const firstNew = Number(sourceName.split('-')[1]) + 1;
  let extra = '';
  for (let n = firstNew; n < firstNew + copies; n++) {
    extra += block.replaceAll(sourceName, 'return-' + n);
  }
  return { ...capture, stdout: Buffer.from(text.slice(0, end) + extra + text.slice(end)) };
}

test('swap trial recovers the reference before attributing the deviation to the candidate', async () => {
  const capture = await captureBench('swap');
  const report = assess(capture);
  assert.equal(report.session.state, 'sealed');
  assert.equal(report.disposition, 'candidate-deviation');
  assert.deepEqual(report.steps.map(step => step.name),
    ['baseline', 'candidate', 'return-1', 'return-2', 'return-3', 'return-4']);
  assert.equal(report.stimuli.used, 6);
  assert.ok(report.stimuli.used <= STIMULUS_LIMIT);
  assert.equal(report.stimuli.limit, STIMULUS_LIMIT);
  const [, candidate, firstReturn] = report.steps;
  assert.equal(candidate.hardware, 'alternate-part');
  assert.equal(candidate.gauge.sampled, 40);
  assert.equal(firstReturn.gauge.sampled, 42);
  assert.equal(firstReturn.gauge.state, 'off-gauge');
  assert.equal(report.recovery.state, 'recovered');
  assert.equal(report.recovery.stableStep, 'return-3');
  assert.equal(report.recovery.confirmedBy, 'return-4');
  const [row] = report.comparison.rows;
  assert.equal(row.input, 12);
  assert.equal(row.reference.step, 'baseline');
  assert.equal(row.reference.probe.image, 'reference.so');
  assert.equal(row.candidate.step, 'candidate');
  assert.equal(row.candidate.probe.image, 'offset.so');
  assert.equal(row.return.step, 'return-3');
  assert.equal(row.return.confirmedBy, 'return-4');
  assert.equal(row.difference, 4);
  assert.notEqual(row.candidate.probe.sha256, row.reference.probe.sha256);
  assert.equal(row.return.probe.sha256, row.reference.probe.sha256);
  assert.equal(row.return.probe.buildId, probe(report.steps[0]).buildId);
});

test('the first return reading is never treated as recovery on its own', async () => {
  const capture = await captureBench('swap');
  const report = assess(capture);
  assert.notEqual(report.recovery.stableStep, 'return-1');
  assert.notEqual(report.recovery.stableStep, 'return-2');
  assert.equal(report.steps[2].gauge.sampled, 42);
  assert.equal(report.steps[3].gauge.sampled, 39);
  assert.equal(report.comparison.rows[0].return.measured, 36);
});

test('persistent post-swap instability exhausts the budget and cannot pass', async () => {
  const capture = await captureBench('swap-unstable');
  const report = assess(capture);
  assert.equal(report.session.state, 'sealed');
  assert.equal(report.steps.length, 12);
  assert.equal(report.stimuli.used, 12);
  assert.equal(report.stimuli.remaining, 0);
  assert.equal(report.disposition, 'insufficient-evidence');
  assert.equal(report.recovery.state, 'not-stabilized');
  assert.equal(report.comparison.state, 'not-comparable');
  assert.match(report.conclusion.reason, /did not stabilize/);
  assert.equal(report.phases.pattern, 'reference-candidate-reference');
});

test('an interrupted swap names the interruption and keeps the sealed attribution checkable', async context => {
  const directory = await directoryFor(context);
  const capture = await captureBench('swap-interrupted');
  const report = assess(capture);
  assert.equal(report.session.state, 'partial');
  assert.equal(report.disposition, 'insufficient-evidence');
  assert.match(report.conclusion.reason, /interrupted/);
  assert.deepEqual(report.steps.map(step => step.name), ['baseline']);
  assert.equal(report.steps[0].proof, 'attributed');
  assert.equal(probe(report.steps[0]).image, 'reference.so');
  await sealCase(directory, 'cut-swap', capture);
  const windows = await request('windows', directory, 'cut-swap', 'probe');
  assert.equal(windows.windows.length, 1);
  assert.equal(windows.windows[0].state, 'available');
  assert.equal(windows.windows[0].identity.name, 'reference.so');
  const reviewed = await request('review', directory, 'cut-swap');
  assert.equal(reviewed.assessment.disposition, 'insufficient-evidence');
});

test('exceeding the stimulus budget fails the trial even with correct values', async () => {
  const capture = await captureBench('swap');
  const padded = duplicatedReturnBlocks(capture, 'return-4', 9);
  const report = assess(padded);
  assert.equal(report.session.state, 'sealed');
  assert.equal(report.stimuli.used, 15);
  assert.equal(report.recovery.state, 'recovered');
  assert.equal(report.comparison.state, 'comparable');
  assert.equal(report.comparison.rows[0].difference, 4);
  assert.equal(report.disposition, 'budget-exceeded');
  assert.match(report.conclusion.reason, /exceed the 12-stimulus trial budget/);
});

test('phase grouping follows the recorded probe identities rather than the step labels', () => {
  const baseline = attributedStep('baseline', 'reference.so', 36);
  const candidate = attributedStep('candidate', 'offset.so', 40);
  const backAgain = attributedStep('return-1', 'reference.so', 36);
  const valid = determinePhases([baseline, candidate, backAgain]);
  assert.equal(valid.pattern, 'reference-candidate-reference');
  assert.equal(valid.return.probe.sha256, valid.baseline.probe.sha256);
  const noSwap = determinePhases([baseline, attributedStep('candidate', 'reference.so', 36), backAgain]);
  assert.equal(noSwap.pattern, 'no-swap');
  assert.match(noSwap.issue, /no swap observed/);
  const notRestored = determinePhases([baseline, candidate, attributedStep('return-1', 'offset.so', 40)]);
  assert.equal(notRestored.pattern, 'not-restored');
  assert.match(notRestored.issue, /return-1 loaded offset.so/);
  const unattributed = { ...attributedStep('return-1', 'reference.so', 36), proof: 'unresolved' };
  const unresolved = determinePhases([baseline, candidate, unattributed]);
  assert.equal(unresolved.pattern, 'unresolved');
  assert.match(unresolved.issue, /return-1/);
});

test('a reference that stabilizes away from the baseline is fixture drift, not recovery', () => {
  const steps = [
    attributedStep('baseline', 'reference.so', 36),
    attributedStep('candidate', 'offset.so', 40),
    attributedStep('return-1', 'reference.so', 42),
    attributedStep('return-2', 'reference.so', 42),
  ];
  const phases = determinePhases(steps);
  const recovery = establishRecovery(steps, phases);
  assert.equal(recovery.state, 'stabilized-off-baseline');
  assert.match(recovery.detail, /fixture drift/);
});

test('independent swap trials reach the same conclusion with fresh process identities', async () => {
  const [one, two] = await Promise.all([captureBench('swap'), captureBench('swap')]);
  const [first, second] = [one, two].map(assess);
  assert.notEqual(one.exit.pid, two.exit.pid);
  assert.equal(first.disposition, 'candidate-deviation');
  assert.equal(second.disposition, 'candidate-deviation');
  assert.deepEqual(first.comparison.rows, second.comparison.rows);
  assert.deepEqual(first.recovery, second.recovery);
});

test('review, windows and audit handle repeated swap trials in one cabinet', async context => {
  const directory = await directoryFor(context);
  await sealCase(directory, 'swap-pass', await captureBench('swap'));
  await sealCase(directory, 'swap-drift', await captureBench('swap-unstable'));
  await sealCase(directory, 'clean', await captureBench('reference'));
  const sealed = await request('review', directory, 'swap-pass');
  assert.equal(sealed.assessment.disposition, 'candidate-deviation');
  const again = await request('review', directory, 'swap-pass');
  assert.deepEqual(again, sealed);
  const windows = await request('windows', directory, 'swap-pass', 'probe');
  assert.deepEqual(windows.windows.map(item => item.identity.name),
    ['reference.so', 'offset.so', 'reference.so', 'reference.so', 'reference.so', 'reference.so']);
  const prints = new Set(windows.windows.map(item => item.window.fingerprint));
  assert.equal(prints.size, 2);
  const audit = await request('audit', directory);
  assert.deepEqual(audit.totals, { verified: 3, flagged: 0, service: 1, repeat: 1, clear: 1 });
});
