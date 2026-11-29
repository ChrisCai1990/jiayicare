const { questions } = require('./serviceNeeds');
const [free, , limited] = questions.find(q => q.key === 'payment').options;
const guidance = {
  registration: '可以先从医院官方公众号或小程序的「预约挂号」进入，查看院区、科室和出诊时间。您打算去哪家医院？',
  doctor: '可以先看医院官方医生简介中的专业方向，再和您这次就诊的目的核对。您已经有想了解的科室或医生了吗？',
};
function opening(answers) {
  const preference = answers.payment === free ? '，希望先了解公益指导' : answers.payment === limited ? '，也希望控制费用' : '';
  return '收到您的问卷了。您提到“' + answers.goal + '”' + preference + '。这是您现在最希望先解决的事吗？也可以直接告诉我，哪一点需要调整。';
}
function respond(text, state, answers) {
  const input = text.trim().replace(/[。！!，,]+$/,'');
  if (input === '人工跟进') return {step:'human',text:'好的，您可以把最想补充的情况写在这里，负责跟进的规划师会看到。'};
  if (state === 'human') return null;
  if (/^(公益指导|先了解公益指导|我想了解公益指导)$/.test(input)) return {step:'public',text:'好的，先从公益指导开始。您更想了解医院怎么挂号，还是怎么选择医生？'};
  if (state === 'preference' && /^(?:是的?|愿意|可以|好)$/.test(input)) return {step:'public',text:'好的，您想先了解挂号流程，还是选择医生的方法？'};
  if (state === 'public' && /挂号|预约/.test(input)) return {step:'detail',text:guidance.registration};
  if (state === 'public' && /选医|选择医生|找医生/.test(input)) return {step:'detail',text:guidance.doctor};
  if (input === '服务费用') return {step:'detail',text:'按次协助约 300–2000 元，具体以商城产品为准。您想先了解哪项协助的内容？'};
  if (state !== 'confirm') return null;
  if (/^(是的?|对的?|没错|确认|嗯|对，就是这个|是这样的)$/.test(input)) {
    if (answers.payment === limited) return {step:'preference',text:'您提到希望控制费用。您愿意先了解公益指导吗？也可以说说希望有人协助哪一步。'};
    if (answers.payment === free) return {step:'public',text:'明白了。我们先从能自己办理的部分开始。您更想先了解挂号流程，还是选医生的方法？'};
    return {step:'detail',text:'明白了。在这件事上，您现在卡在哪一步？告诉我最费心的一点就好。'};
  }
  if (/^(不是|不对|不完全是)$/.test(input)) return {step:'clarify',text:'谢谢您纠正。您现在最想解决的具体问题是什么？'};
  return null;
}
module.exports={opening,respond};
