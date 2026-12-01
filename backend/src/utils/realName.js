function realName(value) {
  const name = typeof value === 'string' ? value.trim() : '';
  return ['用户', '微信用户'].includes(name) ? '' : name;
}

module.exports = realName;
