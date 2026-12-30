import { useState } from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { Dialog } from '../components/Dialog'
import { Pagination, SearchBox, Tabs } from '../components/UI'

afterEach(cleanup)

function Controls() {
  const [tab, setTab] = useState('A')
  const [search, setSearch] = useState('')
  return <>
    <Tabs ariaLabel="Sections" value={tab} onChange={setTab} items={['A','B','C'].map(value=>({value,label:value}))}/>
    <SearchBox value={search} onChange={setSearch} placeholder="Search orders" />
  </>
}

it('keeps one active keyboard tab and returns focus to the cleared search', async () => {
  const user = userEvent.setup()
  render(<Controls/>)
  await user.tab()
  await user.keyboard('{ArrowLeft}')
  expect(screen.getByRole('tab', { name: 'C', selected: true })).toHaveFocus()
  await user.keyboard('{Home}{ArrowRight}')
  expect(screen.getByRole('tab', { name: 'B', selected: true })).toHaveFocus()
  await user.tab()
  const field = screen.getByRole('textbox')
  expect(field).toHaveFocus()
  await user.type(field, 'batch')
  await user.click(screen.getByRole('button', { name: /Clear Search orders/ }))
  expect(field).toHaveValue('')
  expect(field).toHaveFocus()
})

it('clears a search before closing the upper dialog and keeps the parent locked', async () => {
  const user = userEvent.setup()
  const close = vi.fn()
  function Nested() {
    const [open, setOpen] = useState(false)
    return <Dialog open title="Outer" onClose={close}>
      <button onClick={()=>setOpen(true)}>Select</button>
      <Dialog open={open} title="Inner" onClose={()=>setOpen(false)}><Controls/></Dialog>
    </Dialog>
  }
  render(<Nested/>)
  await user.click(screen.getByText('Select'))
  await user.type(screen.getByRole('textbox'), 'abc{Escape}')
  expect(screen.getByRole('textbox')).toHaveValue('')
  await user.keyboard('{Escape}')
  expect(screen.queryByRole('dialog', { name: 'Inner' })).toBeNull()
  expect(document.body).toHaveClass('dialog-open')
  expect(screen.getByText('Select')).toHaveFocus()
  expect(close).not.toHaveBeenCalled()
  await user.keyboard('{Escape}')
  expect(close).toHaveBeenCalledOnce()
})

it('accepts only in-range page jumps', async () => {
  const user = userEvent.setup()
  const change = vi.fn()
  render(<Pagination page={1} pages={5} total={100} onChange={change} />)
  const jump = screen.getByRole('spinbutton', { name: 'Go to page' })
  await user.clear(jump)
  await user.type(jump,'6{Enter}')
  expect(change).not.toHaveBeenCalled()
  await user.clear(jump)
  await user.type(jump,'4{Enter}')
  expect(change).toHaveBeenCalledWith(4)
})
