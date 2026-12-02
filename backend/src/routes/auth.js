const express = require('express');
const jwt = require('jsonwebtoken');
const https = require('https');
const crypto = require('crypto');
const User = require('../models/User');
const { jiayihuiTenantId } = require('../utils/jiayihuiTenant');
const { loginIP, normalizeOrigin, describeEntry, phoneModel } = require('../utils/loginOrigin');
const LoginSession = require('../models/LoginSession');
const VerificationCode = require('../models/VerificationCode');
const { checkSmsRateLimit, recordSmsAttempt } = require('../utils/smsRateLimiter');
const { canAttempt, recordAttempt, consumeReviewEntry, validCredentials } = require('../utils/reviewExperience');
const { reviewAccessState } = require('../utils/reviewExperienceAccess');
const aliyunNumberAuth = require('../utils/aliyunNumberAuth');
const requireUser = require('../middleware/auth');
const PendingRegistration = require('../models/PendingRegistration');
const realName = require('../utils/realName');
const { ensureAssignedHealthPlanner } = require('../utils/healthPlannerAssignment');
const { ensureChildQuestionnairePush } = require('../utils/childQuestionnaireAutoPush');
const DEMO_PHONE = '13800138000';
const router = express.Router();

const receiptPrefix = 'registration.';
const receiptDigest = value => crypto.createHash('sha256').update(value).digest('hex');
const continuations = { phone: finishPhone, carrier: finishCarrier, web: finishWeb, mp: finishMp, mpPhone: finishMpPhone };
const pendingProfile = phone => ({ phone: phone || '', name: '', onboardingCompleted: false, requiresRealName: true });

async function needsName(req, res, user, method, proof, name) {
  if (realName(user?.name)) return false;
  if (!proof.phone && !user?.phone) {
    res.status(409).json({ success: false, code: 'PHONE_LOGIN_REQUIRED', message: '请使用手机号验证码或微信手机号授权，再填写真实姓名' });
    return true;
  }
  if (name) {
    if (user) {
      const saved = await User.updateOne({ _id: user._id, name: { $in: [user.name ?? null, null] }, isDeleted: { $ne: true } }, { $set: { name } });
      if (saved.matchedCount !== 1) {
        res.status(409).json({ success: false, message: '账号资料已更新，请重新登录' });
        return true;
      }
      user.name = name;
    }
    return false;
  }
  const token = receiptPrefix + crypto.randomBytes(32).toString('hex');
  await PendingRegistration.create({ _id: receiptDigest(token), ...proof, method,
    loginOrigin: normalizeOrigin(req.body?.loginOrigin), deviceInfo: { model: String(req.body?.deviceInfo?.model || '').slice(0,100) },
    expiresAt: new Date(Date.now() + 15 * 60 * 1000) });
  res.set('Cache-Control', 'no-store');
  res.json({ success: true, data: { requiresRealName: true, token, user: pendingProfile(proof.phone), isNew: !user } });
  return true;
}

function sendVerifiedLogin(req, res, result) {
  if (req.continueRegistration) return req.continueRegistration(result);
  return res.json(result);
}

// Older releases already submit the name through onboarding/profile. The provisional
// receipt can only read its empty profile or exchange a name; it is never a user JWT.
async function registrationReceipt(req, res, next) {
  const header = req.get('authorization') || '';
  const path = req.path;
  const complete = req.method === 'POST' && path === '/auth/complete-registration';
  const receipt = complete ? req.body?.receipt : header.slice(7);
  if (typeof receipt !== 'string' || !/^registration\.[0-9a-f]{64}$/.test(receipt)) {
    if (complete) return res.status(400).json({ success: false, message: '请重新验证手机号' });
    return next();
  }
  if (!complete && !header.startsWith('Bearer ')) return next();
  if (['/auth/send-code','/auth/login','/auth/one-click/login','/auth/one-click/status','/auth/wechat-mp/phone-login','/auth/review-experience/status','/auth/review-experience/enter','/auth/wechat','/auth/wechat-mp'].includes(path)) return next();
  const key = { _id: receiptDigest(receipt), expiresAt: { $gt: new Date() } };
  if (req.method === 'GET' && path === '/user/me') {
    const pending = await PendingRegistration.findOne(key).select('phone').lean();
    return pending ? res.json({ success: true, data: pendingProfile(pending.phone) }) : res.status(401).json({ success: false, message: '验证已过期，请重新登录' });
  }
  if (path === '/auth/session/activity' && req.method === 'POST') {
    if (req.body?.event === 'logout') await PendingRegistration.deleteOne(key);
    return res.json({ success: true });
  }
  const onboarding = req.method === 'POST' && path === '/user/onboarding';
  const profile = req.method === 'PUT' && path === '/user/me';
  if (!complete && !onboarding && !profile) return res.status(403).json({ success: false, message: '请先填写您的真实姓名' });
  const name = realName(req.body?.name);
  if (!name) return res.status(400).json({ success: false, message: '请填写您的真实姓名' });
  const pending = await PendingRegistration.findOneAndDelete(key).lean();
  if (!pending) return res.status(401).json({ success: false, message: '验证已过期，请重新登录' });
  req.body.loginOrigin = pending.loginOrigin;
  req.body.deviceInfo = pending.deviceInfo;
  if (!complete) req.continueRegistration = result => {
    const token = result.data.token;
    req.headers.authorization = 'Bearer ' + token;
    res.set('X-Auth-Token', token);
    const json = res.json.bind(res);
    res.json = body => {
      if (onboarding && body.success && body.data && !body.data.token) body.data.token = token;
      return json(body);
    };
    return next();
  };
  try {
    return await continuations[pending.method](req, res, pending, name);
  } catch (error) {
    if (error.code === 11000) return res.status(409).json({ success: false, message: '账号已更新，请重新验证手机号' });
    throw error;
  }
}

router.get('/review-experience/status', async (_req, res) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.json({ success: true, data: { enabled: (await reviewAccessState()).enabled } });
});

router.post('/review-experience/login', async (req, res) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  const config = await reviewAccessState();
  if (!config.enabled) return res.status(403).json({ success: false, message: '审核体验暂未开放' });
  const limit = canAttempt(req.ip);
  if (!limit.allowed) {
    res.set('Retry-After', String(limit.retryAfterSeconds));
    return res.status(429).json({ success: false, message: '尝试次数较多，请稍后再试' });
  }
  const { username, password } = req.body || {};
  if (String(username || '').length > 100 || typeof password !== 'string' || password.length > 256 || !validCredentials(config, username, password)) {
    recordAttempt(req.ip);
    return res.status(401).json({ success: false, message: '审核账号或密码错误' });
  }
  try {
    const user = await User.findOne({ _id: config.accountId, 'reviewExperience.enabled': true, isDeleted: false });
    if (!user?.tenantId) return res.status(503).json({ success: false, message: '审核账号暂不可用' });
    const sessionId = await beginLoginSession(req, user, 'review');
    const token = jwt.sign({ id: user._id, sessionId, persistent: true }, process.env.JWT_SECRET, { expiresIn: '1d' });
    return res.json({ success: true, data: { token, user: user.toObject(), isNew: false } });
  } catch (error) {
    console.error('[review-login]', error.name || 'unknown');
    return res.status(500).json({ success: false, message: '审核体验暂不可用' });
  }
});

router.post('/review-experience/enter', async (req, res) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  const config = await reviewAccessState();
  if (!config.enabled) return res.status(403).json({ success: false, message: '审核体验暂未开放' });
  const code = String(req.body?.code || '').trim();
  if (!code || code.length > 256) return res.status(400).json({ success: false, message: '微信身份获取失败，请重新进入小程序' });
  if (!process.env.WECHAT_MP_APPID || !process.env.WECHAT_MP_SECRET) {
    return res.status(503).json({ success: false, message: '小程序登录暂不可用' });
  }
  const limit = consumeReviewEntry(req.ip);
  if (!limit.allowed) {
    res.set('Retry-After', String(limit.retryAfterSeconds));
    return res.status(429).json({ success: false, message: '进入次数较多，请稍后再试' });
  }
  try {
    const sessionData = await httpsGet(`https://api.weixin.qq.com/sns/jscode2session?appid=${encodeURIComponent(process.env.WECHAT_MP_APPID)}&secret=${encodeURIComponent(process.env.WECHAT_MP_SECRET)}&js_code=${encodeURIComponent(code)}&grant_type=authorization_code`);
    if (!sessionData?.openid || sessionData.errcode) {
      return res.status(401).json({ success: false, message: '微信身份验证失败，请重试' });
    }
    const user = await User.findOne({ _id: config.accountId, 'reviewExperience.enabled': true, isDeleted: false });
    if (!user?.tenantId || user.phone || user.wechatMpOpenid || user.wechatOpenid) {
      return res.status(503).json({ success: false, message: '审核体验账号暂不可用' });
    }
    const sessionId = await beginLoginSession(req, user, 'review');
    const token = jwt.sign({ id: user._id, sessionId, persistent: true }, process.env.JWT_SECRET, { expiresIn: '1d' });
    return res.json({ success: true, data: { token, user: user.toObject(), isNew: false } });
  } catch (error) {
    console.error('[review-enter]', error.name || 'unknown');
    return res.status(500).json({ success: false, message: '审核体验暂不可用' });
  }
});

async function beginLoginSession(req, user, method) {
  const sessionId = crypto.randomUUID();
  const now = new Date();
  const device = req.body?.deviceInfo && typeof req.body.deviceInfo === 'object' ? req.body.deviceInfo : {};
  const origin = normalizeOrigin(req.body?.loginOrigin);
  await LoginSession.create({
    user: user._id, sessionId, method, loginAt: now, lastActivityAt: now,
    ip: loginIP(req),
    userAgent: /miniProgram/i.test(String(req.headers['user-agent'] || '')) ? 'miniProgram' : '',
    device: { loginOrigin: origin },

  });
  await User.updateOne({ _id: user._id }, [{ $set: {
    lastLoginAt: now, lastLoginMethod: method,
    loginCount: { $add: [{ $ifNull: ['$loginCount', 0] }, 1] },
    firstLoginDeviceModel: { $cond: [
      { $and: [{ $eq: [{ $ifNull: ['$loginCount', 0] }, 0] }, { $eq: [{ $ifNull: ['$lastLoginAt', null] }, null] }] },
      { $literal: phoneModel({ device, userAgent: String(req.headers['user-agent'] || '').slice(0, 500) }) }, '$firstLoginDeviceModel',
    ] },
    firstLoginChannel: { $cond: [
      { $and: [{ $eq: [{ $ifNull: ['$loginCount', 0] }, 0] }, { $eq: [{ $ifNull: ['$lastLoginAt', null] }, null] }] },
      describeEntry(origin?.firstEntry), '$firstLoginChannel',
    ] },
  } }]);
  return sessionId;
}

const { bindInvitationAtLogin } = require('../utils/invitationBinding');
router.post('/member-invite', requireUser, async (req, res) => {
  if (!/^[a-f0-9]{12}$/.test(String(req.body.inviteCode || ''))) return res.status(400).json({ message: '无效的邀请码' });
  await bindInvitationAtLogin(req.user, req.body.inviteCode);
  res.json({ success: true });
});


// 计算用户健康基金汇总（与 /user/me 保持一致）
async function computeHealthFund(user) {
  try {
    const { getCorporateFundAvailable, getPersonalFundAvailable, getVitalityFundAvailable } = require('../utils/healthFundPayment');
    const [enterpriseFund, personalFund, vitalityFund] = await Promise.all([
      getCorporateFundAvailable(user),
      getPersonalFundAvailable(user),
      getVitalityFundAvailable(user),
    ]);
    const totalBalance = user.healthFundBalance || 0;
    const personal = Math.min(personalFund, totalBalance);
    return {
      total:     totalBalance,
      corporate: Math.min(enterpriseFund, Math.max(0, totalBalance - personal - vitalityFund)),
      vitality: Math.min(vitalityFund, Math.max(0, totalBalance - personal)),
      personal,
    };
  } catch { return { total: 0, corporate: 0, vitality: 0, personal: 0 }; }
}

// 简单 https GET 工具（避免额外依赖）
function httpsGet(url) {
  return new Promise((resolve, reject) => {
    https.get(url, (res) => {
      let data = '';
      res.on('data', d => { data += d; });
      res.on('end', () => {
        try { resolve(JSON.parse(data)); } catch { resolve(data); }
      });
    }).on('error', reject);
  });
}

function httpsPostJson(url, body) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body || {});
    const request = https.request(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload),
      },
    }, (res) => {
      let data = '';
      res.on('data', d => { data += d; });
      res.on('end', () => {
        try { resolve(JSON.parse(data)); } catch { resolve(data); }
      });
    });
    request.on('error', reject);
    request.write(payload);
    request.end();
  });
}

let wechatMpAccessToken = '';
let wechatMpAccessTokenExpiresAt = 0;

async function getWechatMpAccessToken(appid, secret) {
  if (wechatMpAccessToken && Date.now() < wechatMpAccessTokenExpiresAt) return wechatMpAccessToken;
  const result = await httpsGet(`https://api.weixin.qq.com/cgi-bin/token?grant_type=client_credential&appid=${encodeURIComponent(appid)}&secret=${encodeURIComponent(secret)}`);
  if (!result?.access_token) throw new Error(`获取小程序接口凭证失败: ${result?.errmsg || result?.errcode || '未知错误'}`);
  wechatMpAccessToken = result.access_token;
  wechatMpAccessTokenExpiresAt = Date.now() + Math.max(60, Number(result.expires_in || 7200) - 300) * 1000;
  return wechatMpAccessToken;
}

// 阿里云短信发送
async function sendSmsAliyun(phone, code) {
  const Dysmsapi = require('@alicloud/dysmsapi20170525');
  const OpenApi  = require('@alicloud/openapi-client');

  const config = new OpenApi.Config({
    accessKeyId:     process.env.ALIYUN_SMS_KEY_ID,
    accessKeySecret: process.env.ALIYUN_SMS_KEY_SECRET,
    endpoint: 'dysmsapi.aliyuncs.com',
  });

  const client = new Dysmsapi.default(config);
  const request = new Dysmsapi.SendSmsRequest({
    phoneNumbers:  phone,
    signName:      process.env.ALIYUN_SMS_SIGN,
    templateCode:  process.env.ALIYUN_SMS_TEMPLATE,
    templateParam: JSON.stringify({ code }),
  });

  const result = await client.sendSms(request);
  if (result.body.code !== 'OK') {
    const error = new Error(`短信发送失败: ${result.body.message}`);
    error.smsProviderCode = result.body.code;
    throw error;
  }
}

// 判断是否启用真实短信（需配置4个环境变量）
function smsEnabled() {
  return !!(
    process.env.ALIYUN_SMS_KEY_ID &&
    process.env.ALIYUN_SMS_KEY_SECRET &&
    process.env.ALIYUN_SMS_SIGN &&
    process.env.ALIYUN_SMS_TEMPLATE
  );
}

// 发送验证码
router.post('/send-code', async (req, res) => {
  const { phone } = req.body;
  if (!phone || !/^1[3-9]\d{9}$/.test(phone)) {
    return res.status(400).json({ success: false, message: '请输入正确的手机号' });
  }

  // 演示账号始终用固定验证码
  if (phone === DEMO_PHONE) {
    return res.status(403).json({ success: false, message: '演示账号已停用，请使用本人真实身份登录' });
  }
  const rateLimit = checkSmsRateLimit(phone, req.ip);
  if (!rateLimit.allowed) {
    res.set('Retry-After', String(rateLimit.retryAfterSeconds));
    return res.status(429).json({ success: false, message: rateLimit.message });
  }
  // Count the attempt before contacting the provider so concurrent requests cannot bypass the limit.
  recordSmsAttempt(phone, req.ip);
  const isDemo = false;
  const code = String(Math.floor(100000 + Math.random() * 900000));

  // 持久化到 MongoDB（TTL 索引自动清理过期记录，服务重启不丢失）
  await VerificationCode.findOneAndUpdate(
    { phone },
    { code, expiresAt: new Date(Date.now() + 5 * 60 * 1000) },
    { upsert: true }
  );

  // 真实短信模式
  if (!isDemo && smsEnabled()) {
    try {
      await sendSmsAliyun(phone, code);
    } catch (err) {
      console.error('SMS error:', err.message);
      const providerMessage = String(err.message || '');
      const dailyLimit = /Permits:\s*10\b/i.test(providerMessage);
      if (dailyLimit || err.smsProviderCode === 'isv.BUSINESS_LIMIT_CONTROL') {
        return res.status(429).json({
          success: false,
          message: dailyLimit
            ? '该手机号短信验证码已达24小时发送上限，请稍后再试'
            : '验证码发送过于频繁，请稍后再试',
        });
      }
      return res.status(500).json({ success: false, message: '短信发送失败，请稍后重试' });
    }
    return res.json({ success: true, message: '验证码已发送至您的手机' });
  }

  if (process.env.NODE_ENV === 'production') {
    return res.status(503).json({ success: false, message: '短信服务暂不可用，请稍后重试' });
  }
  res.json({ success: true, message: '开发环境验证码已生成', code });
});

// 验证码登录 / 注册
router.post('/login', async (req, res) => {
  const { phone, code, wxLoginCode, inviteCode } = req.body;
  if (!phone || !code) {
    return res.status(400).json({ success: false, message: '手机号和验证码不能为空' });
  }

  // 验证码校验（从 MongoDB 读取，服务重启后依然有效）
  const stored = typeof code === 'string' && typeof phone === 'string' && await VerificationCode.findOneAndDelete({ phone, code, expiresAt: { $gt: new Date() } });
  if (!stored) {
    return res.status(400).json({ success: false, message: '验证码错误或已过期' });
  }


  // 查找用户（新手机号自动创建账号）
  if (phone === DEMO_PHONE) return res.status(403).json({ success: false, message: '演示账号已停用' });
  let openid;
  if (wxLoginCode && process.env.WECHAT_MP_APPID && process.env.WECHAT_MP_SECRET) {
    const sessionData = await httpsGet(`https://api.weixin.qq.com/sns/jscode2session?appid=${process.env.WECHAT_MP_APPID}&secret=${process.env.WECHAT_MP_SECRET}&js_code=${encodeURIComponent(wxLoginCode)}&grant_type=authorization_code`);
    if (!sessionData.errcode) openid = sessionData.openid;
  }
  return finishPhone(req, res, { phone, openid, inviteCode });
});

async function finishPhone(req, res, proof, name) {
  const { phone, openid, inviteCode } = proof;
  const jiayihuiId = await jiayihuiTenantId();
  let user = await User.findOne({ phone, tenantId: { $in: [jiayihuiId, null] } });
  if (user?.isDeleted) return res.status(403).json({ success: false, message: '该会员信息已停用，如需恢复请联系管理员' });
  let occupied;
  if (openid) {
    occupied = await User.findOne({ wechatMpOpenid: openid, tenantId: { $in: [jiayihuiId, null] } });
    if (occupied && user && occupied._id.equals(user._id)) occupied = null;
    if (occupied?.phone && occupied.phone !== DEMO_PHONE) return res.status(409).json({ success: false, message: '该微信已绑定其他手机号账户，请联系客服合并账户' });
  }
  if (await needsName(req, res, user, 'phone', proof, name)) return;
  const isNew = !user;
  if (isNew) user = await User.create({ registrationTaskStatus: 'pending', phone, name, tenantId: jiayihuiId });
  if (openid) {
    if (occupied) await User.updateOne({ _id: occupied._id }, { $unset: { wechatMpOpenid: 1 } });
    user = await User.findByIdAndUpdate(user._id, { wechatMpOpenid: openid }, { new: true });
  }

  if (!user.referralCode) {
    user.referralCode = crypto.randomBytes(6).toString('hex');
    await user.save();
  }
  await bindInvitationAtLogin(user, inviteCode);
  user = await User.findById(user._id);
  await ensureAssignedHealthPlanner(user).catch(error => {
    console.error('[health-planner-assignment] 登录时自动分配失败', error.message);
  });
  user = await User.findById(user._id);
  await ensureChildQuestionnairePush(user).catch(error => console.error('[child-questionnaire] 登录自动推送失败', error.message));
  const loginMethod = user.wechatMpOpenid ? 'phone_wechat' : 'phone';
  const sessionId = await beginLoginSession(req, user, loginMethod);
  user = await User.findById(user._id);
  const token = jwt.sign({ id: user._id, sessionId, persistent: true }, process.env.JWT_SECRET, {
    expiresIn: '10y',
  });

  const healthFund = await computeHealthFund(user);

  sendVerifiedLogin(req, res, {
    success: true,
    message: isNew ? '注册成功' : '登录成功',
    data: { token, user: { ...user.toObject(), healthFund }, isNew },
  });
}

router.get('/one-click/status', (_req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({ success: true, data: { enabled: aliyunNumberAuth.enabled() } });
});

// Android SDK token -> Aliyun GetMobile -> the same persistent account/session as SMS login.
// GetMobile is billable on success, so the feature stays closed until separately configured.
async function finishCarrier(req, res, proof, name) {
  const { phone, inviteCode } = proof;
  if (phone === DEMO_PHONE) return res.status(403).json({ success: false, message: '演示账号已停用' });
  let user = await User.findOne({ phone });
  if (user?.isDeleted) return res.status(403).json({ success: false, message: '该会员信息已停用，如需恢复请联系管理员' });
  const isNew = !user;
  if (await needsName(req, res, user, 'carrier', proof, name)) return;
  if (isNew) user = await User.create({ registrationTaskStatus: 'pending', phone, name, tenantId: await jiayihuiTenantId() });
  if (!user.referralCode) {
    user.referralCode = crypto.randomBytes(6).toString('hex');
    await user.save();
  }

  await bindInvitationAtLogin(user, inviteCode);
  user = await User.findById(user._id);
  await ensureAssignedHealthPlanner(user).catch(error => console.error('[health-planner-assignment] 一键登录自动分配失败', error.message));
  user = await User.findById(user._id);
  const sessionId = await beginLoginSession(req, user, 'phone_one_click');
  user = await User.findById(user._id);
  const token = jwt.sign({ id: user._id, sessionId, persistent: true }, process.env.JWT_SECRET, { expiresIn: '10y' });
  const healthFund = await computeHealthFund(user);
  return sendVerifiedLogin(req, res, { success: true, message: isNew ? '注册成功' : '登录成功', data: { token, user: { ...user.toObject(), healthFund }, isNew } });
}

router.post('/one-click/login', async (req, res) => {
  if (!aliyunNumberAuth.enabled()) return res.status(503).json({ success: false, message: '一键登录暂未开放，请使用短信验证码' });
  const accessToken = req.body?.accessToken;
  if (typeof accessToken !== 'string' || accessToken.length < 16 || accessToken.length > 8192 || /\s/.test(accessToken)) {
    return res.status(400).json({ success: false, message: '授权凭证无效，请重新授权' });
  }
  let phone;
  try {
    phone = await aliyunNumberAuth.getAuthorizedMobile(accessToken);
  } catch (error) {
    // Do not expose carrier token, credentials or provider response to logs/clients.
    console.warn('[one-click-login] carrier lookup failed:', error.code || error.name || 'unknown');
    if (error.message === 'NUMBER_AUTH_DAILY_LIMIT') {
      return res.status(429).json({ success: false, message: '今日一键登录额度已用完，请使用短信验证码' });
    }
    return res.status(400).json({ success: false, message: '一键登录未完成，请重试或使用短信验证码' });
  }
  try {
    return await finishCarrier(req, res, { phone, inviteCode: req.body?.inviteCode });
  } catch (error) {
    console.error('[one-click-login] account login failed:', error.name || 'unknown');
    return res.status(500).json({ success: false, message: '登录暂时失败，请使用短信验证码' });
  }
});

// 小程序前后台切换与心跳，用于计算实际活跃时长；单次最多计入120秒，避免异常退出后虚增。
const browsePages = Object.freeze({ home: '首页', mall: '服务商城', product: '商品或服务详情', checkout: '确认订单页',
  booking: '预约入口', invite: '邀请好友', promotion: '我的推广', reports: '健康报告' });
const browseClients = Object.freeze({ weapp: '微信小程序', ios: 'iOS App', android: 'Android App', app: 'App', h5: 'H5 网页' });

router.post('/browse-visit', requireUser, async (req, res) => {
  const { page, client, productId, eventId } = req.body || {};
  if (typeof page !== 'string' || !Object.hasOwn(browsePages, page) ||
      typeof client !== 'string' || !Object.hasOwn(browseClients, client) ||
      typeof eventId !== 'string' || !/^[a-z0-9-]{6,48}$/.test(eventId)) {
    return res.status(400).json({ success: false, message: '浏览记录参数无效' });
  }
  let title = browsePages[page];
  if (['product','checkout','booking'].includes(page) && typeof productId === 'string' && /^[a-f0-9]{24}$/i.test(productId)) {
    const product = await require('../models/Product').findOne({ _id: productId, status: 'on', paymentChannel: { $ne: 'offline' } }).select('name').lean();
    if (product?.name) title += ' · ' + product.name;
  }
  await User.updateOne({ _id: req.user._id, tenantId: req.user.tenantId, isDeleted: { $ne: true },
    'recentBrowseVisits.eventId': { $ne: eventId } }, { $push: { recentBrowseVisits: {
      $each: [{ eventId, title, client: browseClients[client], at: new Date() }], $position: 0, $slice: 50,
    } } });
  res.json({ success: true });
});

router.post('/browse-duration', requireUser, async (req, res) => {
  const { eventId, seconds } = req.body || {};
  if (typeof eventId !== 'string' || !/^[a-z0-9-]{6,48}$/.test(eventId) ||
      !Number.isSafeInteger(seconds) || seconds < 0 || seconds > 2147483647) {
    return res.status(400).json({ success: false, message: '浏览时长无效' });
  }
  await User.updateOne({
    _id: req.user._id, tenantId: req.user.tenantId, isDeleted: { $ne: true }, 'recentBrowseVisits.eventId': eventId,
  }, { $max: { 'recentBrowseVisits.$.durationSeconds': seconds } });
  res.json({ success: true });
});

router.post('/session/activity', requireUser, async (req, res) => {
  try {
    const sessionId = req.authSessionId;
    if (!sessionId) return res.json({ success: true });
    const session = await LoginSession.findOne({ sessionId, user: req.user._id, logoutAt: null });
    if (!session) return res.json({ success: true });
    const now = new Date();
    const delta = Math.max(0, Math.min(120, Math.round((now - session.lastActivityAt) / 1000)));
    session.activeSeconds += delta;
    session.lastActivityAt = now;
    if (req.body?.event === 'logout') session.logoutAt = now;
    await session.save();
    if (delta) await User.updateOne({ _id: req.user._id }, { $inc: { totalLoginSeconds: delta } });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, message: '登录时长记录失败' });
  }
});

// ── 微信网页授权登录 ──────────────────────────────────────────────
// POST /auth/wechat  body: { code }
async function finishWeb(req, res, proof, name) {
  const { openid } = proof;
  // 3. 查找或创建用户（以 openid 为唯一键）
  const jiayihuiId = await jiayihuiTenantId();
  let user = await User.findOne({ wechatOpenid: openid, tenantId: { $in: [jiayihuiId, null] } });
  if (user?.isDeleted) return res.status(403).json({ success: false, message: '该会员信息已停用，如需恢复请联系管理员' });
  if (await needsName(req, res, user, 'web', proof, name)) return;
  const isNew = !user;
  if (!user) {
    user = await User.create({
      registrationTaskStatus: 'pending',
      name,
      wechatOpenid: openid,
      tenantId: jiayihuiId,
    });
    await ensureAssignedHealthPlanner(user).catch(error => console.error('[health-planner-assignment] 微信网页注册自动分配失败', error.message));
  }

  const token = jwt.sign({ id: user._id }, process.env.JWT_SECRET, {
    expiresIn: '10y',
  });

  const healthFund = await computeHealthFund(user);
  sendVerifiedLogin(req, res, {
    success: true,
    message: isNew ? '微信注册成功' : '登录成功',
    data: { token, user: { ...user.toObject(), healthFund }, isNew },
  });
}

router.post('/wechat', async (req, res) => {
  const { code } = req.body;
  if (!code) return res.status(400).json({ success: false, message: '缺少 code' });

  const appid  = process.env.WECHAT_APPID;
  const secret = process.env.WECHAT_SECRET;

  if (!appid || !secret) {
    return res.status(503).json({ success: false, message: '微信登录暂未配置，请使用手机号登录' });
  }

  try {
    // 1. code → access_token + openid
    const tokenUrl = `https://api.weixin.qq.com/sns/oauth2/access_token?appid=${appid}&secret=${secret}&code=${code}&grant_type=authorization_code`;
    const tokenData = await httpsGet(tokenUrl);
    if (tokenData.errcode) {
      return res.status(400).json({ success: false, message: `微信授权失败: ${tokenData.errmsg}` });
    }
    const { openid } = tokenData;

    return await finishWeb(req, res, { openid });
  } catch (err) {
    res.status(500).json({ success: false, message: '微信登录失败', error: err.message });
  }
});

// ── 微信小程序登录 ────────────────────────────────────────────────
// POST /auth/wechat-mp  body: { code, userInfo? }
// 小程序登录流程与网页授权完全不同：前端 wx.login() 拿到临时 code，
// 后端用 code2session 接口换 openid + session_key（无 access_token，无用户信息接口）。
// 小程序 appid 与网页/公众号 appid 不同，因此 openid 也不同，存到独立字段 wechatMpOpenid。
async function finishMp(req, res, proof, name) {
  const { openid, inviteCode } = proof;
  // 查找或创建用户（以 wechatMpOpenid 为唯一键）
  const jiayihuiId = await jiayihuiTenantId();
  let user = await User.findOne({ wechatMpOpenid: openid, tenantId: { $in: [jiayihuiId, null] } });
  // 历史版本曾把体验者的 OpenID 绑定到演示账号；首次再次登录时自动释放并建真实新账号。
  if (user?.phone === DEMO_PHONE) {
    await User.updateOne({ _id: user._id }, { $unset: { wechatMpOpenid: 1 } });
    user = null;
  }
  if (user?.isDeleted) return res.status(403).json({ success: false, message: '该会员信息已停用，如需恢复请联系管理员' });
  if (await needsName(req, res, user, 'mp', proof, name)) return;
  const isNew = !user;
  if (!user) {
    user = await User.create({
      registrationTaskStatus: 'pending',
      name,
      wechatMpOpenid: openid,
      tenantId: jiayihuiId,
    });
  }

  if (!user.referralCode) {
    user.referralCode = crypto.randomBytes(6).toString('hex');
    await user.save();
  }
  await bindInvitationAtLogin(user, inviteCode);
  user = await User.findById(user._id);
  await ensureAssignedHealthPlanner(user).catch(error => console.error('[health-planner-assignment] 微信登录时自动分配失败', error.message));
  user = await User.findById(user._id);
  await ensureChildQuestionnairePush(user).catch(error => console.error('[child-questionnaire] 微信登录自动推送失败', error.message));
  const sessionId = await beginLoginSession(req, user, 'wechat');
  user = await User.findById(user._id);
  const token = jwt.sign({ id: user._id, sessionId, persistent: true }, process.env.JWT_SECRET, {
    expiresIn: '10y',
  });

  const healthFund = await computeHealthFund(user);
  sendVerifiedLogin(req, res, {
    success: true,
    message: isNew ? '微信注册成功' : '登录成功',
    data: { token, user: { ...user.toObject(), healthFund }, isNew },
  });
}

router.post('/wechat-mp', async (req, res) => {
  const { code, inviteCode } = req.body;
  if (!code) return res.status(400).json({ success: false, message: '缺少 code' });

  const appid  = process.env.WECHAT_MP_APPID;
  const secret = process.env.WECHAT_MP_SECRET;

  if (!appid || !secret) {
    return res.status(503).json({ success: false, message: '小程序登录暂未配置，请使用手机号登录' });
  }

  try {
    // code → openid + session_key
    const sessionUrl = `https://api.weixin.qq.com/sns/jscode2session?appid=${appid}&secret=${secret}&js_code=${encodeURIComponent(code)}&grant_type=authorization_code`;
    const sessionData = await httpsGet(sessionUrl);
    if (sessionData.errcode) {
      console.error('jscode2session error:', sessionData.errcode, sessionData.errmsg);
      return res.status(400).json({ success: false, message: `小程序登录失败: ${sessionData.errmsg}` });
    }
    const { openid } = sessionData;

    return await finishMp(req, res, { openid, inviteCode });
  } catch (err) {
    res.status(500).json({ success: false, message: '小程序登录失败', error: err.message });
  }
});

// 微信手机号快捷登录：wx.login 确认微信身份，getPhoneNumber 的动态 code 确认手机号。
// 两者在服务端合并到同一个会员账号，避免先建微信临时账号、建档时又重复短信验证。
async function finishMpPhone(req, res, proof, name) {
  const { phone, openid, inviteCode } = proof;
  const jiayihuiId = await jiayihuiTenantId();
  let [openidUser, phoneUser] = await Promise.all([
    User.findOne({ wechatMpOpenid: openid, tenantId: { $in: [jiayihuiId, null] } }),
    User.findOne({ phone, tenantId: { $in: [jiayihuiId, null] } }),
  ]);
  if (openidUser?.isDeleted || phoneUser?.isDeleted) {
    return res.status(403).json({ success: false, message: '该会员信息已停用，如需恢复请联系管理员' });
  }
  if (openidUser?.phone && openidUser.phone !== phone) {
    return res.status(409).json({ success: false, message: '该微信已绑定其他手机号账户，请联系客服核验' });
  }

  if (await needsName(req, res, phoneUser || openidUser, 'mpPhone', proof, name)) return;
  const isNew = !openidUser && !phoneUser;
  let user;
  if (phoneUser) {
    if (openidUser && !openidUser._id.equals(phoneUser._id)) {
      await User.updateOne({ _id: openidUser._id }, { $unset: { wechatMpOpenid: 1 } });
    }
    user = await User.findByIdAndUpdate(phoneUser._id, {
      $set: { wechatMpOpenid: openid, contactPhone: phone },
    }, { new: true });
  } else if (openidUser) {
    user = await User.findByIdAndUpdate(openidUser._id, {
      $set: { phone, contactPhone: phone },
    }, { new: true });
  } else {
    user = await User.create({ registrationTaskStatus: 'pending', phone, name, contactPhone: phone, wechatMpOpenid: openid, tenantId: jiayihuiId });
  }

  if (!user.referralCode) {
    user.referralCode = crypto.randomBytes(6).toString('hex');
    await user.save();
  }
  await bindInvitationAtLogin(user, inviteCode);
  user = await User.findById(user._id);
  await ensureAssignedHealthPlanner(user).catch(error => console.error('[health-planner-assignment] 小程序登录时自动分配失败', error.message));
  user = await User.findById(user._id);
  await ensureChildQuestionnairePush(user).catch(error => console.error('[child-questionnaire] 小程序手机号登录自动推送失败', error.message));
  const sessionId = await beginLoginSession(req, user, 'phone_wechat');
  user = await User.findById(user._id);
  const token = jwt.sign({ id: user._id, sessionId, persistent: true }, process.env.JWT_SECRET, {
    expiresIn: process.env.JWT_EXPIRES_IN || '30d',
  });
  const healthFund = await computeHealthFund(user);
  sendVerifiedLogin(req, res, { success: true, message: isNew ? '微信注册成功' : '登录成功', data: { token, user: { ...user.toObject(), healthFund }, isNew } });
}

router.post('/wechat-mp/phone-login', async (req, res) => {
  const { loginCode, phoneCode, inviteCode } = req.body;
  if (!loginCode || !phoneCode) return res.status(400).json({ success: false, message: '缺少微信登录或手机号授权凭证' });
  const appid = process.env.WECHAT_MP_APPID;
  const secret = process.env.WECHAT_MP_SECRET;
  if (!appid || !secret) return res.status(503).json({ success: false, message: '小程序登录暂未配置，请使用手机号登录' });

  try {
    const [sessionData, accessToken] = await Promise.all([
      httpsGet(`https://api.weixin.qq.com/sns/jscode2session?appid=${appid}&secret=${secret}&js_code=${encodeURIComponent(loginCode)}&grant_type=authorization_code`),
      getWechatMpAccessToken(appid, secret),
    ]);
    if (sessionData.errcode || !sessionData.openid) {
      return res.status(400).json({ success: false, message: `微信身份获取失败：${sessionData.errmsg || sessionData.errcode || '未返回 openid'}` });
    }
    const phoneData = await httpsPostJson(
      `https://api.weixin.qq.com/wxa/business/getuserphonenumber?access_token=${encodeURIComponent(accessToken)}`,
      { code: phoneCode },
    );
    const phone = phoneData?.phone_info?.phoneNumber || phoneData?.phone_info?.purePhoneNumber;
    if (phoneData?.errcode || !/^1[3-9]\d{9}$/.test(String(phone || ''))) {
      return res.status(400).json({ success: false, message: `微信手机号获取失败：${phoneData?.errmsg || phoneData?.errcode || '未返回有效手机号'}` });
    }

    const openid = sessionData.openid;
    return await finishMpPhone(req, res, { phone, openid, inviteCode });
  } catch (err) {
    console.error('wechat phone login error:', err.message);
    res.status(500).json({ success: false, message: '微信手机号登录失败，请稍后重试或使用验证码登录' });
  }
});

// Bind the current phone/member account to the WeChat identity used by this mini program.
// This keeps health records, enterprise benefits and payment OpenID on one user account.
router.post('/wechat-mp/bind', requireUser, async (req, res) => {
  const { code } = req.body;
  if (!code) return res.status(400).json({ success: false, message: '缺少微信登录凭证' });
  try {
    const appid = process.env.WECHAT_MP_APPID;
    const secret = process.env.WECHAT_MP_SECRET;
    const sessionData = await httpsGet(`https://api.weixin.qq.com/sns/jscode2session?appid=${appid}&secret=${secret}&js_code=${encodeURIComponent(code)}&grant_type=authorization_code`);
    if (sessionData.errcode || !sessionData.openid) {
      return res.status(400).json({ success: false, message: `微信身份绑定失败：${sessionData.errmsg || sessionData.errcode || '未返回 openid'}` });
    }

    const occupied = await User.findOne({ wechatMpOpenid: sessionData.openid, tenantId: req.user.tenantId, _id: { $ne: req.user._id } });
    if (occupied?.phone && occupied.phone !== DEMO_PHONE) {
      return res.status(409).json({ success: false, message: '该微信已绑定其他手机号账户，请联系客服合并账户' });
    }
    if (occupied) await User.updateOne({ _id: occupied._id }, { $unset: { wechatMpOpenid: 1 } });
    const user = await User.findByIdAndUpdate(req.user._id, { wechatMpOpenid: sessionData.openid }, { new: true });
    const healthFund = await computeHealthFund(user);
    res.json({ success: true, message: '微信身份绑定成功', data: { ...user.toObject(), healthFund } });
  } catch (err) {
    res.status(500).json({ success: false, message: '微信身份绑定失败', error: err.message });
  }
});

module.exports = router;
module.exports.registrationReceipt = registrationReceipt;
