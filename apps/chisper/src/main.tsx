// first: zod jitless before any schema is built (the CSP of the site)
import './zod-jitless';
import React from 'react';
import * as ReactDOM from 'react-dom/client';
import { Core } from './app';
import {
  initAnalytics,
  rootErrorHandlers,
  sessionEntry,
  siteLanguage,
} from './app/common/services/analytics';
import { initTags } from './app/common/services/tags';
import { readLatencyMode } from './app/synth/common/latency/latency';
import { getUrlClipId, getUrlPresetId } from './app/presets/services/url';

// the session of the analytics before React: the errors of its start are the session's (off out of production)
initAnalytics({
  lang: navigator.language.split('-')[0].toLowerCase(),
  site: siteLanguage(document.referrer),
  touch: window.matchMedia('(pointer: coarse)').matches,
  cores: navigator.hardwareConcurrency ?? null,
  memory: (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? null,
  latency: readLatencyMode(),
  ...sessionEntry(getUrlPresetId(), getUrlClipId()),
});
// Google Analytics and the feedback button of Sleekplan (on the live synth alone)
initTags();

const root = ReactDOM.createRoot(document.getElementById('root') as HTMLElement, rootErrorHandlers);
root.render(<Core />);
