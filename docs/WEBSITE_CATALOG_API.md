# Website Catalog API

This is the recommended integration for public and partner websites. It is hosted by Supabase, reads the same live catalogue maintained in CK SYS, and works from browser JavaScript without a separate website backend.

## Create the link

1. Sign in to CK SYS as a CK company administrator.
2. Open **Settings**.
3. At the bottom, find **Future & partner websites · Live Catalog API**.
4. Select **Enable website API**.
5. Copy the **Public website data URL** or the generated JavaScript example.

The URL has this form:

```text
https://PROJECT.supabase.co/functions/v1/website-catalog?catalog_id=CATALOG_ID
```

The catalog ID is already inside the link. Do not send an API key, Authorization header, or Supabase key.

## Plain HTML / JavaScript

```html
<div id="products"></div>
<script>
  const CATALOG_URL = 'PASTE_THE_PUBLIC_WEBSITE_DATA_URL_HERE'

  async function loadCatalog() {
    const response = await fetch(CATALOG_URL)
    if (!response.ok) throw new Error('Catalog unavailable')
    const catalog = await response.json()

    const cards = catalog.items.map((product) => {
      const card = document.createElement('article')
      const title = document.createElement('h2')
      const description = document.createElement('p')
      title.textContent = product.name
      description.textContent = product.description || ''
      if (product.image_url) {
        const image = document.createElement('img')
        image.src = product.image_url
        image.alt = product.name
        image.loading = 'lazy'
        card.append(image)
      }
      card.append(title, description)
      return card
    })
    document.querySelector('#products').replaceChildren(...cards)
  }

  loadCatalog().catch(console.error)
</script>
```

The example uses DOM text nodes instead of `innerHTML`, so product text cannot inject markup. Frameworks such as React also escape text values by default.

## React

```tsx
import { useEffect, useState } from 'react'

const CATALOG_URL = 'PASTE_THE_PUBLIC_WEBSITE_DATA_URL_HERE'

export function Products() {
  const [catalog, setCatalog] = useState(null)
  const [error, setError] = useState('')

  useEffect(() => {
    fetch(CATALOG_URL)
      .then((response) => {
        if (!response.ok) throw new Error('Catalog unavailable')
        return response.json()
      })
      .then(setCatalog)
      .catch((reason) => setError(reason instanceof Error ? reason.message : 'Catalog unavailable'))
  }, [])

  if (error) return <p>{error}</p>
  if (!catalog) return <p>Loading products…</p>

  return catalog.items.map((product) => (
    <article key={product.id}>
      {product.image_url ? <img src={product.image_url} alt={product.name} loading="lazy" /> : null}
      <h2>{product.name}</h2>
      <p>{product.description}</p>
    </article>
  ))
}
```

## Response contract

```json
{
  "api_version": "2.0",
  "catalog_id": "40000000-0000-4000-8000-000000000004",
  "generated_at": "2026-11-19T12:00:00.000Z",
  "company": {
    "code": "CK",
    "name": "CK Plastics"
  },
  "items": [
    {
      "id": "…",
      "sku": "…",
      "name": "Frame Stand",
      "category": "Frame Stand",
      "type": "Double Side Stand",
      "image_url": "https://…",
      "images": [],
      "description": "Short product description",
      "colours": "Blue, Green",
      "dimensions": "24 in",
      "material": null,
      "specifications": null,
      "packaging": null
    }
  ]
}
```

## CK customer website

The separate HTML, CSS and JS entry point at `/catalog/` uses `GET /api/v1/public/catalog` on the same origin. It needs no partner link. It returns the same product fields, with `catalog_id` set to `public` and no company object. The page reloads data on return to the tab and every minute while visible. Link directly with `/catalog/?product=<id>`.

- After approval, apply `20261231121500_ck_public_catalog.sql` with the updated server and web build. Keep the existing Supabase secret on the Node server. The guest order route is retired. Update any partner consumers of the old pricing or contact fields before switching versions.
- In CK Product Master, review public text, SKU and photos for sensitive information, then select **Show in Public Catalogue** and save. All products start private. Only active finished products assigned to active CK appear. Shared, unassigned and AR items stay excluded. Enter colours separated by commas.
- Public photo URLs use the existing public Storage bucket and ERP upload paths. Removing approval removes the listing. Anyone who already has a public image URL may still access that file. Keep private media out of the bucket.
- The WhatsApp destination is in `catalog/enquiry.js`. Customers review and send the message themselves.
- For local verification use `npm run dev` with an isolated database and run `node scripts/check-catalog.mjs` with Playwright Chromium or set `CHROME_PATH`. The browser checks intercept the catalogue response. Run `supabase/tests/035_ck_public_catalog.sql` on a migrated test database for the ERP lifecycle checks.

## Security and lifecycle

- The link is intentionally public and read-only. Anyone with it can read the published company name and catalogue.
- It cannot read private ERP tables or write to the database.
- **Regenerate public link** invalidates the old URL and creates a replacement.
- **Disable website API** makes the current URL return `404` immediately.
- Never place `SUPABASE_SECRET_KEY` or any service-role key in a website, repository, or browser environment.
