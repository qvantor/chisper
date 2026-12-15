// What a script tells the production site on Netlify: a purge of tags of its CDN (NETLIFY_SITE_ID of .env, through the
// CLI of the project, logged in: `npx netlify login`), a build of its main branch by its hook (NETLIFY_BUILD_HOOK of
// .env: Site configuration → Build & deploy → Build hooks).
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { readEnv, root } from '../bench-common.mjs';

// tags a request
const BATCH = 100;

const env = (name) => {
  readEnv();
  const value = process.env[name];
  if (!value) throw new Error(`${name} of .env`);
  return value;
};

export const purgeTags = (tags) => {
  const site = env('NETLIFY_SITE_ID');
  const cli = path.join(root, 'node_modules', '.bin', 'netlify');
  for (let at = 0; at < tags.length; at += BATCH) {
    const body = { site_id: site, cache_tags: tags.slice(at, at + BATCH) };
    execFileSync(cli, ['api', 'purgeCache', '--data', JSON.stringify({ body })], { stdio: 'pipe' });
  }
};

// a build of the site, its deploy named `title`
export const triggerBuild = async (title) => {
  const hook = new URL(env('NETLIFY_BUILD_HOOK'));
  hook.searchParams.set('trigger_title', title);
  const response = await fetch(hook, { method: 'POST' });
  if (!response.ok) throw new Error(`the build hook answered ${response.status}`);
};
