import { lazy, useEffect, Suspense, type ReactNode } from 'react'
import { Navigate, Route, Routes, useLocation, useParams } from 'react-router-dom'
import { companyBrand } from './lib/brand'
import { useAuth } from './auth/AuthProvider'
import { LoadingState } from './components/UI'
import { AppShell, useAppContext } from './layout/AppShell'
import { canUseNavigation } from './layout/navigation'
import { companyPath, getCompanyPortal } from './lib/companyPortal'

const LoginPage = lazy(() => import('./auth/LoginPage').then((module) => ({ default: module.LoginPage })))
const DashboardPage = lazy(() => import('./pages/DashboardPage').then((module) => ({ default: module.DashboardPage })))
const AccountingPage = lazy(() => import('./pages/AccountingPage').then((module) => ({ default: module.AccountingPage })))
const ProductionPage = lazy(() => import('./pages/ProductionPage').then((module) => ({ default: module.ProductionPage })))
const InventoryPage = lazy(() => import('./pages/InventoryPage').then((module) => ({ default: module.InventoryPage })))
const SalesPage = lazy(() => import('./pages/SalesPage').then((module) => ({ default: module.SalesPage })))
const EmployeesPage = lazy(() => import('./pages/EmployeesPage').then((module) => ({ default: module.EmployeesPage })))
const AccountPage = lazy(() => import('./pages/AccountPage').then((module) => ({ default: module.AccountPage })))
const ActivityPage = lazy(() => import('./pages/ActivityPage').then((module) => ({ default: module.ActivityPage })))
const SettingsPage = lazy(() => import('./pages/SettingsPage').then((module) => ({ default: module.SettingsPage })))
const PublicCatalogPage = lazy(() => import('./pages/PublicCatalogPage').then((module) => ({ default: module.PublicCatalogPage })))
const NotFoundPage = lazy(() => import('./pages/NotFoundPage').then((module) => ({ default: module.NotFoundPage })))

function ProtectedApp() {
  const { session, loading } = useAuth()
  const location = useLocation()
  const portal = getCompanyPortal(useParams().companyCode)
  if (loading) return <div className="full-page-state"><LoadingState label="Restoring secure session..." /></div>
  if (!portal) return <Navigate to="/login" replace />
  if (!session) return <Navigate to={companyPath(portal.routeCode, 'login')} state={{ from: location.pathname }} replace />
  return <AppShell />
}

function ProductionWorkspace() {
  const { me, year } = useAppContext()
  const section = new URLSearchParams(useLocation().search).get('tab')
  return <ProductionPage initial={section} key={me.active_company_id+'-'+year} company={me.active_company_id} year={year} permissions={me.permission_codes} />
}

function InventoryWorkspace() {
  const section = new URLSearchParams(useLocation().search).get('tab')
  return <InventoryPage initial={section} />
}

function PortalIndex() {
  const portal = getCompanyPortal(useParams().companyCode)
  const { me } = useAppContext()
  const choices = [
    ['dashboard', ['dashboard.read']],
    ['production', ['production.read', 'production.write']],
    ['inventory', ['inventory.read', 'inventory.write']],
    ['sales', ['sales.read', 'sales.write']],
    ['employees', ['employees.read', 'employees.write', 'payroll.read', 'payroll.write']],
    ['accounting', ['finance.read', 'finance.write', 'reports.read']],
  ] as const
  const destination = choices.find(([, permissions]) => canUseNavigation(me, [...permissions]))?.[0] ?? 'account'
  return <Navigate to={portal ? companyPath(portal.routeCode, destination) : '/login'} replace />
}

function PermissionPage({ permissions, children }: { permissions?: string[]; children: ReactNode }) {
  const { me, basePath } = useAppContext()
  return canUseNavigation(me, permissions) ? children : <Navigate to={`${basePath}/account`} replace />
}

export function App() {
  const { pathname } = useLocation()
  useEffect(() => {
    const portal = getCompanyPortal(pathname.split('/')[1])
    document.title = portal ? portal.companyCode + ' SYS V3 · ' + portal.name : 'CK & AR ERP'
    const icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]') ?? document.createElement('link')
    icon.rel = 'icon'
    icon.href = companyBrand(portal?.companyCode).url
    if (!icon.parentNode) document.head.appendChild(icon)
  }, [pathname])
  return (
    <Suspense fallback={<div className="full-page-state"><LoadingState label="Loading workspace..." /></div>}>
      <Routes>
        <Route path="/catalog" element={<PublicCatalogPage />} />
        <Route path="/login" element={<LoginPage />} />
        <Route path="/:companyCode/login" element={<LoginPage />} />
        <Route path="/:companyCode/reset-password" element={<LoginPage />} />
        <Route path="/:companyCode" element={<ProtectedApp />}>
          <Route index element={<PortalIndex />} />
          <Route path="dashboard" element={<PermissionPage permissions={['dashboard.read']}><DashboardPage /></PermissionPage>} />
          <Route path="production" element={<PermissionPage permissions={['production.read', 'production.write']}><ProductionWorkspace /></PermissionPage>} />
          <Route path="inventory" element={<PermissionPage permissions={['inventory.read', 'inventory.write']}><InventoryWorkspace /></PermissionPage>} />
          <Route path="sales" element={<PermissionPage permissions={['sales.read', 'sales.write']}><SalesPage /></PermissionPage>} />
          <Route path="employees" element={<PermissionPage permissions={['employees.read', 'employees.write', 'payroll.read', 'payroll.write']}><EmployeesPage /></PermissionPage>} />
          <Route path="accounting" element={<PermissionPage permissions={['finance.read', 'finance.write', 'reports.read']}><AccountingPage /></PermissionPage>} />
          <Route path="activity" element={<PermissionPage permissions={['audit.read']}><ActivityPage /></PermissionPage>} />
          <Route path="account" element={<AccountPage />} />
          <Route path="settings" element={<PermissionPage permissions={['system.admin']}><SettingsPage /></PermissionPage>} />
          <Route path="*" element={<NotFoundPage />} />
        </Route>
        <Route path="*" element={<Navigate to="/login" replace />} />
      </Routes>
    </Suspense>
  )
}
