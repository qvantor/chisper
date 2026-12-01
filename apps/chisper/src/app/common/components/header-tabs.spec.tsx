import { fireEvent, render, screen } from '@testing-library/react';
import { theme } from '@chisper/ui-kit';
import { cssColor } from '@chisper/ui-kit/test-utils';
import { HeaderTabs } from './header-tabs';

const { colors } = theme;

const OPTIONS = [
  { value: 'all', label: 'All', name: 'All presets' },
  { value: 'favorites', label: 'Favorites' },
  { value: 'recent', label: 'Recent' },
];

// the radios are those of ChoiceKeys (choice-keys.spec): their look here
describe('HeaderTabs', () => {
  it('checks the tab of the value: a white key with a dark label, as the selected tab of a section', () => {
    const { rerender } = render(
      <HeaderTabs aria-label='Lists' options={OPTIONS} value='all' onChange={jest.fn()} />
    );
    const checked = () =>
      screen.getAllByRole('radio').map((tab) => tab.getAttribute('aria-checked') === 'true');
    expect(checked()).toEqual([true, false, false]);
    const chosen = getComputedStyle(screen.getByRole('radio', { name: 'All presets' }));
    expect(chosen.backgroundColor).toBe(cssColor(colors.white));
    expect(chosen.color).toBe(cssColor(colors.primaryDarkMediumContrast));
    expect(getComputedStyle(screen.getByRole('radio', { name: 'Favorites' })).color).toBe(
      cssColor(colors.white)
    );

    rerender(<HeaderTabs aria-label='Lists' options={OPTIONS} value='recent' onChange={jest.fn()} />);
    expect(checked()).toEqual([false, false, true]);
  });

  it('keeps the focus where it is on a press (the QWERTY keys go on playing)', () => {
    render(<HeaderTabs aria-label='Lists' options={OPTIONS} value='all' onChange={jest.fn()} />);
    expect(fireEvent.mouseDown(screen.getByRole('radio', { name: 'Favorites' }))).toBe(false);
  });
});
