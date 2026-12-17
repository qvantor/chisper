import { editTokenIds, getEditToken, removeEditTokens, setEditToken } from './edit-tokens';

describe('edit tokens', () => {
  it('lists the presets saved from this browser, the newest first', () => {
    expect(editTokenIds()).toEqual([]);
    setEditToken('a', 'token-a');
    setEditToken('b', 'token-b');
    expect(editTokenIds()).toEqual(['b', 'a']);
  });

  it('stores tokens per preset', () => {
    setEditToken('a', 'token-a');
    setEditToken('b', 'token-b');
    expect(getEditToken('a')).toBe('token-a');
    expect(getEditToken('b')).toBe('token-b');
    expect(getEditToken('c')).toBeUndefined();
    expect(JSON.parse(localStorage.getItem('presetEditTokens') ?? '')).toEqual({
      a: 'token-a',
      b: 'token-b',
    });
  });

  it.each(['not json', 'null', '"string"'])('treats %s in storage as no tokens', (raw) => {
    localStorage.setItem('presetEditTokens', raw);
    expect(getEditToken('a')).toBeUndefined();
    setEditToken('a', 'token');
    expect(getEditToken('a')).toBe('token');
  });

  it('forgets the tokens of presets that are gone, keeping the order of the others', () => {
    setEditToken('a', 'token-a');
    setEditToken('b', 'token-b');
    setEditToken('c', 'token-c');
    removeEditTokens(['b', 'x']);
    expect(editTokenIds()).toEqual(['c', 'a']);
    expect(getEditToken('b')).toBeUndefined();
  });
});
