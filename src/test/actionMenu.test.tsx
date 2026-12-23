import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ActionMenu } from '../components/ActionMenu'
import { Button } from '../components/UI'

afterEach(cleanup)

describe('row action menu', () => {
  it('focuses the first available action and restores focus on Escape', async () => {
    const user = userEvent.setup()
    render(<ActionMenu><Button disabled>Unavailable</Button><Button>View</Button></ActionMenu>)
    const trigger = screen.getByRole('button', { name: 'Actions' })
    trigger.focus()
    await user.keyboard('{Enter}')
    expect(screen.getByRole('button', { name: 'View' })).toHaveFocus()
    await user.keyboard('{Escape}')
    expect(trigger).toHaveFocus()
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
  })

  it('keeps all actions in one menu and closes after the selected action', async () => {
    const user = userEvent.setup()
    const onEdit = vi.fn()
    render(
      <ActionMenu>
        <Button variant="ghost" onClick={onEdit}>Edit</Button>
        <Button variant="ghost">Reverse</Button>
        <Button variant="ghost" disabled>Deactivate</Button>
      </ActionMenu>,
    )

    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Actions' }))
    expect(screen.getByRole('button', { name: 'Edit' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Reverse' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Deactivate' })).toBeDisabled()

    await user.click(screen.getByRole('button', { name: 'Edit' }))
    expect(onEdit).toHaveBeenCalledOnce()
    expect(screen.queryByRole('button', { name: 'Reverse' })).not.toBeInTheDocument()
  })
})
