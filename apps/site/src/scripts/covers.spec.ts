import { watchCovers } from './covers';

// a picture as jsdom has it: not loaded yet (no pixels), unless told it loaded or failed
const cover = (fallback?: string) =>
  `<span class="cover"><img src="https://packs.example/a.webp"${fallback ? ` data-fallback="${fallback}"` : ''} /></span>`;

const loaded = (image: HTMLImageElement) => Object.defineProperty(image, 'naturalWidth', { value: 600 });
// done loading with no pixels: it failed
const failedEarly = (image: HTMLImageElement) =>
  Object.defineProperties(image, {
    complete: { value: true },
    currentSrc: { value: image.src },
  });
// a lazy picture below the fold: no request yet, which a browser may call complete
const deferred = (image: HTMLImageElement) =>
  Object.defineProperties(image, { complete: { value: true }, currentSrc: { value: '' } });

describe('watchCovers', () => {
  it('takes the picture from the site where the bucket fails, then hides it', () => {
    document.body.innerHTML = cover('/files/packs/a.webp');
    const image = document.querySelector('img') as HTMLImageElement;
    loaded(image);
    expect(watchCovers()).toBe(1);
    expect(image.getAttribute('src')).toBe('https://packs.example/a.webp');
    image.dispatchEvent(new Event('error'));
    expect(image.getAttribute('src')).toBe('/files/packs/a.webp');
    expect(image.dataset.fallback).toBeUndefined();
    expect(image.hidden).toBe(false);
    image.dispatchEvent(new Event('error'));
    expect(image.hidden).toBe(true);
  });

  it('takes a picture that failed before the script ran', () => {
    document.body.innerHTML = cover('/files/packs/a.webp') + cover();
    const [first, second] = [...document.querySelectorAll('img')];
    failedEarly(first);
    failedEarly(second);
    watchCovers();
    expect(first.getAttribute('src')).toBe('/files/packs/a.webp');
    expect(second.hidden).toBe(true);
  });

  it('leaves a lazy picture whose request hasn’t started', () => {
    document.body.innerHTML = cover('/files/packs/a.webp') + cover();
    const [first, second] = [...document.querySelectorAll('img')];
    deferred(first);
    deferred(second);
    watchCovers();
    expect(first.getAttribute('src')).toBe('https://packs.example/a.webp');
    expect(first.dataset.fallback).toBe('/files/packs/a.webp');
    expect(second.hidden).toBe(false);
  });

  it('leaves a picture that loaded, and the pictures of no cover', () => {
    document.body.innerHTML = `${cover('/files/packs/a.webp')}<img src="/logo.png" />`;
    const [image, other] = [...document.querySelectorAll('img')];
    loaded(image);
    failedEarly(image);
    failedEarly(other);
    expect(watchCovers()).toBe(1);
    expect(image.getAttribute('src')).toBe('https://packs.example/a.webp');
    expect(other.hidden).toBe(false);
  });
});
