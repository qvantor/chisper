import toast from 'react-hot-toast';
import {
  clearUrlPresetId,
  clipUrl,
  getUrlClipId,
  getUrlPackSlug,
  getUrlPresetId,
  presetUrl,
  publicUrl,
  setUrlClipId,
  setUrlPackSlug,
  setUrlPresetId,
  shareClip,
  sharePreset,
} from './url';

describe('url', () => {
  it('reads the preset id from the search params', () => {
    expect(getUrlPresetId()).toBeNull();
    window.history.replaceState(null, '', '/?preset=abc');
    expect(getUrlPresetId()).toBe('abc');
  });

  it('builds a preset url without other params', () => {
    window.history.replaceState(null, '', '/synth?osc1-u=3#x');
    expect(presetUrl('a b')).toBe(`${window.location.origin}/synth?preset=a+b`);
  });

  it('replaces the url with the preset id', () => {
    window.history.replaceState(null, '', '/?osc1-u=3');
    const length = window.history.length;
    setUrlPresetId('xyz');
    expect(window.location.search).toBe('?preset=xyz');
    expect(window.history.length).toBe(length);
  });

  it('clears the preset id and the legacy params', () => {
    window.history.replaceState(null, '', '/synth?preset=xyz&osc1-u=3');
    const length = window.history.length;
    clearUrlPresetId();
    expect(window.location.pathname).toBe('/synth');
    expect(window.location.search).toBe('');
    expect(window.history.length).toBe(length);
  });

  it('keeps the clip of the track beside the preset', () => {
    window.history.replaceState(null, '', '/?clip=c1&osc1-u=3');
    setUrlPresetId('p1');
    expect(window.location.search).toBe('?preset=p1&clip=c1');
    expect(getUrlClipId()).toBe('c1');
    clearUrlPresetId();
    expect(window.location.search).toBe('?clip=c1');
    setUrlPresetId('p2');
    setUrlClipId('c2');
    expect(window.location.search).toBe('?preset=p2&clip=c2');
    setUrlClipId(null);
    expect(window.location.search).toBe('?preset=p2');
  });

  it('keeps the pack the browser shows beside the preset and the clip, the links of a preset or a clip without it', () => {
    window.history.replaceState(null, '', '/?preset=p1&osc1-u=3');
    setUrlPackSlug('retro-sounds');
    expect(window.location.search).toBe('?preset=p1&pack=retro-sounds');
    expect(getUrlPackSlug()).toBe('retro-sounds');
    setUrlPresetId('p2');
    setUrlClipId('c1');
    expect(window.location.search).toBe('?preset=p2&clip=c1&pack=retro-sounds');
    expect(presetUrl('p2')).toBe(`${window.location.origin}/?preset=p2`);
    expect(clipUrl('c1', 'p2')).toBe(`${window.location.origin}/?preset=p2&clip=c1`);
    clearUrlPresetId();
    expect(window.location.search).toBe('?clip=c1&pack=retro-sounds');
    setUrlPackSlug(null);
    expect(window.location.search).toBe('?clip=c1');
    expect(getUrlPackSlug()).toBeNull();
    // an empty one is none
    window.history.replaceState(null, '', '/?pack=');
    expect(getUrlPackSlug()).toBeNull();
    window.history.replaceState(null, '', '/');
  });

  it('builds a link to a clip with a preset or without one', () => {
    window.history.replaceState(null, '', '/?preset=x');
    expect(clipUrl('c1', 'p1')).toBe(`${window.location.origin}/?preset=p1&clip=c1`);
    expect(clipUrl('c1', null)).toBe(`${window.location.origin}/?clip=c1`);
  });

  describe('a path of repeated slashes', () => {
    // a relative `//` is another origin to jsdom: the page is set by its whole url
    const open = (path: string) => window.history.replaceState(null, '', `${window.location.origin}${path}`);
    afterEach(() => window.history.replaceState(null, '', '/'));

    it('replaces the url with the preset id and the path as one slash', () => {
      open('//?preset=old&clip=c1');
      const length = window.history.length;
      expect(() => setUrlPresetId('p1')).not.toThrow();
      expect(window.location.pathname).toBe('/');
      expect(window.location.search).toBe('?preset=p1&clip=c1');
      expect(window.history.length).toBe(length);
    });

    it('clears the preset id, each run of slashes of the path as one', () => {
      open('//synth//a?preset=x&osc1-u=3');
      clearUrlPresetId();
      expect(window.location.pathname).toBe('/synth/a');
      expect(window.location.search).toBe('');
    });

    it('builds the links of a preset and a clip', () => {
      open('//');
      expect(presetUrl('p1')).toBe(`${window.location.origin}/?preset=p1`);
      expect(clipUrl('c1', 'p1')).toBe(`${window.location.origin}/?preset=p1&clip=c1`);
    });

    it('gives the public url of a page', () => {
      expect(publicUrl('https://chisper.qvantor.org//?preset=p1&utm_source=x#h')).toBe(
        'https://chisper.qvantor.org/?preset=p1'
      );
      expect(publicUrl('https://chisper.qvantor.org/?pack=retro&fbclid=X&clip=c1')).toBe(
        'https://chisper.qvantor.org/?clip=c1&pack=retro'
      );
    });
  });

  describe('sharePreset', () => {
    const writeText = jest.fn();
    beforeEach(() => {
      Object.assign(navigator, { clipboard: { writeText } });
    });

    it('copies the preset url', async () => {
      writeText.mockResolvedValue(undefined);
      await sharePreset('id1');
      expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/?preset=id1`);
      expect(toast.success).toHaveBeenCalled();
    });

    it('copies the link to a clip', async () => {
      writeText.mockResolvedValue(undefined);
      await shareClip('c1', 'p1');
      expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/?preset=p1&clip=c1`);
    });

    it('shows an error when the clipboard is unavailable', async () => {
      writeText.mockRejectedValue(new Error('denied'));
      await sharePreset('id1');
      expect(toast.error).toHaveBeenCalledWith('Could not copy the link');
    });
  });
});
