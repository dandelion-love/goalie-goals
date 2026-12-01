import { fireEvent, screen } from '@testing-library/react';

/** Exercise the visible controls a keeper uses, including the safety disclosure. */
export function clickPlayerAction(name: string | RegExp): void {
  if ((name === 'Stop' || name === 'Something hurts') && !screen.queryByRole('button', { name })) {
    fireEvent.click(screen.getByRole('button', { name: 'Stop, report pain' }));
  }
  if (name === 'Set done') {
    fireEvent.click(screen.getByRole('button', { name: 'Finish set' }));
    const input = screen.getByLabelText(/Actual .* completed/) as HTMLInputElement;
    if (!input.value) fireEvent.change(input, { target: { value: '1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm set' }));
    return;
  }
  fireEvent.click(screen.getByRole('button', { name }));
}
