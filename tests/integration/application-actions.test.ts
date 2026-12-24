import test from 'node:test';
import assert from 'node:assert/strict';
import {packetControls, runControls} from '../../packages/contracts/src/application-actions.ts';

test('run and packet actions preserve independent scopes and block unresolved outcomes', () => {
  const review = {stale: false, approvedAt: null, queuedAt: null};
  const before = {state: 'would_submit', mode: 'on', tested: true, review};
  assert.equal(packetControls(before).approve, true);
  assert.equal(packetControls(before).approveAndQueue, true);
  for (const variant of [{mode: 'trial'}, {tested: false}]) {
    const options = packetControls({...before, ...variant});
    assert.equal(options.approve, true);
    assert.equal(options.approveAndQueue, false);
  }
  assert.equal(packetControls({...before, review: {...review, stale: true}}).approve, false);
  for (const state of ['confirmation_pending', 'outcome_unknown']) {
    assert.deepEqual(runControls({state, mode: 'on', resumeApproved: true}), {schedule: false, retry: false, remove: false});
    assert.equal(packetControls({...before, state}).approveAndQueue, false);
  }
  assert.equal(runControls({state: 'would_submit', mode: 'on', resumeApproved: true, packet: review}).retry, false);
  assert.equal(runControls({state: 'would_submit', mode: 'trial', resumeApproved: true, packet: {...review, stale: true}}).retry, true);
});
