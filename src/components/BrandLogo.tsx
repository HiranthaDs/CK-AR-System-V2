import type { ComponentPropsWithoutRef } from 'react'
import { companyBrand } from '../lib/brand'

export function BrandLogo({ alt, code, ...props }: ComponentPropsWithoutRef<'img'> & { code?: string }) {
  const brand = companyBrand(code)
  return <img {...props} data-brand={brand.code} src={brand.url} alt={alt ?? (brand.code === 'AR' ? 'AR' : 'CK Plastic')} draggable={false} />
}
