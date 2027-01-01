import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { SearchSelect } from '../components/SearchSelect'
import { TransactionDialog } from '../components/TransactionDialog'
import { Field } from '../components/UI'

afterEach(cleanup)

it('searches eligible options, preserves native IDs and dismisses search before the transaction', async () => {
  const user = userEvent.setup()
  const close = vi.fn()
  const submit = vi.fn()
  render(
    <TransactionDialog open title="Register machine" onClose={close} summary="Machine type">
      <form
        aria-label="Machine"
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        <Field label="Type">
          <SearchSelect name="type" required>
            <option value="">Choose</option>
            <option disabled value="old">
              Old dryer
            </option>
            <option value="hop">Hopper Dryer</option>
            <option value="mill">Crusher</option>
          </SearchSelect>
        </Field>
      </form>
    </TransactionDialog>,
  )
  await user.click(screen.getByRole('button', { name: 'Search options' }))
  await user.keyboard('dryer{Escape}')
  expect(close).not.toHaveBeenCalled()
  await user.click(screen.getByRole('button', { name: 'Search options' }))
  await user.keyboard('dryer{Enter}')
  expect(submit).not.toHaveBeenCalled()
  expect(new FormData(screen.getByRole<HTMLFormElement>('form')).get('type')).toBe('hop')
  await user.keyboard('{Escape}')
  expect(close).toHaveBeenCalledOnce()
})
