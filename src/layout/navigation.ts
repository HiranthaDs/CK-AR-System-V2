import { BadgeDollarSign, ClipboardList, Factory, Gauge, KeyRound, PackageSearch, Settings, ShoppingCart, Users } from 'lucide-react'
import type { Me } from '../types/api'

export const navItems: Array<{ to: string; label: string; icon: typeof Gauge; permissions?: string[] }> = [
  { to: '/dashboard', label: 'Overview', icon: Gauge, permissions: ['dashboard.read'] },
  { to: '/production', label: 'Production', icon: Factory, permissions: ['production.read', 'production.write'] },
  { to: '/inventory', label: 'Inventory', icon: PackageSearch, permissions: ['inventory.read', 'inventory.write'] },
  { to: '/sales', label: 'Sales', icon: ShoppingCart, permissions: ['sales.read', 'sales.write'] },
  { to: '/employees', label: 'Staff & payroll', icon: Users, permissions: ['employees.read', 'employees.write', 'payroll.read', 'payroll.write'] },
  { to: '/accounting', label: 'Accounting', icon: BadgeDollarSign, permissions: ['finance.read', 'finance.write', 'reports.read'] },
  { to: '/activity', label: 'Activity & audit', icon: ClipboardList, permissions: ['audit.read'] },
  { to: '/account', label: 'Account & security', icon: KeyRound },
  { to: '/settings', label: 'Settings', icon: Settings, permissions: ['system.admin'] },
]

export function canUseNavigation(me: Me, permissions?: string[]) {
  if (!permissions?.length) return true
  const granted = me.permission_codes ?? []
  return granted.includes('system.admin')
    || permissions.some((permission) => granted.includes(permission))
}
