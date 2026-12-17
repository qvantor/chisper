import { config } from 'zod';

// zod builds a parser of an object with `new Function` where it may, and probes for that as it builds a schema of
// one: the CSP of the site (netlify.toml, no 'unsafe-eval') refuses it, and the browser reports the probe as a
// violation although zod catches it. Jitless, it parses as it would under that CSP, without the probe. main.tsx
// imports this first, before any schema is built (the schemas of the presets are built as their module loads)
config({ jitless: true });
