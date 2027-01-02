import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { PopupSelect } from '../components/PopupSelect'

describe('searchable popup select', () => {
  it('filters choices and returns the selected value', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(
      <PopupSelect
        label="Pay model"
        value=""
        onChange={onChange}
        options={[
          { value: 'monthly', label: 'Monthly salary' },
          { value: 'piecework', label: 'Piecework' },
        ]}
      />,
    )

    await user.click(screen.getByRole('button', { name: 'Select an option' }))
    await user.type(screen.getByRole('textbox', { name: 'Search Pay model' }), 'piece')

    expect(screen.queryByRole('option', { name: 'Monthly salary' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('option', { name: 'Piecework' }))
    expect(onChange).toHaveBeenCalledWith('piecework')
  })
})

it('keeps a new label local until confirmed and reuses the filtered option with Enter', async () => {
  const user = userEvent.setup()
  const change = vi.fn()
  render(
    <PopupSelect
      label="Department"
      allowCustom
      value="Stores"
      onChange={change}
      options={[
        { value: 'Stores', label: 'Stores' },
        { value: 'Packing', label: 'Packing' },
      ]}
    />,
  )
  const trigger = screen.getByRole('button', { name: 'Department' })
  await user.click(trigger)
  await user.keyboard('Unconfirmed{Escape}')
  expect(change).not.toHaveBeenCalled()
  expect(trigger).toHaveFocus()
  await user.keyboard('pack{Enter}')
  expect(change).toHaveBeenCalledWith('Packing')
})

it('prefers exact matches and requires confirmation before saving a new master value', async () => {
  const user = userEvent.setup()
  const change = vi.fn()
  const create = vi.fn((raw: string) => Promise.resolve(raw))
  render(
    <PopupSelect
      label="Size"
      value=""
      onChange={change}
      createValue={create}
      createLabel="Save & use"
      options={['112', '12'].map((value) => ({ value, label: value }))}
    />,
  )
  const trigger = screen.getByRole('button', { name: 'Size' })
  await user.click(trigger)
  await user.keyboard('12{Enter}')
  expect(change).toHaveBeenCalledWith('12')
  await user.click(trigger)
  await user.keyboard('15{Enter}')
  expect(screen.getByRole('textbox', { name: 'New Size' })).toHaveFocus()
  expect(create).not.toHaveBeenCalled()
  await user.keyboard('{Enter}')
  expect(create).toHaveBeenCalledWith('15')
  expect(change).toHaveBeenCalledWith('15')
})
