import React from 'react';

// inlined at build time
export const TURNSTILE_SITE_KEY = process.env['NX_PUBLIC_TURNSTILE_SITE_KEY'] ?? '';

// a token not given by then (the script didn't load) drops what waited for it (a usage event, a save of a clip)
export const CAPTCHA_TIMEOUT_MS = 30 * 1000;

// a widget that asks the visitor to interact waits for them that long instead: they are solving it
export const CAPTCHA_INTERACTIVE_TIMEOUT_MS = 3 * 60 * 1000;

// gives up a captcha that gave no token in time: `waiting` is what waits for it (null: nothing; another value per
// widget), `giveUp` (stable) is told which. Returns the `onBeforeInteractive` of its widget: the time starts again
// there, longer
export const useCaptchaTimeout = <T>(waiting: T | null, giveUp: (waiting: T) => void) => {
  const [asked, setAsked] = React.useState<T | null>(null);
  React.useEffect(() => {
    if (waiting === null) {
      setAsked(null);
      return undefined;
    }
    const limit = asked === waiting ? CAPTCHA_INTERACTIVE_TIMEOUT_MS : CAPTCHA_TIMEOUT_MS;
    const timeout = setTimeout(() => giveUp(waiting), limit);
    return () => clearTimeout(timeout);
  }, [waiting, asked, giveUp]);
  return React.useCallback(() => setAsked(waiting), [waiting]);
};
