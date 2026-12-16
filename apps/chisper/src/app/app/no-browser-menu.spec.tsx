import React from 'react';
import { render, renderHook, screen } from '@testing-library/react';
import { isTextField, useNoBrowserMenu } from './no-browser-menu';

// a right click on an element: whether its default (the menu of the browser) was prevented
const rightClick = (target: Element) => {
  const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 });
  target.dispatchEvent(event);
  return event.defaultPrevented;
};

const Page = () => {
  useNoBrowserMenu();
  return (
    <div data-testid='panel'>
      <input aria-label='Search' type='search' />
      <input aria-label='Name' />
      <textarea aria-label='Description' />
      <input aria-label='Clip' type='checkbox' />
    </div>
  );
};

describe('useNoBrowserMenu', () => {
  it('a right click shows no menu of the browser but in a field of text', () => {
    render(<Page />);
    expect(rightClick(screen.getByTestId('panel'))).toBe(true);
    expect(rightClick(document.body)).toBe(true);
    expect(rightClick(screen.getByRole('checkbox', { name: 'Clip' }))).toBe(true);
    expect(rightClick(screen.getByRole('searchbox', { name: 'Search' }))).toBe(false);
    expect(rightClick(screen.getByRole('textbox', { name: 'Name' }))).toBe(false);
    expect(rightClick(screen.getByRole('textbox', { name: 'Description' }))).toBe(false);
  });

  it('a menu of ours sees the click not taken yet, before the window', () => {
    const { unmount } = renderHook(useNoBrowserMenu);
    const seen: boolean[] = [];
    const listener = (e: MouseEvent) => seen.push(e.defaultPrevented);
    document.addEventListener('contextmenu', listener);
    expect(rightClick(document.body)).toBe(true);
    expect(seen).toEqual([false]);
    document.removeEventListener('contextmenu', listener);

    unmount();
    expect(rightClick(document.body)).toBe(false);
  });

  it('a field of text: a textarea, an input of text, an editable element', () => {
    const editable = document.createElement('div');
    Object.defineProperty(editable, 'isContentEditable', { value: true });
    expect(isTextField(editable)).toBe(true);
    expect(isTextField(document.createElement('textarea'))).toBe(true);
    expect(isTextField(document.createElement('input'))).toBe(true);
    const range = document.createElement('input');
    range.type = 'range';
    expect(isTextField(range)).toBe(false);
    expect(isTextField(document.createElement('div'))).toBe(false);
    expect(isTextField(null)).toBe(false);
  });
});
