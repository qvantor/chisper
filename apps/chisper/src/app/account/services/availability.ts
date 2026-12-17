// Where accounts are: the hosts of the deploy of production (its secrets are of the Production context of Netlify: a
// deploy preview has none) and a dev server. The sign-in with Google only where its OAuth client redirects
// (chisper.qvantor.org; waveform.playtronica.com signs in by email, its dialog links to GOOGLE_SITE for Google)
const ACCOUNT_HOSTS = ['chisper.qvantor.org', 'waveform.playtronica.com', 'localhost'];
const GOOGLE_HOSTS = ['chisper.qvantor.org', 'localhost'];

// the site of the sign-in with Google (BETTER_AUTH_URL of production)
export const GOOGLE_SITE = 'https://chisper.qvantor.org';

export const accountsHere = (host = window.location.hostname) => ACCOUNT_HOSTS.includes(host);

export const googleHere = (host = window.location.hostname) => GOOGLE_HOSTS.includes(host);
