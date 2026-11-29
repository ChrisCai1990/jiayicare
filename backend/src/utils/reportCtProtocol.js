const { confirmedRuleMatches } = require('./reportMatchContext');

function filterUnsupportedCtProtocol(item, matches) {
  const original = [item?.name, item?.sourceSection, item?.orderName].join(' ');
  if (item?.itemType !== 'imaging' || !/胸部.*CT|CT.*胸部/i.test(original)
    || /低剂量|LDCT/i.test(original)) return matches;
  // An ordinary chest CT does not establish that a low-dose CT protocol was used.
  // An explicit Admin mapping chooses the screening destination without
  // changing the protocol text on the original examination.
  const literal = value => String(value || '').normalize('NFKC').toLowerCase().replace(/\s+/g, '');
  return matches.filter(({ node }) => !/低剂量|LDCT/i.test(String(node?.id || ''))
    || node.aliases?.some(alias => literal(alias) === literal(item.name))
    || node.confirmedRules?.some(rule => confirmedRuleMatches(item, rule)));
}

module.exports = { filterUnsupportedCtProtocol };
