import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// Netlify reads the `config` of a function from its source, without running it: a value that is not a literal (a
// name, a template) fails the deploy ("Must be a string or array of strings"), which no spec of a handler sees
const FUNCTIONS = join(__dirname, '../functions');

const configOf = (file: string) => {
  const source = readFileSync(join(FUNCTIONS, file), 'utf8');
  const match = source.match(/export const config(?:: Config)? = (\{[\s\S]*?\n\});/);
  return match?.[1];
};

// the object as JSON: its keys quoted, its strings in double quotes (a name or a template is no JSON)
const asJson = (object: string) =>
  object
    .replace(/'([^'\\]*)'/g, (_, text: string) => JSON.stringify(text))
    .replace(/([{,]\s*)([A-Za-z_][A-Za-z0-9_]*)\s*:/g, '$1"$2":')
    .replace(/,(\s*[\]}])/g, '$1');

describe('the config of a function', () => {
  const files = readdirSync(FUNCTIONS).filter((file) => /\.m?ts$/.test(file));

  it.each(files)('%s: literals alone', (file) => {
    const object = configOf(file);
    if (object === undefined) return;
    expect(() => JSON.parse(asJson(object))).not.toThrow();
  });

  it('tells a name or a template in it', () => {
    expect(() => JSON.parse(asJson("{\n  path: ['/a', DONE],\n}"))).toThrow();
    expect(() => JSON.parse(asJson('{\n  path: [`${DONE}.js`],\n}'))).toThrow();
    expect(JSON.parse(asJson("{\n  path: ['/api/a', '/api/a/*'],\n  schedule: '@daily',\n}"))).toEqual({
      path: ['/api/a', '/api/a/*'],
      schedule: '@daily',
    });
  });
});
