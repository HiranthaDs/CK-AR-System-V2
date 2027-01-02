import { Suspense, useEffect, useRef, useState } from 'react'
import { useIsFetching, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Bell,
  CalendarDays,
  ChevronDown,
  ClipboardList,
  LogOut,
  Menu,
  RefreshCw,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react'
import { NavLink, Outlet, useLocation, useNavigate, useOutletContext, useParams } from 'react-router-dom'
import { api, setActiveCompanyId } from '../lib/api'
import type { CustomerOrder, Me, Page } from '../types/api'
import { getCompanyPortal } from '../lib/companyPortal'
import { useAuth } from '../auth/AuthProvider'
import { useToast } from '../components/Toast'
import { Badge, Button, ErrorState, LoadingState } from '../components/UI'
import { BrandLogo } from '../components/BrandLogo'
import { FingerprintConnectionStatus } from '../components/FingerprintConnectionStatus'
import { currentFiscalYear, fiscalYearOptions } from '../lib/fiscalYear'
import { money, shortDate } from '../lib/format'
import { canUseNavigation, navItems } from './navigation'

const ashKey = 'erp.ashBackground'

function BackgroundSwitch() {
  const [ash, setAsh] = useState(() => {
    try {
      return (localStorage.getItem(ashKey) ?? localStorage.getItem('inventory.monitor.ashBackground')) !== 'off'
    } catch {
      return true
    }
  })

  function toggle() {
    setAsh(!ash)
    try {
      localStorage.setItem(ashKey, ash ? 'off' : 'on')
    } catch {
      // Keep the selection in memory when storage is disabled.
    }
  }

  return (
    <button className="background-switch" role="switch" aria-checked={ash} aria-label="Ash background"
      title="Ash background" onClick={toggle}>
      <span>Ash</span>
    </button>
  )
}

export interface AppOutletContext {
  me: Me
  basePath: string
  year: number
  setYear: (year: number) => void
}

export function useAppContext() {
  return useOutletContext<AppOutletContext>()
}

function useOnline() {
  const [online, setOnline] = useState(navigator.onLine)
  useEffect(() => {
    const on = () => setOnline(true)
    const off = () => setOnline(false)
    window.addEventListener('online', on)
    window.addEventListener('offline', off)
    return () => {
      window.removeEventListener('online', on)
      window.removeEventListener('offline', off)
    }
  }, [])
  return online
}

export function AppShell() {
  const auth = useAuth()
  const toast = useToast()
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const location = useLocation()
  const portal = getCompanyPortal(useParams().companyCode)
  const online = useOnline()
  const fetching = useIsFetching()
  const toolsRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    function closePanel(event: Event) {
      const panel = toolsRef.current?.querySelector<HTMLDetailsElement>('details[open]')
      if (!panel) return
      if (event instanceof KeyboardEvent) {
        if (event.key !== 'Escape') return
        panel.querySelector('summary')?.focus()
      } else if (event.target instanceof Node && panel.contains(event.target)) {
        return
      }
      panel.open = false
    }
    document.addEventListener('pointerdown', closePanel)
    document.addEventListener('focusin', closePanel)
    document.addEventListener('keydown', closePanel)
    return () => {
      document.removeEventListener('pointerdown', closePanel)
      document.removeEventListener('focusin', closePanel)
      document.removeEventListener('keydown', closePanel)
    }
  }, [])
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  const yearKey = `fiscal-year:${auth.session?.user.id}:${portal?.companyId}`
  const [years, setYears] = useState<Record<string, number>>({})
  const storedYear = Number(localStorage.getItem(yearKey))
  const year = years[yearKey] ?? (fiscalYearOptions(storedYear).includes(storedYear) ? storedYear : Math.max(2026, currentFiscalYear()))
  function setYear(value: number) {
    setYears(previous => ({ ...previous, [yearKey]: value }))
    localStorage.setItem(yearKey, String(value))
  }
  const basePath = portal ? `/${portal.routeCode}` : ''

  const meQuery = useQuery({
    queryKey: ['me', auth.session?.user.id, portal?.companyCode],
    queryFn: async ({ signal }) => {
      if (!portal) throw new Error('The selected company portal is unavailable.')
      setActiveCompanyId(portal.companyId)
      return api.get<Me>('/me', undefined, signal)
    },
    enabled: Boolean(portal),
    staleTime: 5 * 60_000,
  })
  const canReadSales = Boolean(meQuery.data && canUseNavigation(meQuery.data, ['sales.read', 'sales.write']))
  const pendingOrdersQuery = useQuery({
    queryKey: ['customer-orders', 'notifications', meQuery.data?.active_company_id],
    queryFn: ({ signal }) => api.list<CustomerOrder>('/customer-orders', {
      status: 'pending',
      fields: 'notification',
      page: 1,
      page_size: 5,
      sort: 'created_at',
      descending: true,
    }, signal),
    enabled: canReadSales,
    refetchInterval: 60_000,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
    refetchOnMount: true,
    staleTime: 30_000,
  })

  useEffect(() => {
    const current = document.querySelector<HTMLElement>('.bottom-nav [aria-current="page"]')
    const bar = current?.parentElement
    if (bar && current && bar.clientWidth && bar.scrollWidth > bar.clientWidth) {
      bar.scrollLeft = current.offsetLeft - (bar.clientWidth - current.offsetWidth) / 2
    }
  }, [location.pathname, meQuery.data])

  const logOut = async () => {
    try {
      await auth.signOut()
      setActiveCompanyId(null)
      queryClient.clear()
      void navigate('/login', { replace: true })
    } catch (error) {
      toast.error('Could not sign out', error instanceof Error ? error.message : 'Please try again.')
    }
  }

  if (meQuery.isLoading) return <div className="full-page-state"><LoadingState label="Preparing your workspace..." /></div>
  if (meQuery.isError || !meQuery.data) return (
    <div className="full-page-state">
      <ErrorState error={meQuery.error ?? new Error('Your user profile is unavailable.')} onRetry={() => void meQuery.refetch()} />
      <Button variant="secondary" onClick={() => void logOut()}>Sign out</Button>
    </div>
  )
  const me = meQuery.data
  const identity = me.display_name || me.email || me.active_company_code + ' SYS user'
  const initials = identity.split(/\s|@/).filter(Boolean).slice(0, 2).map((part) => part[0]?.toUpperCase()).join('')
  const outletContext: AppOutletContext = { me, basePath, year, setYear }
  const visibleNavItems = navItems.filter((item) => canUseNavigation(me, item.permissions))
  const pendingOrderPage: Page<CustomerOrder> | undefined = pendingOrdersQuery.data
  const pendingOrderCount = pendingOrderPage?.total ?? 0
  const pendingOrders = pendingOrderPage?.items ?? []

  return (
    <div className={`app-shell${sidebarCollapsed ? ' app-shell--sidebar-collapsed' : ''}`}>
      <a className="skip-workspace" href="#main-content">Skip to workspace</a>
      <aside id="primary-navigation" className={`sidebar ${drawerOpen ? 'sidebar--open' : ''}`} aria-label="Primary navigation">
        <div className="sidebar__brand">
          <BrandLogo code={me.active_company_code} className="sidebar__logo" />
          <div><strong>{me.active_company_name}</strong><span>{me.active_company_code} SYS V3</span></div>
          <button className="icon-button sidebar__close" onClick={() => setDrawerOpen(false)} aria-label="Close navigation"><X /></button>
        </div>
        <nav className="sidebar__nav">
          <span className="sidebar__label">Workspace</span>
          {visibleNavItems.map((item) => {
            const Icon = item.icon
            return (
              <NavLink key={item.to} to={`${basePath}${item.to}`} onClick={() => setDrawerOpen(false)} className={({ isActive }) => `nav-link${isActive ? ' nav-link--active' : ''}`}>
                <Icon size={19} /><span>{item.label}</span>{item.to === '/sales' && pendingOrderCount > 0 ? <span className="nav-order-count" aria-label={`${pendingOrderCount} pending orders`}>{pendingOrderCount > 99 ? '99+' : pendingOrderCount}</span> : null}
              </NavLink>
            )
          })}
        </nav>
        <div className="sidebar__footer">
          <div className="company-switcher" aria-label="Fixed company portal">
            <span>Company portal</span>
            <strong>{me.active_company_name}</strong>
          </div>
          <div className="connection-status">
            {online ? <Wifi size={15} /> : <WifiOff size={15} />}
            <span>{online ? 'Connected' : 'Offline'}</span>
            {fetching ? <RefreshCw className="spin" size={13} /> : null}
          </div>
          <div className="profile-chip">
            <span className="avatar">{initials || 'CK'}</span>
            <div><strong>{identity}</strong><span>{me.is_super_admin ? 'Group super administrator' : (me.role_codes ?? []).map((role) => role.replaceAll('_', ' ')).join(', ') || 'Authorized user'}</span></div>
            <button className="icon-button icon-button--small" onClick={() => void logOut()} aria-label="Sign out"><LogOut size={16} /></button>
          </div>
        </div>
      </aside>

      {drawerOpen ? <button className="mobile-scrim" onClick={() => setDrawerOpen(false)} aria-label="Close navigation" /> : null}

      <div className="app-main">
        <div className="print-brand" aria-hidden="true"><BrandLogo /></div>
        <header className="topbar">
          <button
            className="icon-button menu-button"
            onClick={() => {
              if (window.matchMedia('(max-width: 900px)').matches) {
                setDrawerOpen(true)
              } else {
                setSidebarCollapsed((collapsed) => !collapsed)
              }
            }}
            aria-label={window.matchMedia('(max-width: 900px)').matches ? 'Open navigation' : sidebarCollapsed ? 'Show navigation' : 'Hide navigation'}
            aria-controls="primary-navigation"
            aria-expanded={window.matchMedia('(max-width: 900px)').matches ? drawerOpen : !sidebarCollapsed}
          ><Menu /></button>
          <div id="workspace-heading" />
          <strong className="topbar__fallback">
            {visibleNavItems.find((item) => (location.pathname + "/").startsWith(`${basePath}${item.to}/`))?.label ?? me.active_company_code + ' SYS'}
          </strong>
          <div className="topbar__actions" ref={toolsRef}>
            <BackgroundSwitch />
            <label className="year-picker" title="Fiscal year">
              <CalendarDays size={16} aria-hidden="true" />
              <span>Fiscal year</span>
              <select aria-label="Fiscal year" value={year} onChange={(event) => setYear(Number(event.target.value))}>
                {fiscalYearOptions(year).map((option) => <option key={option}>{option}</option>)}
              </select>
            </label>
            <button type="button" className="topbar__refresh" title="Refresh" aria-label="Refresh"
              disabled={Boolean(fetching)} aria-busy={Boolean(fetching)}
              onClick={() => void queryClient.invalidateQueries()}>
              <RefreshCw size={17} className={fetching ? 'spin' : undefined} aria-hidden="true" />
            </button>
            {canReadSales ? <details name="topbar-panel" className="order-notifications">
              <summary className="order-notifications__trigger" aria-label={pendingOrderCount ? `${pendingOrderCount} pending order notifications` : 'No pending order notifications'} title="Customer order notifications">
                <Bell size={20} aria-hidden="true" />
                {pendingOrderCount > 0 ? <span>{pendingOrderCount > 99 ? '99+' : pendingOrderCount}</span> : null}
              </summary>
              <div className="order-notifications__panel">
                <header><div><strong>New catalogue orders</strong><span>{pendingOrderCount ? `${pendingOrderCount} awaiting review` : 'You are up to date'}</span></div></header>
                {pendingOrdersQuery.isLoading ? <div className="order-notifications__state">Loading orders…</div> : pendingOrdersQuery.isError ? <div className="order-notifications__state order-notifications__state--error">Orders could not be loaded.</div> : pendingOrders.length ? <div className="order-notifications__list">{pendingOrders.map((order) => <NavLink className="order-notification-item" key={order.id} to={`${basePath}/sales?tab=orders`} onClick={(event) => event.currentTarget.closest('details')?.removeAttribute('open')}>
                  <span><strong>{order.customer_name}</strong><small>{order.order_no} · {shortDate(order.created_at)}</small></span><strong>{money(order.total_amount)}</strong>
                </NavLink>)}</div> : <div className="order-notifications__state">No pending catalogue orders.</div>}
                <NavLink className="order-notifications__footer" to={`${basePath}/sales?tab=orders`} onClick={(event) => event.currentTarget.closest('details')?.removeAttribute('open')}><ClipboardList size={16} /> View all customer orders</NavLink>
              </div>
            </details> : null}
            <details name="topbar-panel" className="topbar__company">
              <summary aria-label={`${me.active_company_name} · ${online ? 'Live API' : 'Offline'} · Connection details`}>
                <span className="topbar__code" aria-hidden="true">
                  {me.active_company_code}
                  <span className={online ? 'status-dot status-dot--online' : 'status-dot'} />
                </span>
                <span className="topbar__company-name">{me.active_company_name}</span>
                <ChevronDown size={15} aria-hidden="true" />
              </summary>
              <div className="topbar__connections">
                <strong>{me.active_company_name}</strong>
                <Badge tone={online ? 'success' : 'danger'}>
                  {online ? <Wifi size={14} /> : <WifiOff size={14} />}
                  {online ? 'Live API' : 'Offline'}
                </Badge>
                {me.is_super_admin && <FingerprintConnectionStatus company={me.active_company_id} compact online={online} />}
                <Button className="topbar__mobile-refresh" variant="secondary" size="small" icon={RefreshCw}
                  loading={Boolean(fetching)} onClick={() => void queryClient.invalidateQueries()}>
                  Refresh
                </Button>
              </div>
            </details>
          </div>
        </header>

        <main className="page-content" id="main-content" tabIndex={-1}>
          <Suspense fallback={<LoadingState label="Loading workspace..." />}><Outlet key={me.active_company_id} context={outletContext} /></Suspense>
        </main>

        <nav className="bottom-nav" aria-label="Mobile navigation">
          {visibleNavItems.map((item) => {
            const Icon = item.icon
            return <NavLink key={item.to} to={`${basePath}${item.to}`} onClick={() => setDrawerOpen(false)} className={({ isActive }) => isActive ? 'bottom-nav__item bottom-nav__item--active' : 'bottom-nav__item'}><Icon size={19} /><span>{item.label}</span></NavLink>
          })}
        </nav>
      </div>
    </div>
  )
}
