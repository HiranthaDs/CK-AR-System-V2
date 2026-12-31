/* global document, location, window, history, URL, fetch, AbortSignal, setInterval */
import { enquiry, whatsapp } from './enquiry.js'

// Render hosts the static site separately. Its SPA rewrite returns HTML for /api/*.
const apiBase = (import.meta.env.VITE_API_URL || '/api/v1').trim().replace(/\/$/, '')
const catalogUrl = location.hostname === 'ck-ar-system-v2.onrender.com' && apiBase === '/api/v1'
  ? 'https://ck-ar-system-v2-api.onrender.com/api/v1/public/catalog'
  : apiBase + '/public/catalog'

const find = (selector) => document.querySelector(selector)
const search = find('input')
const dialog = find('dialog')
const menu = find('#categories')
const filters = find('#filters')
const status = find('#status')
const grid = find('#grid')
let items = []
let category = ''
let loading = false
let ready = false

function node(tag, text, className) {
  const element = document.createElement(tag)
  if (text) element.textContent = text
  if (className) element.className = className
  return element
}

function photos(item) {
  return [...new Set([item.image_url, ...(item.images || [])].filter(Boolean))]
}

function photo(url, alt) {
  const placeholder = node('span', 'Photo unavailable', 'fallback')
  if (!url) return placeholder
  const image = node('img')
  image.alt = alt
  image.loading = 'lazy'
  image.onerror = () => image.replaceWith(placeholder)
  image.src = url
  return image
}

function productLink(product) {
  const url = new URL('/catalog/', location.origin)
  url.searchParams.set('product', product.id)
  return url.href
}

function productAnchor(item, className) {
  const link = node('a', '', className)
  link.href = productLink(item)
  link.onclick = (event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    history.pushState({}, '', link.href)
    showProduct()
  }
  return link
}

function card(item) {
  const link = productAnchor(item, 'card')
  const media = node('div', '', 'media')
  media.append(photo(photos(item)[0], ''), node('small', item.sku))
  link.append(media, node('strong', item.name), node('span', item.category), node('b', 'View details ↗'))
  return link
}

function toggleMenu(open) {
  menu.hidden = !open
  find('#menu').setAttribute('aria-expanded', String(open))
}

function renderGrid() {
  const term = search.value.trim().toLowerCase()
  const results = items.filter(
    (p) =>
      (!category || p.category === category) &&
      [p.name, p.sku, p.category, p.type, p.colours, p.material, p.description]
        .join(' ')
        .toLowerCase()
        .includes(term),
  )
  grid.replaceChildren(...results.map(card))
  if (!ready) return
  status.textContent = !items.length
    ? 'No products are published yet. Please check back soon.'
    : !results.length
      ? 'No products found. Try another search or category.'
      : ''
  if (new URL(location.href).searchParams.has('product') && !dialog.open) {
    status.textContent = 'This product is no longer available.'
  }
  const unavailable = new URL(location.href).searchParams.has('product') && !dialog.open
  if (unavailable || (!results.length && (term || category))) {
    const reset = node('button', unavailable ? 'View all products' : 'Clear filters')
    reset.onclick = () => {
      search.value = ''
      history.replaceState({}, '', '/catalog/')
      chooseCategory('')
    }
    status.append(' ', reset)
  }
}

function chooseCategory(value) {
  category = value
  for (const button of filters.children)
    button.setAttribute('aria-pressed', String(button.value === category))
  renderGrid()
}

function renderFilters() {
  const categories = ['', ...new Set(items.map((item) => item.category))]
  for (const parent of [filters, menu]) {
    parent.replaceChildren(
      ...categories.map((value) => {
        const button = node('button', value || 'All products')
        button.value = value
        button.onclick = () => {
          chooseCategory(value)
          toggleMenu(false)
          if (parent === menu) find('#products').scrollIntoView()
        }
        return button
      }),
    )
  }
  chooseCategory(categories.includes(category) ? category : '')
}

function gallery(item) {
  const panel = node('div')
  const urls = photos(item)
  const main = node('div', '', 'media large')
  const thumbs = node('div', '', 'thumbs')
  main.append(photo(urls[0], item.name))
  if (urls.length > 1)
    urls.forEach((url, index) => {
      const button = node('button')
      button.setAttribute('aria-label', 'Show photo ' + (index + 1))
      button.append(photo(url, ''))
      button.onclick = () => main.replaceChildren(photo(url, item.name))
      thumbs.append(button)
    })
  panel.append(main, thumbs)
  return panel
}

function enquiryForm(item) {
  const form = node('form')
  const colours = (item.colours || '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean)
  const colour = node('select')
  if (colours.length) {
    const label = node('label', 'Colour')
    const optional = node('option', 'Any colour')
    optional.value = ''
    colour.append(optional, ...colours.map((value) => node('option', value)))
    label.append(colour)
    form.append(label)
  }
  const quantity = node('input')
  quantity.type = 'number'
  quantity.min = '1'
  quantity.max = '999999999'
  quantity.placeholder = 'Optional'
  const label = node('label', 'Quantity')
  label.append(quantity)
  const submit = node('button', 'Enquire on WhatsApp')
  submit.prepend(find('#contact svg').cloneNode(true))
  form.append(label, submit)
  form.onsubmit = (event) => {
    event.preventDefault()
    window.open(
      enquiry(item, colour.value, quantity.value, productLink(item)),
      '_blank',
      'noopener,noreferrer',
    )
  }
  return form
}

function showProduct() {
  const id = new URL(location.href).searchParams.get('product')
  const item = items.find((p) => p.id === id)
  const detail = find('#detail')
  if (!item) {
    dialog.close()
    detail.replaceChildren()
    renderGrid()
    if (id && ready) find('#products').scrollIntoView()
    return
  }
  const info = node('section')
  const title = node('h2', item.name)
  title.id = 'name'
  info.append(node('small', item.category + ' · ' + item.sku), title)
  if (item.description) info.append(node('p', item.description))
  const specs = node('dl')
  for (const [label, value] of Object.entries({
    Type: item.type,
    Material: item.material,
    Dimensions: item.dimensions,
    Specifications: item.specifications,
    Packaging: item.packaging,
  })) {
    if (value) specs.append(node('dt', label), node('dd', value))
  }
  info.append(specs, enquiryForm(item))
  const related = items.filter((other) => other.id !== id && other.category === item.category).slice(0, 3)
  if (related.length) {
    info.append(node('h3', 'Related products'))
    for (const other of related) {
      const link = productAnchor(other, 'related')
      link.textContent = other.name + ' ↗'
      info.append(link)
    }
  }
  detail.replaceChildren(gallery(item), info)
  if (!dialog.open) dialog.showModal()
  dialog.scrollTop = 0
  find('#close').focus()
}

async function refresh() {
  if (loading) return
  loading = true
  find('#retry').hidden = true
  if (!ready) status.textContent = 'Loading products…'
  try {
    const response = await fetch(catalogUrl, {
      cache: 'no-store',
      credentials: 'omit',
      signal: AbortSignal.timeout(60000),
    })
    if (!response.ok) throw new Error()
    const data = await response.json()
    if (data.api_version !== '2.0' || !Array.isArray(data.items)) throw new Error()
    if (ready && JSON.stringify(items) === JSON.stringify(data.items)) return
    items = data.items
    ready = true
    renderFilters()
    showProduct()
  } catch {
    ready = false
    items = []
    dialog.close()
    find('#detail').replaceChildren()
    renderFilters()
    status.textContent = 'We couldn’t load the catalogue. Please check your connection.'
    find('#retry').hidden = false
  } finally {
    loading = false
  }
}

function dismiss() {
  history.replaceState({}, '', '/catalog/')
  dialog.close()
  renderGrid()
}
find('#close').onclick = dismiss
dialog.oncancel = dismiss
dialog.onclick = (event) => {
  if (event.target === dialog) dismiss()
}
find('#menu').onclick = () => toggleMenu(menu.hidden)
document.addEventListener('click', (event) => {
  if (!event.target.closest('.brand')) toggleMenu(false)
})
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') toggleMenu(false)
})
find('#contact').href = whatsapp
find('#retry').onclick = refresh
search.oninput = renderGrid
search.onkeydown = (event) => {
  if (event.key === 'Enter') {
    search.blur()
    find('#products').scrollIntoView()
  }
}
window.addEventListener('popstate', showProduct)
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refresh()
})
setInterval(() => {
  if (!document.hidden) refresh()
}, 60000)
refresh()
