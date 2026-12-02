const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const crypto = require('node:crypto');
const realName = require('../src/utils/realName');
const source = fs.readFileSync(require.resolve('../src/routes/auth'), 'utf8');

function fixture(initialName) {
  const pending = new Map();
  const users = [];
  const sessions = [];
  let validCode = '123456';
  const router = { post(path, ...handlers) { this[path] = handlers.at(-1); }, get() {} };
  const user = data => ({ ...data, _id: 'id', toObject() { return { phone: this.phone, name: this.name }; }, async save() {} });
  if (initialName !== undefined) users.push(user({ name: initialName, phone: '13900000001' }));
  const models = {
    User: { async findOne(q) { return users.find(u => q.phone && u.phone === q.phone); },
      async create(data) { assert.ok(realName(data.name)); const u = user(data); users.push(u); return u; },
      async findById() { return users[0]; }, async updateOne() { return { matchedCount: 1 }; } },
    LoginSession: { async create(session) { sessions.push(session); } },
    VerificationCode: { async findOneAndDelete(q) { if (q.code !== validCode) return null; validCode = ''; return {}; } },
    PendingRegistration: { async create(record) { pending.set(record._id, record); },
      findOneAndDelete(q) { const record = pending.get(q._id);
        if (!record || record.expiresAt <= q.expiresAt.$gt) return { lean: async () => null };
        pending.delete(q._id); return { lean: async () => record }; } }
  };
  const noop = async () => {};
  const deps = { express: { Router: () => router }, crypto, jsonwebtoken: { sign: () => 'full-session' }, realName,
    jiayihuiTenant: { jiayihuiTenantId: async () => 'tenant' },
    healthPlannerAssignment: { ensureAssignedHealthPlanner: noop }, invitationBinding: { bindInvitationAtLogin: noop },
    childQuestionnaireAutoPush: { ensureChildQuestionnairePush: noop },
    loginOrigin: { normalizeOrigin: () => undefined, describeEntry: () => '', loginIP: () => '', phoneModel: () => '' }, ...models };
  const context = { require: key => deps[key.split('/').pop()] || {}, module: { exports: {} }, console, Date, process: { env: {} } };
  vm.runInNewContext(source,context);
  const request = (body, path='/auth/login', header='') => ({ method:'POST', path, headers:{authorization:header}, get(){return header;}, body });
  const response = () => ({ statusCode:200, set(){return this;}, status(code){this.statusCode=code;return this;}, json(data){this.body=data;return this;} });
  async function verify(code='123456') { const res=response();await router['/login'](request({phone:'13900000001',code}),res);return res; }
  async function exchange(body,path='/auth/complete-registration',header='') {
    const res=response();const req=request(body,path,header);let next=false;
    await router.registrationReceipt(req,res,()=>{next=true;});return {res,next,req};
  }
  return {users,pending,sessions,verify,exchange};
}
test('phone verification or abandoned/invalid name creates no customer or login session',async()=>{
  const f=fixture();assert.equal((await f.verify('wrong')).statusCode,400);
  const challenge=(await f.verify()).body.data;assert.ok(challenge.requiresRealName);assert.equal(f.users.length,0);
  for(const name of ['', '  ', '用户', ' 微信用户 ']) assert.equal((await f.exchange({receipt:challenge.token,name})).res.statusCode,400);
  assert.equal(f.pending.size,1);assert.equal(f.sessions.length,0);assert.equal(f.users.length,0);
  const [a,b]=await Promise.all([1,2].map(()=>f.exchange({receipt:challenge.token,name:' 王芳 '})));
  assert.deepEqual([a.res.statusCode,b.res.statusCode].sort(),[200,401]);assert.equal(f.users.length,1);assert.equal(f.users[0].name,'王芳');assert.equal(f.users[0].registrationTaskStatus,'pending');assert.equal(f.sessions.length,1);
});
test('named customer logs in directly and legacy placeholder is completed on original account',async()=>{
  const named=fixture('张华');assert.equal((await named.verify()).body.data.token,'full-session');assert.equal(named.pending.size,0);
  const f=fixture('微信用户');const token=(await f.verify()).body.data.token;
  assert.equal(f.sessions.length,0);assert.equal(f.users.length,1);
  const {res}=await f.exchange({receipt:token,name:'张华'});assert.equal(res.body.data.isNew,false);assert.equal(f.users.length,1);assert.equal(f.users[0].name,'张华');assert.equal(f.users[0].registrationTaskStatus,undefined);
});
test('legacy onboarding exchanges a receipt only after name is supplied and unrelated private routes are denied',async()=>{
  const f=fixture();const token=(await f.verify()).body.data.token;const auth='Bearer '+token;
  assert.equal((await f.exchange({},'/user/orders',auth)).res.statusCode,403);
  assert.equal((await f.exchange({name:''},'/user/onboarding',auth)).res.statusCode,400);assert.equal(f.users.length,0);
  const {req,res,next}=await f.exchange({name:'李华'},'/user/onboarding',auth);
  assert.ok(next);assert.equal(req.headers.authorization,'Bearer full-session');res.json({success:true,data:{}});assert.equal(res.body.data.token,'full-session');
});
test('expired verification cannot register a customer',async()=>{
  const f=fixture();const token=(await f.verify()).body.data.token;[...f.pending.values()][0].expiresAt=new Date(0);
  assert.equal((await f.exchange({receipt:token,name:'李华'})).res.statusCode,401);assert.equal(f.users.length,0);
});
