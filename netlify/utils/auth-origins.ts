// The sites a user signs in on: one deploy under two hosts. chisper.qvantor.org is the site of the sign-in with Google
// (the redirect of its OAuth client is there alone, BETTER_AUTH_URL), waveform.playtronica.com signs in by email
// only. A cookie is its host's (no Domain): a user signs in on each. A dev server (BETTER_AUTH_URL
// https://localhost:4200) is one too
export const SITE_ORIGINS = ['https://chisper.qvantor.org', 'https://waveform.playtronica.com'];

const originOf = (url: string | undefined) => {
  if (!url) return undefined;
  try {
    return new URL(url).origin;
  } catch {
    return undefined;
  }
};

// the origin of the sign-in with Google and of the base of Better Auth; none where accounts are not configured (a
// deploy preview: its secrets are Production's)
export const authOrigin = () => originOf(process.env.BETTER_AUTH_URL);

// the origins of the sites with that of the sign-in with Google
export const siteOrigins = (own: string) => [...new Set([own, ...SITE_ORIGINS])];

// every origin a request about a session may come from
export const authOrigins = () => {
  const own = authOrigin();
  return own ? siteOrigins(own) : [];
};

// a request that changes something with a session comes from a page of ours (a browser sends Origin with every POST)
export const isOwnOrigin = (req: Request) => {
  const origin = req.headers.get('origin');
  return origin !== null && authOrigins().includes(origin);
};
