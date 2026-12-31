/* global window, document */
// Run against the local Vite server. Fixtures stay in the browser context.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'

const url = new URL('/catalog/', process.env.CATALOG_ORIGIN || 'http://localhost:5173')
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH })
try {
  const page = await browser.newPage()
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const items = ['Hanger Clip', 'Head Clip', 'Frame Stand', 'Hanger Clip'].map((category, index) => ({
    id: String(index),
    category,
    name: ['Crocodile Clip', 'Salon Clip', 'Photo Stand', 'Small Clip'][index],
    sku: 'CK-0' + index,
    colours: 'Blue, Green & White',
    image_url: index === 2 ? null : '/catalog/hero.webp',
    images: index === 0 ? ['/catalog/logo.png'] : [],
    material: 'PP',
  }))
  let result = { api_version: '2.0', items }
  await page.route('**/api/v1/public/catalog', (route) =>
    route.fulfill({ json: result, status: result ? 200 : 503 }),
  )
  await page.addInitScript(() => {
    window.open = (url) => {
      window.draft = url
    }
  })
  await page.goto(url.href)
  const cards = page.locator('.card')
  await cards.first().waitFor()
  for (const width of [1440, 820, 390, 320]) {
    await page.setViewportSize({ width, height: 900 })
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width)
    if (process.env.CATALOG_PREVIEW)
      await page.screenshot({ path: process.env.CATALOG_PREVIEW + width + '.png', fullPage: true })
  }
  await page.getByRole('searchbox').fill('ck-03')
  assert.equal(await cards.count(), 1)
  await page.getByRole('searchbox').fill('')
  await page.locator('#filters').getByText('Hanger Clip').click()
  assert.equal(await cards.count(), 2)
  await cards.first().click()
  await page.getByLabel('Show photo 2').click()
  assert.match(await page.locator('.large img').getAttribute('src'), /logo/)
  await page.getByLabel('Colour').selectOption({ label: 'Green & White' })
  await page.getByLabel('Quantity').fill('72')
  await page.getByRole('button', { name: 'Enquire on WhatsApp' }).click()
  const draft = new URL(await page.evaluate(() => window.draft))
  assert.equal(draft.origin + draft.pathname, 'https://wa.me/94712374024')
  assert.equal(
    draft.searchParams.get('text'),
    [
      'Hello CK Plastic,',
      '',
      'I would like to enquire about the following product:',
      '',
      'Product: Crocodile Clip',
      'Product Code: CK-00',
      'Category: Hanger Clip',
      'Selected Colour: Green & White',
      'Required Quantity: 72',
      'Product Link: ' + url.href + '?product=0',
      '',
      'Please provide more information about availability and pricing.',
      '',
      'Thank you.',
    ].join('\n'),
  )
  await page.reload()
  await page.getByRole('heading', { name: 'Crocodile Clip' }).waitFor()
  assert.equal(await page.locator('dialog').evaluate((el) => el.scrollWidth === el.clientWidth), true)
  await page.locator('.related').first().click()
  await page.getByRole('heading', { name: 'Small Clip' }).waitFor()
  await page.getByRole('button', { name: 'Enquire on WhatsApp' }).click()
  assert.doesNotMatch(
    await page.evaluate(() => decodeURIComponent(window.draft)),
    /Selected Colour|Required Quantity/,
  )
  await page.keyboard.press('Escape')
  assert.equal(page.url(), url.href)
  result = null
  await page.reload()
  await page.getByText('Try again').waitFor()
  result = { api_version: '2.0', items: [] }
  await page.getByText('Try again').click()
  await page.getByText(/No products are published/).waitFor()
  console.log('Catalogue browser checks passed')
} finally {
  await browser.close()
}
