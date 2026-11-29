const test = require('node:test');
const assert = require('node:assert/strict');
const {opening,respond} = require('../src/utils/serviceNeedsDialogue');
const {questions}=require('../src/utils/serviceNeeds');
const [free,paid,limited]=questions.find(q=>q.key==='payment').options;
test('开场只确认目标，确认公益需要后按具体问题给指引',()=>{
  const answers={goal:'安排就医或复查',payment:free};
  assert.match(opening(answers),/安排就医或复查/);
  assert.doesNotMatch(opening(answers),/300|商城|公众号/);
  assert.equal(respond('不是','confirm',answers).step,'clarify');
  assert.equal(respond('是的','confirm',answers).step,'public');
  assert.match(respond('挂号','public',answers).text,/医院官方/);
  assert.match(respond('怎么选医生','public',answers).text,/专业方向/);
  assert.equal(respond('是','confirm',{...answers,payment:paid}).step,'detail');
  assert.equal(respond('是','confirm',{...answers,payment:limited}).step,'preference');
});
