const test = require('node:test');
const assert = require('node:assert/strict');
const { requiresAnnualGoals } = require('../../shared/annualGoalRequirement.cjs');
const { normalizeAction } = require('../src/utils/annualManagementAction');
const { project } = require('../src/utils/annualManagementWorkflow');
const { managementTargets, planCoverageIssues } = require('../src/utils/annualManagementEvidence');

test('年度目标仅对轻享与365会员选填，具体服务包优先于继承权益与历史标签', () => {
  for (const profile of [{ servicePackage: '轻享健康计划', membershipTier: 'annual' }, { servicePackage: '365健康会员' },
    { membershipTier: 'consumer365' }, { memberType: '轻享会员' }]) assert.equal(requiresAnnualGoals(profile), false);
  for (const profile of [null, {}, { membershipTier: 'annual' }, { servicePackage: '健康重塑计划', membershipTier: 'consumer365' },
    { servicePackage: '未知服务包', memberType: '轻享会员' }, { servicePackage: '365会员专享就医协助自选服务包' }]) {
    assert.equal(requiresAnnualGoals(profile), true);
  }
});

test('免填会员可保存无目标的管理方向，仍校验执行安排', () => {
  const input = { direction: 'checkup_completion', directionTimings: { checkup_completion: { mode: 'pending' } } };
  assert.equal(normalizeAction(input, undefined, false).goal, '');
  assert.throws(() => normalizeAction(input), /管理目标/);
  assert.throws(() => normalizeAction({ ...input, goal: '字'.repeat(241) }, undefined, false), /管理目标/);
  const evidence = [{ id: 'e1', content: { direction: 'nutrition_assessment', problem: '测试' } }];
  assert.deepEqual(managementTargets(evidence, true, false), []);
  assert.deepEqual([...planCoverageIssues({ nutrition_assessment: { enabled: true } }, evidence, false)], []);
  assert.ok([...planCoverageIssues({}, evidence, false)].length);
});

test('年度方案已确认且无目标时，免填会员进入执行，其他试点会员仍需补目标', () => {
  const patient = { _id: 'p1', servicePackage: '轻享健康计划' };
  const plan = { patientId: 'p1', year: 2026, flowVersion: 2, confirmedAt: new Date() };
  const flow = project(patient, 2026, [plan], []);
  assert.equal(flow.step, 'execution');
  assert.equal(flow.steps.some(step => step.key === 'goals'), false);
  assert.ok(project({ _id: 'p1' }, 2026, [plan], []).steps.some(step => step.key === 'goals'));
});
