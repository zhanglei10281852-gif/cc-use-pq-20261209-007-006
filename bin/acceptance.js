import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { main } from './pulse-bench.js';

async function request(...args) {
  let output = '';
  await main(args, chunk => { output += chunk; });
  return JSON.parse(output);
}

const directory = await mkdtemp(path.join(os.tmpdir(), 'pulse-acceptance-'));
try {
  const clean = await request('capture', 'reference', directory, 'bench-1');
  assert.equal(clean.assessment.disposition, 'reference-confirmed');
  assert.deepEqual(clean.assessment.counts, { attributed: 3, unresolved: 0, alternate: 0, offGauge: 0 });
  const replaced = await request('capture', 'mixed', directory, 'bench-2');
  const reload = replaced.assessment.steps[1];
  assert.equal(replaced.assessment.disposition, 'service-required');
  assert.equal(reload.hardware, 'alternate-part');
  assert.equal(reload.gauge.difference, 4);
  const suspect = reload.observations.find(item => item.role === 'probe');
  assert.equal(suspect.image, 'offset.so');
  assert.match(suspect.buildId, /^[a-f0-9]{40}$/);
  const oldPart = replaced.assessment.steps[0].observations.find(item => item.role === 'probe');
  assert.notEqual(suspect.buildId, oldPart.buildId);
  assert.deepEqual(await request('review', directory, 'bench-2'), replaced);
  const interrupted = await request('capture', 'interrupted', directory, 'bench-3');
  assert.equal(interrupted.assessment.disposition, 'repeat-capture');
  assert.deepEqual(interrupted.assessment.steps.map(step => step.name), ['warmup']);
  const pair = await request('compare', directory, 'bench-1', 'bench-2');
  assert.equal(pair.result.state, 'change-observed');
  assert.equal(pair.rows[1].code.entryBytes, 'different');
  assert.equal(pair.rows[1].gauge.difference, 4);
  const swapped = await request('capture', 'swap', directory, 'bench-4');
  assert.equal(swapped.assessment.disposition, 'candidate-deviation');
  assert.equal(swapped.assessment.stimuli.used, 6);
  assert.equal(swapped.assessment.recovery.stableStep, 'return-3');
  assert.equal(swapped.assessment.recovery.confirmedBy, 'return-4');
  const [row] = swapped.assessment.comparison.rows;
  assert.equal(row.reference.step, 'baseline');
  assert.equal(row.reference.probe.image, 'reference.so');
  assert.equal(row.candidate.step, 'candidate');
  assert.equal(row.candidate.probe.image, 'offset.so');
  assert.equal(row.difference, 4);
  const drifting = await request('capture', 'swap-unstable', directory, 'bench-5');
  assert.equal(drifting.assessment.disposition, 'insufficient-evidence');
  assert.equal(drifting.assessment.stimuli.used, 12);
  assert.equal(drifting.assessment.recovery.state, 'not-stabilized');
  const cutSwap = await request('capture', 'swap-interrupted', directory, 'bench-6');
  assert.equal(cutSwap.assessment.disposition, 'insufficient-evidence');
  assert.match(cutSwap.assessment.conclusion.reason, /interrupted/);
  assert.deepEqual(cutSwap.assessment.steps.map(step => step.name), ['baseline']);
  const cabinet = await request('audit', directory);
  assert.deepEqual(cabinet.totals, { verified: 6, flagged: 0, service: 2, repeat: 3, clear: 1 });
  const retained = await request('evidence', directory, 'bench-3');
  assert.equal(retained.process.code, 70);
  assert.match(retained.stderr, /before sealing/);
  for (const result of [clean, replaced, interrupted, swapped, drifting, cutSwap]) {
    console.log(JSON.stringify({
      caseId: result.caseId,
      profile: result.assessment.profile,
      disposition: result.assessment.disposition,
      steps: result.assessment.steps.map(step => ({
        name: step.name,
        hardware: step.hardware,
        gauge: step.gauge.state,
      })),
    }));
  }
} finally {
  await rm(directory, { recursive: true, force: true });
}

