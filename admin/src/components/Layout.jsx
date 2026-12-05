import React, { useEffect, useMemo, useState } from 'react'
import { Outlet, useLocation, useNavigate } from 'react-router-dom'
import { useAdmin } from '../App'
import { adminAPI } from '../api'

const NAV_SECTIONS = [
  {
    label: '财务工作台',
    items: [
      { label: '合作信息', icon: 'partner', path: '/finance/cooperation', allowedRoles: ['finance', 'superadmin'] },
      { label: '业务营收', icon: 'chart', path: '/finance/business', allowedRoles: ['finance', 'superadmin'] },
    ],
  },
  {
    label: '业务管理',
    items: [
      { label: '数据总览', icon: 'dashboard', path: '/dashboard' },
      { label: '会员管理', icon: 'users', path: '/patients' },
      { label: '订单管理', icon: 'orders', path: '/orders' },
      { label: '佣金审核', icon: 'money', path: '/commissions' },
      { label: '消息中心', icon: 'message', path: '/messages' },
      { label: '用户反馈', icon: 'feedback', path: '/feedback', badgeKey: 'feedback', allowedRoles: ['superadmin', 'manager'] },
      { label: '账号注销', icon: 'users', path: '/account-deletion', superadminOnly: true },
    ],
  },
  {
    label: '运营管理',
    items: [
      { label: '商城产品', icon: 'product', path: '/products' },
      { label: '服务费规则', icon: 'money', path: '/service-fee-rules', superadminOnly: true },
      { label: '佣金规则', icon: 'money', path: '/commission-rules' },
      { label: '物资与设备', icon: 'product', path: '/inventory' },
      { label: '合作伙伴权益', icon: 'partner', path: '/partners' },
      { label: '市场合伙人', icon: 'partner', path: '/market-partners', superadminOnly: true },
      { label: '团队规则设置', icon: 'partner', path: '/partner-teams', superadminOnly: true },
      { label: '企业客户', icon: 'company', path: '/enterprises' },
      { label: '健康基金', icon: 'fund', path: '/health-fund' },
      { label: '运营看板', icon: 'chart', path: '/ops-dashboard' },
      { label: '就医协助质量', icon: 'chart', path: '/care-quality' },
      { label: 'WONCA 研究管理', icon: 'chart', path: '/research-care-journeys', superadminOnly: true },
      { label: '健康方案模板', icon: 'template', path: '/health-plan-templates' },
      { label: '专项研判设置', icon: 'medical', path: '/ai-case-review-templates' },
      { label: '问卷管理', icon: 'form', path: '/questionnaires' },
      { label: '历史健康数据导入', icon: 'history', path: '/health-data-import' },
      { label: '信息变更记录', icon: 'history', path: '/change-logs' },
    ],
  },
  {
    label: '基础设置',
    items: [
      { label: '企业信息', icon: 'company', path: '/settings/company' },
      { label: '部门管理', icon: 'department', path: '/settings/departments' },
      { label: '角色管理', icon: 'role', path: '/settings/roles' },
      { label: '员工管理', icon: 'staff', path: '/settings/employees' },
      { label: '就医协助知识库', icon: 'medical', path: '/settings/medical-resource-knowledge' },
      { label: '就医服务资源', icon: 'medical', path: '/settings/medical-delivery-resources' },
      { label: '医院 / 科室 / 专家档案', icon: 'medical', path: '/settings/medical-resources' },
      { label: '专家招募与问卷', icon: 'form', path: '/settings/expert-recruitment', allowedRoles: ['superadmin', 'manager'] },
      { label: '合作关系与协议', icon: 'form', path: '/settings/cooperation-agreements', superadminOnly: true },
      { label: '会员设置', icon: 'member', path: '/settings/members' },
      { label: '健康评分配置', icon: 'score', path: '/settings/scoring' },
      { label: '临床标准管理', icon: 'medical', path: '/clinical-standards', superadminOnly: true },
      { label: 'AI 每日关怀', icon: 'care', path: '/settings/daily-care' },
      { label: '健康助手配置', icon: 'settings', path: '/settings/health-assistant' },
      { label: '本机构 AI 额度与用量', icon: 'chart', path: '/settings/ai-usage', superadminOnly: true },
      { label: '平台合作协议', icon: 'form', path: '/agreements', superadminOnly: true },
      { label: '本机构套餐', icon: 'money', path: '/saas-plan', superadminOnly: true },
      { label: '服务流程管理', icon: 'settings', path: '/settings/supply-workflow' },
      { label: '成熟流程对齐', icon: 'settings', path: '/settings/service-workflow-alignment' },
      { label: '小程序审核体验', icon: 'settings', path: '/settings/review-experience' },
    ],
  },
  {
    label: '项目设置',
    items: [
      { label: '分类管理', icon: 'category', path: '/projects/categories' },
      { label: '疾病名称库', icon: 'disease', path: '/projects/diseases' },
      { label: '专病管理库', icon: 'medical', path: '/projects/specialty-library', superadminOnly: true },
      { label: '检验项目', icon: 'lab', path: '/projects/lab-test-items' },
      { label: '检验医嘱', icon: 'order', path: '/projects/lab-test-orders' },
      { label: '专项筛查项目', icon: 'screen', path: '/projects/lab-test-packages' },
      { label: '检查医嘱', icon: 'exam', path: '/projects/special-exams' },
      { label: '功能医学检测', icon: 'medical', path: '/projects/functional-medicine' },
      { label: '收费产品（线上/线下）', icon: 'money', path: '/projects/charge-products' },
      { label: '项目模板', icon: 'template', path: '/projects/templates' },
      { label: '随访表单', icon: 'form', path: '/projects/followup-forms' },
      { label: '随访方案', icon: 'plan', path: '/projects/followup-plans' },
    ],
  },
  {
    label: '平台运营',
    platformOnly: true,
    items: [{ label: '机构管理', icon: 'tenant', path: '/tenants' }, { label: '临床标准管理', icon: 'medical', path: '/clinical-standards' }, { label: '平台 AI 预算', icon: 'chart', path: '/settings/ai-usage' }, { label: '机构合作协议', icon: 'form', path: '/agreements' }, { label: '机构服务与收费', icon: 'money', path: '/saas-plan' }],
  },
]

const NAV_GROUPS = {
  '运营管理': {
    '经营与服务': ['/products', '/service-fee-rules', '/commission-rules', '/inventory', '/partners', '/enterprises', '/health-fund'],
    '运营与质量': ['/ops-dashboard', '/care-quality', '/metabolic-pilot', '/research-care-journeys'],
    '内容与工具': ['/health-plan-templates', '/ai-case-review-templates', '/questionnaires', '/change-logs'],
  },
  '基础设置': {
    '组织与人员': ['/settings/company', '/settings/departments', '/settings/roles', '/settings/employees', '/settings/cooperation-agreements'],
    '会员与医疗资源': ['/settings/medical-resource-knowledge', '/settings/medical-delivery-resources', '/settings/medical-resources', '/settings/expert-recruitment', '/settings/members', '/settings/scoring', '/clinical-standards'],
    '智能与服务流程': ['/settings/daily-care', '/settings/health-assistant', '/settings/ai-usage', '/settings/supply-workflow', '/settings/service-workflow-alignment', '/settings/review-experience'],
  },
  '项目设置': {
    '基础项目库': ['/projects/categories', '/projects/diseases', '/projects/specialty-library', '/projects/lab-test-items', '/projects/lab-test-orders', '/projects/lab-test-packages', '/projects/special-exams', '/projects/functional-medicine'],
    '服务与随访': ['/projects/charge-products', '/projects/templates', '/projects/followup-forms', '/projects/followup-plans'],
  },
}

function groupNavItems(section) {
  const definitions = NAV_GROUPS[section.label]
  if (!definitions) return [{ label: null, items: section.items }]
  const grouped = Object.entries(definitions).map(([label, paths]) => ({
    label,
    items: section.items.filter(item => paths.includes(item.path)),
  })).filter(group => group.items.length)
  const groupedPaths = new Set(Object.values(definitions).flat())
  const otherItems = section.items.filter(item => !groupedPaths.has(item.path))
  return otherItems.length ? [...grouped, { label: '其他', items: otherItems }] : grouped
}

function groupKey(sectionLabel, groupLabel) {
  return `${sectionLabel}:${groupLabel}`
}

const ROLE_MAP = { doctor: '医生', manager: '健康管理师', finance: '机构财务', superadmin: '超级管理员', platformSuper: '平台超管' }

const ICON_PATHS = {
  dashboard: 'M4 13h6V4H4v9Zm10 7h6V11h-6v9ZM4 20h6v-3H4v3Zm10-13h6V4h-6v3Z',
  users: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm13 10v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75',
  orders: 'M6 3h12v18H6zM9 7h6M9 11h6M9 15h4',
  money: 'M12 2v20M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6',
  message: 'M21 15a4 4 0 0 1-4 4H8l-5 3V7a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4v8Z',
  chart: 'M4 20V10M10 20V4M16 20v-7M22 20H2',
  settings: 'M12 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Z',
  default: 'M4 4h16v16H4zM8 9h8M8 13h8',
}

function NavIcon({ name }) {
  const path = ICON_PATHS[name] || ICON_PATHS.default
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d={path} />
    </svg>
  )
}

function isItemActive(pathname, path) {
  return pathname === path || pathname.startsWith(`${path}/`)
}

export default function Layout() {
  const { admin, logout } = useAdmin()
  const nav = useNavigate()
  const loc = useLocation()
  const [marketPartnerAvailable, setMarketPartnerAvailable] = useState(false)
  useEffect(() => {
    if (admin?.role !== 'superadmin' || admin?.tenantStatus === 'setup') return
    let cancelled = false
    adminAPI.marketPartners().then(() => { if (!cancelled) setMarketPartnerAvailable(true) })
      .catch(() => { if (!cancelled) setMarketPartnerAvailable(false) })
    return () => { cancelled = true }
  }, [admin?.role, admin?.tenantId, admin?.tenantStatus])
  const visibleSections = useMemo(
    () => NAV_SECTIONS
      .filter(section => admin?.role === 'platformSuper' ? section.platformOnly : !section.platformOnly)
      .map(section => ({
        ...section,
        items: section.items.filter(item =>
          (admin?.role !== 'finance' || ['/finance/cooperation', '/finance/business'].includes(item.path))
          && (!item.superadminOnly || admin?.role === 'superadmin')
          && (!['/market-partners', '/market-partner-operations', '/market-partner-finance', '/business-accounting'].includes(item.path) || marketPartnerAvailable)
          && (!item.allowedRoles || item.allowedRoles.includes(admin?.role))
          && (!item.aiControlOnly || admin?.role === 'platformSuper')
          && (admin?.tenantStatus !== 'setup' || ['/settings/company', '/settings/departments', '/settings/roles', '/settings/employees', '/saas-plan'].includes(item.path))),
      })).filter(section => section.items.length),
    [admin?.role, admin?.tenantId, admin?.tenantStatus, marketPartnerAvailable],
  )
  const activeSection = visibleSections.find(section => section.items.some(item => isItemActive(loc.pathname, item.path)))?.label
  const activeItem = visibleSections.flatMap(section => section.items).find(item => isItemActive(loc.pathname, item.path))
  const activeGroup = activeSection && activeItem
    ? groupNavItems(visibleSections.find(section => section.label === activeSection)).find(group => group.items.some(item => item.path === activeItem.path))?.label
    : null
  const [expanded, setExpanded] = useState(() => activeSection ? { [activeSection]: true } : { 业务管理: true })
  const [expandedGroups, setExpandedGroups] = useState(() => activeSection && activeGroup ? { [groupKey(activeSection, activeGroup)]: true } : {})
  const [mobileOpen, setMobileOpen] = useState(false)
  const [pendingFeedback, setPendingFeedback] = useState(0)
  const [navQuery, setNavQuery] = useState('')
  const normalizedQuery = navQuery.trim().toLowerCase()
  const filteredSections = normalizedQuery
    ? visibleSections.map(section => ({ ...section, items: section.items.filter(item => item.label.toLowerCase().includes(normalizedQuery)) })).filter(section => section.items.length)
    : visibleSections

  useEffect(() => {
    if (activeSection) setExpanded({ [activeSection]: true })
    if (activeSection && activeGroup) setExpandedGroups({ [groupKey(activeSection, activeGroup)]: true })
    setMobileOpen(false)
  }, [activeSection, activeGroup, loc.pathname])

  useEffect(() => {
    if (!['superadmin', 'manager'].includes(admin?.role) || admin?.tenantStatus === 'setup') return
    let cancelled = false
    const loadPending = async () => {
      try {
        const res = await adminAPI.feedbackList({ status: 'pending' })
        if (!cancelled) setPendingFeedback(res.total ?? (res.data || []).length)
      } catch { /* 徽标加载失败不影响导航 */ }
    }
    loadPending()
    const timer = setInterval(loadPending, 30000)
    return () => { cancelled = true; clearInterval(timer) }
  }, [admin?.role, admin?.tenantStatus])

  const handleLogout = () => {
    if (window.confirm('确定要退出登录吗？')) {
      logout()
      nav('/login')
    }
  }

  return (
    <div className="app-layout">
      {mobileOpen && <button className="sidebar-scrim" aria-label="关闭菜单" onClick={() => setMobileOpen(false)} />}
      <aside className={`sidebar ${mobileOpen ? 'mobile-open' : ''}`}>
        <div className="sidebar-logo">
          <div className="sidebar-logo-mark"><span>{admin?.tenantName?.slice(0, 1) || '管'}</span></div>
          <div className="sidebar-logo-text">
            <div className="sidebar-logo-title">{admin?.tenantName || '健康管理平台'}</div>
            <div className="sidebar-logo-sub">{admin?.role === 'platformSuper' ? '平台运营中心' : '机构管理中心'}</div>
          </div>
        </div>

        <nav className="sidebar-nav" aria-label="主导航">
          <label className="sidebar-search">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m21 21-4.4-4.4m2.4-5.1a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0Z" /></svg>
            <input value={navQuery} onChange={event => setNavQuery(event.target.value)} placeholder="搜索功能" aria-label="搜索功能" />
            {navQuery && <button type="button" onClick={() => setNavQuery('')} aria-label="清除搜索">×</button>}
          </label>
          {filteredSections.map(section => {
            const isExpanded = normalizedQuery ? true : !!expanded[section.label]
            const containsActive = section.label === activeSection
            const groups = groupNavItems(section)
            return (
              <section className={`sidebar-section ${containsActive ? 'contains-active' : ''}`} key={section.label}>
                <button
                  className="sidebar-section-label"
                  aria-expanded={isExpanded}
                  onClick={() => setExpanded(prev => ({ [section.label]: !prev[section.label] }))}
                >
                  <span>{section.label}</span>
                  <svg className="sidebar-chevron" viewBox="0 0 20 20" aria-hidden="true"><path d="m6 8 4 4 4-4" /></svg>
                </button>
                {isExpanded && (
                  <div className="sidebar-section-items">
                    {groups.map(group => {
                      const key = group.label ? groupKey(section.label, group.label) : null
                      const groupExpanded = normalizedQuery || !key || !!expandedGroups[key]
                      return <div className="sidebar-nav-group" key={group.label || 'all'}>
                      {group.label && <button className="sidebar-nav-group-label" aria-expanded={groupExpanded} onClick={() => setExpandedGroups(prev => ({ [key]: !prev[key] }))}><span>{group.label}</span><svg viewBox="0 0 20 20" aria-hidden="true"><path d="m6 8 4 4 4-4" /></svg></button>}
                      {groupExpanded && group.items.map(item => {
                        const active = isItemActive(loc.pathname, item.path)
                        return (
                          <button
                            key={item.path}
                            className={`sidebar-item ${active ? 'active' : ''}`}
                            aria-current={active ? 'page' : undefined}
                            onClick={() => nav(item.path)}
                          >
                            <span className="sidebar-item-icon"><NavIcon name={item.icon} /></span>
                            <span className="sidebar-item-label">{item.label}</span>
                            {item.badgeKey === 'feedback' && pendingFeedback > 0 && (
                              <span className="sidebar-badge">{pendingFeedback > 99 ? '99+' : pendingFeedback}</span>
                            )}
                          </button>
                        )
                      })}
                    </div>
                    })}
                  </div>
                )}
              </section>
            )
          })}
        </nav>

        <div className="sidebar-footer">
          <div className="sidebar-admin-info">
            <div className="sidebar-admin-avatar">{admin?.name?.slice(0, 1) || '管'}</div>
            <div className="sidebar-admin-copy">
              <div className="sidebar-admin-name">{admin?.name || '管理员'}</div>
              <div className="sidebar-admin-role">{ROLE_MAP[admin?.role] || admin?.role || '管理员'}</div>
            </div>
            <button className="sidebar-logout" title="退出登录" aria-label="退出登录" onClick={handleLogout}>
              <svg viewBox="0 0 24 24"><path d="M10 17l5-5-5-5M15 12H3M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4" /></svg>
            </button>
          </div>
        </div>
      </aside>

      <div className="content-shell">
        <header className="topbar">
          <button className="mobile-menu-button" aria-label="打开菜单" onClick={() => setMobileOpen(true)}>
            <svg viewBox="0 0 24 24"><path d="M4 7h16M4 12h16M4 17h16" /></svg>
          </button>
          <div className="topbar-location">
            <span>管理后台</span><span className="topbar-separator">/</span><strong>{activeItem?.label || '工作台'}</strong>
          </div>
          <div className="topbar-user">{admin?.title || ROLE_MAP[admin?.role] || '管理员'}</div>
        </header>
        <main className="main-content"><Outlet /></main>
      </div>
    </div>
  )
}
