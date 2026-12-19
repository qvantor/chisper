import { fireEvent, render, screen } from '@testing-library/react';
import { Checkbox } from './index';

describe('Checkbox', () => {
  it('is a checkbox of its own where it is named: a click or a key checks it', () => {
    const onChange = jest.fn();
    const { rerender } = render(<Checkbox checked={false} onChange={onChange} aria-label='Select “Pad”' />);
    const box = screen.getByRole('checkbox', { name: 'Select “Pad”' });
    expect(getComputedStyle(box).width).toBe('14px');
    expect(box.getAttribute('aria-checked')).toBe('false');
    expect(box.getAttribute('tabindex')).toBe('0');
    fireEvent.click(box);
    expect(onChange).toHaveBeenLastCalledWith(true);
    rerender(<Checkbox checked onChange={onChange} aria-label='Select “Pad”' size={18} />);
    expect(box.getAttribute('aria-checked')).toBe('true');
    expect(getComputedStyle(box).width).toBe('18px');
    fireEvent.keyDown(box, { key: ' ' });
    expect(onChange).toHaveBeenLastCalledWith(false);
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledTimes(3);
    fireEvent.keyDown(box, { key: 'a' });
    expect(onChange).toHaveBeenCalledTimes(3);
  });

  it('is the light of a key without a name: no checkbox of its own', () => {
    render(<Checkbox checked />);
    expect(screen.queryByRole('checkbox')).toBeNull();
  });
});
