import { releaseLink } from './release';

// the module as a build with that NX_PUBLIC_RELEASE has it (webpack inlines the variable)
const releaseOf = async (value: string | undefined) => {
  const before = process.env['NX_PUBLIC_RELEASE'];
  if (value === undefined) delete process.env['NX_PUBLIC_RELEASE'];
  else process.env['NX_PUBLIC_RELEASE'] = value;
  try {
    let release: string | null = null;
    await jest.isolateModulesAsync(async () => {
      ({ RELEASE: release } = await import('./release'));
    });
    return release;
  } finally {
    if (before === undefined) delete process.env['NX_PUBLIC_RELEASE'];
    else process.env['NX_PUBLIC_RELEASE'] = before;
  }
};

describe('release', () => {
  it('is NX_PUBLIC_RELEASE of the build: a version, a sha; none where it is empty or not set', async () => {
    expect(await releaseOf('0.2.0')).toBe('0.2.0');
    expect(await releaseOf('abcdef1')).toBe('abcdef1');
    expect(await releaseOf('')).toBeNull();
    expect(await releaseOf(undefined)).toBeNull();
  });

  describe('releaseLink', () => {
    it('a version: its GitHub Release, by its tag', () => {
      expect(releaseLink('0.2.0')).toBe('https://github.com/qvantor/chisper/releases/tag/v0.2.0');
      expect(releaseLink('12.30.4')).toBe('https://github.com/qvantor/chisper/releases/tag/v12.30.4');
      expect(releaseLink('1.0.0-beta.1')).toBe(
        'https://github.com/qvantor/chisper/releases/tag/v1.0.0-beta.1'
      );
    });

    it('a sha: its commit', () => {
      expect(releaseLink('abcdef1')).toBe('https://github.com/qvantor/chisper/commit/abcdef1');
      expect(releaseLink('0123456789abcdef0123456789abcdef01234567')).toBe(
        'https://github.com/qvantor/chisper/commit/0123456789abcdef0123456789abcdef01234567'
      );
    });

    it('none: nowhere, nor for what is neither', () => {
      expect(releaseLink(null)).toBeNull();
      expect(releaseLink('')).toBeNull();
      expect(releaseLink('v0.2.0')).toBeNull();
      expect(releaseLink('0.2')).toBeNull();
      expect(releaseLink('local build')).toBeNull();
      expect(releaseLink('abc')).toBeNull();
    });
  });
});
