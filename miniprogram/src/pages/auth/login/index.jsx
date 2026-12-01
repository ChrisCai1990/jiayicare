import { loadDeletionReceipt } from '../../../utils/accountDeletionReceipt';
import React, { useEffect, useState } from 'react';
import { View, Text, Input, Button } from '@tarojs/components';
import Taro from '@tarojs/taro';
import { colors, spacing, radius } from '../../../theme';
import { authAPI, loadToken } from '../../../services/api';
import { useAuth } from '../../../context/AuthContext';
import Icon from '../../../components/Icon';
import { captureInviteCode } from '../../../utils/invitation';
import { useLanguage } from '../../../i18n';

export default function LoginPage() {
  const { t, language, setLanguage } = useLanguage();
  Taro.useLoad((options = {}) => {
    const inviteCode = captureInviteCode(options);
    if (inviteCode && loadToken()) {
      authAPI.bindMemberInvite(inviteCode).then(() => {
        if (Taro.getStorageSync('jy_invite_code') === inviteCode) Taro.removeStorageSync('jy_invite_code');
        Taro.switchTab({ url: '/pages/home/index' });
      }).catch(() => setError('请登录后继续，分享关联将在登录时确认。'));
    }
  });
  Taro.useShareAppMessage(() => ({
    title: '嘉医汇｜全生命周期健康管理',
    path: '/pages/home/index',
  }));
  const { login } = useAuth();
  const [registration, setRegistration] = useState(null);
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [countdown, setCountdown] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notRegistered, setNotRegistered] = useState(false);
  const [agreed, setAgreed] = useState(false);
  const [reviewEnabled, setReviewEnabled] = useState(false);

  useEffect(() => {
    let active = true;
    authAPI.reviewStatus().then((res) => {
      if (active) setReviewEnabled(res?.data?.enabled === true);
    }).catch(() => {});
    return () => { active = false; };
  }, []);

  const waitForAuthCommit = () => new Promise((resolve) => {
    if (typeof Taro.nextTick === 'function') Taro.nextTick(resolve);
    else setTimeout(resolve, 0);
  });

  const afterLoginSuccess = (user) => {
    const pages = Taro.getCurrentPages()
    if (pages[pages.length - 2]?.route === 'pages/service-needs/index') {
      Taro.navigateBack()
      return
    }
    if (user?.onboardingCompleted && (!user?.residence?.province || !user?.residence?.city)) {
      Taro.redirectTo({ url: '/pages/profile/location/index' });
    } else if (user?.onboardingCompleted) {
      let target = '';
      try { target = Taro.getStorageSync('jy_post_login_url') || ''; Taro.removeStorageSync('jy_post_login_url'); } catch {}
      if (target) Taro.redirectTo({ url: target });
      else Taro.switchTab({ url: '/pages/home/index' });
    } else {
      Taro.redirectTo({ url: '/pages/onboarding/index' });
    }
  };

  const sendCode = async () => {
    if (!phone || phone.length !== 11) return;
    setError('');
    try {
      setLoading(true);
      const res = await authAPI.sendCode(phone);
      if (res.code) setCode(res.code);
      setCountdown(60);
      const timer = setInterval(() => {
        setCountdown((prev) => {
          if (prev <= 1) { clearInterval(timer); return 0; }
          return prev - 1;
        });
      }, 1000);
    } catch (err) {
      setError(err.message || '验证码发送失败，请稍后重试');
    } finally { setLoading(false); }
  };

  const handleLogin = async () => {
    if (!phone || !code) return;
    if (!agreed) { setError('请先阅读并勾选同意《用户协议》《隐私政策》和《健康管理服务说明》'); return; }
    setError('');
    setNotRegistered(false);
    try {
      setLoading(true);
      const res = await authAPI.login(phone, code);
      if (res.success) {
        if (res.data.requiresRealName) {
          setFullName('');
          setRegistration(res.data);
          return;
        }
        await login(res.data.user, res.data.token);
        await waitForAuthCommit();
        afterLoginSuccess(res.data.user);
      }
    } catch (err) {
      if (err.code === 'NOT_REGISTERED') setNotRegistered(true);
      else setError(err.message || '登录失败，请检查验证码后重试');
    } finally { setLoading(false); }
  };

  const wechatLogin = async (event) => {
    if (!agreed) { setError('请先阅读并勾选同意相关协议'); return; }
    const phoneCode = event?.detail?.code;
    if (!phoneCode) {
      setError(event?.detail?.errMsg?.includes('deny') ? '您已取消手机号授权，可使用短信验证码登录' : '未能获取手机号，请重试或使用短信验证码登录');
      return;
    }
    setError('');
    try {
      setLoading(true);
      const res = await authAPI.wechatPhoneLogin(phoneCode);
      if (res.success) {
        if (res.data.requiresRealName) {
          setFullName('');
          setRegistration(res.data);
          return;
        }
        await login(res.data.user, res.data.token);
        await waitForAuthCommit();
        afterLoginSuccess(res.data.user);
      }
    } catch (err) {
      setError(err.message || '手机号快捷登录失败，请稍后重试或使用短信验证码登录');
    } finally { setLoading(false); }
  };

  const handleReviewLogin = async () => {
    if (loading) return;
    if (!agreed) { setError('请先阅读并勾选同意相关协议'); return; }
    setError('');
    try {
      setLoading(true);
      const res = await authAPI.reviewEnter();
      if (res.success) {
        if (res.data.requiresRealName) {
          setFullName('');
          setRegistration(res.data);
          return;
        }
        await login(res.data.user, res.data.token);
        await waitForAuthCommit();
        afterLoginSuccess(res.data.user);
      }
    } catch (err) {
      setError(err.message || '审核体验暂时无法进入，请稍后重试');
    } finally { setLoading(false); }
  };

  const submitName = async () => {
    const name = fullName.trim();
    if (!name || ['用户', '微信用户'].includes(name)) { setError('请填写您的真实姓名'); return; }
    if (loading) return;
    setLoading(true);
    setError('');
    try {
      const result = await authAPI.completeRegistration(registration.token, name);
      await login(result.data.user, result.data.token);
      await waitForAuthCommit();
      afterLoginSuccess(result.data.user);
    } catch (err) {
      setError(err.message || '提交失败，请重试');
      if (err.statusCode === 401 || err.statusCode === 409) setRegistration(null);
    } finally { setLoading(false); }
  };

  const canSend = phone.length === 11 && countdown === 0;
  const canLogin = phone.length === 11 && code.length === 6;

  const agreementField = (
    <View onClick={() => setAgreed(!agreed)} style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '48px', gap: '10px', marginTop: `${spacing.md}px` }}>
          <View style={{ width: '22px', height: '22px', borderRadius: '3px', border: `1.5px solid ${agreed ? colors.primary : colors.border}`, backgroundColor: agreed ? colors.primary : '#fff', textAlign: 'center', lineHeight: '20px', flexShrink: 0 }}>
            {agreed && <Text style={{ color: '#fff', fontSize: '13px' }}>✓</Text>}
          </View>
          <Text style={{ fontSize: '13px', color: colors.textMuted }}>
          我已阅读并同意
          <Text
            style={{ color: colors.primary }}
            onClick={e => { e.stopPropagation(); Taro.navigateTo({ url: '/pages/legal/index?type=terms' }); }}
          >《用户协议》</Text>
          及
          <Text
            style={{ color: colors.primary }}
            onClick={e => { e.stopPropagation(); Taro.navigateTo({ url: '/pages/legal/index?type=privacy' }); }}
          >《隐私政策》</Text>
          和
          <Text
            style={{ color: colors.primary }}
            onClick={(e) => { e.stopPropagation && e.stopPropagation(); Taro.navigateTo({ url: '/pages/legal/index?type=service' }); }}
          >《健康管理服务说明》</Text>
          </Text>
        </View>
  );

  if (registration) return (
    <View style={{ minHeight: '100vh', backgroundColor: colors.background, padding: '72px 24px', boxSizing: 'border-box' }}>
      <Text style={{ display: 'block', fontSize: '22px', fontWeight: 700 }}>请填写您的真实姓名</Text>
      <Text style={{ display: 'block', margin: '10px 0 20px', color: colors.textSecondary }}>
        {registration.isNew ? '手机号已验证，提交姓名即可完成注册。' : '手机号已验证，补全姓名即可继续登录。'}
      </Text>
      <Input style={{ backgroundColor: '#fff', padding: '12px', borderRadius: '8px' }}
        placeholder="请填写您的真实姓名" value={fullName} onInput={e => setFullName(e.detail.value)} />
      {!!error && <Text style={{ display: 'block', color: colors.danger, marginTop: '8px' }}>{error}</Text>}
      <Button loading={loading} disabled={loading || !fullName.trim()} onClick={submitName}
        style={{ marginTop: '20px', backgroundColor: colors.primary, color: '#fff' }}>
        {registration.isNew ? '完成注册' : '保存并登录'}
      </Button>
      <Button disabled={loading} onClick={() => { setRegistration(null); setFullName(''); setCode(''); setError(''); }}
        style={{ marginTop: '10px' }}>返回登录</Button>
    </View>
  );

  return (
    <View style={{ minHeight: '100vh', backgroundColor: '#1A2B24', display: 'flex', flexDirection: 'column' }}>
      {/* Hero */}
      <View style={{ padding: `${spacing.xl}px ${spacing.lg}px`, textAlign: 'center' }}>
        <View style={{
          width: 72, height: 72, borderRadius: 22, background: 'rgba(255,255,255,0.08)',
          margin: '0 auto', marginBottom: 14, display: 'flex', alignItems: 'center', justifyContent: 'center',
        }}>
          <Icon name="⚕️" size={32} color="#fff" />
        </View>
        <Text style={{ fontSize: '28px', fontWeight: 800, color: '#fff', letterSpacing: '2px', display: 'block' }}>嘉医汇</Text>
        <Text style={{ fontSize: '13px', color: 'rgba(255,255,255,0.45)', marginTop: '6px', display: 'block' }}>全生命周期健康管理</Text>

        <View style={{
          display: 'flex', background: 'rgba(255,255,255,0.06)', borderRadius: `${radius.md}px`,
          padding: '12px 0', marginTop: spacing.lg,
        }}>
          {[{ num: '10,000+', label: '服务用户' }, { num: '300+', label: '签约医生' }, { num: '99%', label: '满意度' }].map((it, i) => (
            <View key={i} style={{ flex: 1, textAlign: 'center' }}>
              <Text style={{ fontSize: '17px', fontWeight: 800, color: '#5EC99B', display: 'block' }}>{it.num}</Text>
              <Text style={{ fontSize: '10px', color: 'rgba(255,255,255,0.4)' }}>{it.label}</Text>
            </View>
          ))}
        </View>
      </View>

      {/* 表单卡片 */}
      <View style={{
        flex: 1, backgroundColor: colors.background, borderRadius: '28px 28px 0 0',
        padding: `${spacing.lg}px`,
      }}>
        <View style={{ width: '36px', height: '4px', borderRadius: '2px', backgroundColor: colors.border, margin: '0 auto 20px' }} />
        {reviewEnabled && (
          <View style={{ marginTop: `${spacing.md}px`, padding: `${spacing.md}px`, backgroundColor: '#fff', border: `1px solid ${colors.border}`, borderRadius: `${radius.md}px` }}>
            <Text style={{ display: 'block', fontSize: '14px', fontWeight: 700, color: colors.primary }}>微信审核专用入口</Text>
            <Text style={{ display: 'block', margin: '8px 0 12px', fontSize: '12px', color: colors.textMuted }}>仅供微信审核人员体验虚构资料；勾选协议后可直接进入。</Text>
            <Button onClick={handleReviewLogin} disabled={loading || !agreed} loading={loading} style={{ height: '48px', lineHeight: '48px', backgroundColor: colors.primary, color: '#fff', borderRadius: `${radius.sm}px`, fontSize: '15px', fontWeight: 700 }}>进入审核体验</Button>
          </View>
        )}

        {reviewEnabled && agreementField}
        <Text style={{ fontSize: '22px', fontWeight: 800, color: colors.textPrimary, display: 'block' }}>{t('手机号登录')}</Text>
        <Text style={{ fontSize: '13px', color: colors.textMuted, marginBottom: '24px', display: 'block' }}>{t('新客户验证手机号后，请填写真实姓名完成注册')}</Text>
        <View onClick={() => setLanguage(language === 'en-US' ? 'zh-CN' : 'en-US')} style={{ padding: '4px 0 14px' }}><Text style={{ color: colors.primary, fontSize: '13px' }}>🌐 {language === 'en-US' ? '简体中文' : 'English'}</Text></View>

        <View style={{
          display: 'flex', alignItems: 'center', backgroundColor: '#fff', borderRadius: `${radius.md}px`,
          border: `1.5px solid ${colors.border}`, marginBottom: '12px', padding: '0 16px', height: '54px',
        }}>
          <Text style={{ fontSize: '14px', color: colors.textSecondary, fontWeight: 600 }}>+86</Text>
          <View style={{ width: '1px', height: '18px', backgroundColor: colors.border, margin: '0 12px' }} />
          <Input
            style={{ flex: 1, fontSize: '16px', color: colors.textPrimary }}
            type="number"
            maxlength={11}
            placeholder={t('请输入手机号')}
            value={phone}
            onInput={(e) => setPhone(e.detail.value)}
          />
        </View>

        <View style={{
          display: 'flex', alignItems: 'center', backgroundColor: '#fff', borderRadius: `${radius.md}px`,
          border: `1.5px solid ${colors.border}`, marginBottom: '12px', padding: '0 16px', height: '54px',
        }}>
          <Input
            style={{ flex: 1, fontSize: '16px', color: colors.textPrimary }}
            type="number"
            maxlength={6}
            placeholder={t('输入验证码')}
            value={code}
            onInput={(e) => setCode(e.detail.value)}
          />
          <View
            style={{
              padding: '7px 12px', borderRadius: `${radius.sm}px`,
              border: `1.5px solid ${canSend ? colors.primary : colors.border}`,
              backgroundColor: canSend ? colors.primary10 : 'transparent',
            }}
            onClick={sendCode}
          >
            <Text style={{ fontSize: '12px', fontWeight: 600, color: canSend ? colors.primary : colors.textMuted }}>
              {countdown > 0 ? `${countdown}s` : t('获取验证码')}
            </Text>
          </View>
        </View>

        {!!error && (
          <View style={{ backgroundColor: colors.danger10, borderRadius: `${radius.sm}px`, padding: '8px 12px', marginBottom: '12px' }}>
            <Text style={{ fontSize: '13px', color: colors.danger }}>{error}</Text>
          </View>
        )}

        {notRegistered && (
          <View style={{
            backgroundColor: '#EBF5FB', borderRadius: `${radius.md}px`, border: '1px solid #BEE3F8',
            padding: `${spacing.md}px`, marginBottom: '12px', textAlign: 'center',
          }}>
            <Text style={{ fontSize: '15px', fontWeight: 700, color: '#0077B6', display: 'block', marginBottom: '6px' }}>该手机号暂未开通会员</Text>
            <Text style={{ fontSize: '13px', color: '#4A6558', display: 'block', marginBottom: '14px' }}>
              嘉医汇为邀请制会员服务，如需加入请联系客服申请开通
            </Text>
            <Button
              style={{ backgroundColor: '#0077B6', color: '#fff', fontSize: '14px', borderRadius: `${radius.sm}px` }}
              openType="call"
              onClick={() => Taro.makePhoneCall({ phoneNumber: '19106761448' })}
            >
              拨打客服：19106761448
            </Button>
          </View>
        )}

        {!reviewEnabled && agreementField}
        <Button
          style={{
            height: '54px', lineHeight: '54px', borderRadius: `${radius.md}px`,
            backgroundColor: '#1A2B24', color: '#fff', fontSize: '16px', fontWeight: 700,
            marginTop: '4px', marginBottom: `${spacing.lg}px`,
            opacity: canLogin ? 1 : 0.35,
          }}
          disabled={!canLogin || loading}
          loading={loading}
          onClick={handleLogin}
        >
          立即登录
        </Button>

        <View style={{ display: 'flex', alignItems: 'center', gap: '12px', margin: `0 0 ${spacing.md}px` }}>
          <View style={{ height: '1px', backgroundColor: colors.border, flex: 1 }} />
          <Text style={{ fontSize: '12px', color: colors.textMuted }}>或</Text>
          <View style={{ height: '1px', backgroundColor: colors.border, flex: 1 }} />
        </View>
        <Button style={{ height: '48px', lineHeight: '48px', backgroundColor: '#fff', border: `1.5px solid ${colors.border}`, borderRadius: `${radius.md}px`, fontSize: '14px', fontWeight: 700, color: colors.primary }} openType="getPhoneNumber" onGetPhoneNumber={wechatLogin} disabled={loading || !agreed}>
          手机号快捷登录
        </Button>



        {loadDeletionReceipt()?.token && <Text style={{ display:'block', textAlign:'center', padding:'12px', color:colors.primary }} onClick={() => Taro.navigateTo({ url:'/pages/account-deletion/receipt/index' })}>查看我的注销进度</Text>}


      </View>
    </View>
  );
}
