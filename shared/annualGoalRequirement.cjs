const exemptNames = new Set(['轻享健康计划', '轻享会员', '轻享健康会员', 'jygj_light', '365会员', '365健康会员', 'consumer365']);

function requiresAnnualGoals(patient) {
  const servicePackage = String(patient?.servicePackage || '').trim();
  if (servicePackage) return !exemptNames.has(servicePackage);
  const tier = patient?.membershipTier;
  const memberType = String(patient?.memberType || '').trim();
  if (tier === 'enterprise' || tier === 'therapy') return true;
  if (tier === 'annual') return !['轻享会员', '轻享健康会员', '轻享健康计划', 'jygj_light'].includes(memberType);
  if (memberType && exemptNames.has(memberType)) return false;
  return tier !== 'consumer365';
}

module.exports = { requiresAnnualGoals };
