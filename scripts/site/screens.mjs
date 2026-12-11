// The screenshots of the promo page (apps/site/src/assets), from the production site, so they show what a visitor
// gets: the synth on the preset of the first clip and its wavetable editor; the parts each feature shows, on the
// presets of its clips, upright (each fits the height of the text beside it): both oscillators one over the
// other, the unison with Detune held, the filter, Osc 2 over the envelopes and the LFO, the effects of a phone
// (their order and the first two); the keys of a phone, its whole screen. And the pictures of the manual
// (apps/site/src/assets/manual): the whole synth with the places of its parts (synth-map.json, the numbers of
// InterfaceMap.astro), the dialogs, popovers and windows its pages explain (the presets on a computer and a phone),
// the effects, the wavetable editor, the lines of the macros in the clip. Run it when the interface changes (a part
// of it with --only):
//   npx -y -p playwright@1.50.1 node scripts/site/screens.mjs [--url=https://chisper.qvantor.org]
//     [--only=landing|manual|effects|editor|clip|presets]  (manual: the presets too)
import fs from 'fs';
import path from 'path';
import { loadPlaywright, parseArgs, root } from '../bench-common.mjs';
import { SITE, openPreset, presetOf } from './common.mjs';

const args = parseArgs(process.argv.slice(2));
const URL_BASE = args.url ?? SITE;
const OUT = path.join(root, 'apps/site/src/assets');
const MANUAL = path.join(OUT, 'manual');
const ONLY = args.only ? String(args.only).split(',') : ['landing', 'manual', 'effects', 'editor', 'clip'];
const VIEWPORT = { width: 1440, height: 900 };
// a section of the synth screen (found by its title: section, sourcesSection)
const SECTION = '[class*="section__Root"]';
// a phone, its whole screen (the browser's bars of the iPhone 13 of Playwright left out)
const phoneOf = (devices) => ({ ...devices['iPhone 13'], viewport: { width: 390, height: 844 } });
// the color of the synth's panel, between pictures put together
const PANEL = '#ecf0f1';
// the first row of the app is its header
const HEADER = 80;

// a page of the synth on the preset of a clip (closed once shot: a synth plays on in a page left open)
const open = async (browser, slug, options = { viewport: VIEWPORT, deviceScaleFactor: 2 }) => {
  const page = await browser.newPage(options);
  await openPreset(page, URL_BASE, presetOf(slug));
  return page;
};

const file = (name) => path.join(OUT, `${name}.png`);

// pictures (PNG buffers of one scale) one over the other on the synth's panel, as one PNG
const stack = async (browser, pictures, scale, gap = 12) => {
  const page = await browser.newPage({ deviceScaleFactor: scale, viewport: { width: 800, height: 800 } });
  const images = pictures
    .map((png) => `<img src="data:image/png;base64,${png.toString('base64')}" style="display:block">`)
    .join('');
  await page.setContent(
    `<body style="margin:0;background:${PANEL}"><div id="stack" style="display:inline-flex;flex-direction:column;gap:${gap}px">${images}</div></body>`
  );
  // each image at its CSS size: its pixels over the scale
  await page.evaluate((ratio) => {
    for (const image of document.images) image.style.width = `${image.naturalWidth / ratio}px`;
  }, scale);
  const shot = await page.locator('#stack').screenshot();
  await page.close();
  return shot;
};

const landing = async (browser, devices) => {
  const synth = await open(browser, 'biting-brass-keys', { viewport: VIEWPORT, deviceScaleFactor: 1.5 });
  await synth.screenshot({ path: file('synth') });
  await synth.close();

  // both oscillators, one over the other
  const osc = await open(browser, 'ufo-drone');
  const oscillators = [await section(osc, 'Osc 1').screenshot(), await section(osc, 'Osc 2').screenshot()];
  await osc.close();
  fs.writeFileSync(file('osc'), await stack(browser, oscillators, 2));

  // Detune held: the unison voices (8 of a saw) over the wave, not the tooltip of its value
  const unison = await open(browser, 'biting-brass-keys');
  await unison.addStyleTag({ content: '[class*="ooltip"] { visibility: hidden !important; }' });
  const osc1 = section(unison, 'Osc 1');
  const label = await osc1.getByText('Detune', { exact: true }).boundingBox();
  await unison.mouse.move(label.x + label.width / 2, label.y - 24);
  await unison.mouse.down();
  await unison.waitForTimeout(600);
  await osc1.screenshot({ path: file('unison') });
  await unison.mouse.up();
  await unison.close();

  const filter = await open(browser, 'acid-bass');
  await section(filter, 'Filter').screenshot({ path: file('filter') });
  await filter.close();

  // the sources and where they go: Osc 2 (the route of LFO 1 on its gain), the envelopes, LFO 1 (its shape, the
  // route of ENV 2 on its rate), one over the other
  const sources = await open(browser, 'helicopter');
  const panels = [];
  for (const panel of [
    section(sources, 'Osc 2'),
    sourcesSection(sources, 'Envelopes'),
    sourcesSection(sources, 'LFOs'),
  ])
    panels.push(await panel.screenshot());
  await sources.close();
  fs.writeFileSync(file('modulation'), await stack(browser, panels, 2));

  // the effects of a phone: their order, the distortion and the delay
  const fx = await open(browser, 'warehouse-lead', phoneOf(devices));
  await fx.getByRole('button', { name: 'Synth' }).click();
  await fx.getByText('FX', { exact: true }).first().click();
  await fx.waitForTimeout(1500);
  const screen = await fx.locator('[class*="fx-screen__Root"]').boundingBox();
  const reverb = await fx.getByText('Reverb', { exact: true }).nth(1).boundingBox();
  await fx.screenshot({
    path: file('fx'),
    clip: { x: screen.x, y: screen.y, width: screen.width, height: reverb.y - 14 - screen.y },
  });
  await fx.close();

  const phone = await open(browser, 'theremin', phoneOf(devices));
  await phone.getByRole('button', { name: 'Keys' }).click();
  await phone.waitForTimeout(1000);
  await phone.screenshot({ path: file('phone') });
  await phone.close();
};

const manualFile = (name) => path.join(MANUAL, `${name}.png`);

// the parts of the desktop screen the map numbers: the header's and the bottom row's by their elements, the sections
// by their titles (a section in a section, the shapes of an LFO, left out)
const MAP_ELEMENTS = {
  logo: '[class*="header__Logo"]',
  spectrum: '[class*="synth__HeaderEq"]',
  screens: '[class*="synth__HeaderRight"] > [class*="tape-switch__Root"]',
  presets: '[class*="preset-section__Section"]',
  master: '[class*="synth__HeaderRight"] > [class*="header__HeaderSection"]',
  wheel: '[class*="desktop-piano__PitchSection"]',
  keys: '[class*="desktop-piano__Keys"]',
  clip: '[class*="synth__ClipSection"]',
};
const MAP_SECTIONS = {
  Sub: 'sub',
  'Osc 1': 'osc1',
  'Osc 2': 'osc2',
  Noise: 'noise',
  Filter: 'filter',
  Macros: 'macros',
  'ENV 1': 'env',
  'LFO 1': 'lfo',
  VELO: 'velo',
  Voicing: 'voicing',
};

// the box (x, y, width, height in CSS pixels) of every part of the map
const measureMap = (page) =>
  page.evaluate(
    ({ elements, sections, section }) => {
      const box = (element) => {
        const { x, y, width, height } = element.getBoundingClientRect();
        return [x, y, width, height].map(Math.round);
      };
      const parts = {};
      for (const [id, selector] of Object.entries(elements)) {
        const element = document.querySelector(selector);
        if (element) parts[id] = box(element);
      }
      // the octave keys right of the wheel: the second section of the pitch
      const pitch = document.querySelectorAll(elements.wheel);
      if (pitch[1]) {
        const [wx, wy, ww, wh] = box(pitch[0]);
        const [ox, , ow] = box(pitch[1]);
        parts.wheel = [wx, wy, ox + ow - wx, wh];
      }
      for (const root of document.querySelectorAll(section)) {
        if (root.parentElement?.closest(section)) continue;
        const lines = root.innerText.split('\n').slice(0, 3);
        const title = Object.keys(sections).find((name) => lines.includes(name));
        if (title) parts[sections[title]] = box(root);
      }
      return { width: window.innerWidth, height: window.innerHeight, parts };
    },
    { elements: MAP_ELEMENTS, sections: MAP_SECTIONS, section: SECTION }
  );

// the box around elements (CSS pixels), a margin around it, within the page
const around = async (page, locators, margin = 12) => {
  const boxes = await Promise.all(locators.map((locator) => locator.boundingBox()));
  const { width, height } = page.viewportSize();
  const x = Math.max(0, Math.min(...boxes.map((box) => box.x)) - margin);
  const y = Math.max(0, Math.min(...boxes.map((box) => box.y)) - margin);
  const right = Math.min(width, Math.max(...boxes.map((box) => box.x + box.width)) + margin);
  const bottom = Math.min(height, Math.max(...boxes.map((box) => box.y + box.height)) + margin);
  return { x, y, width: right - x, height: bottom - y };
};

// the section of the tabs of the sources (Envelopes, LFOs)
const sectionWith = (page, has) => page.locator(SECTION).filter({ has }).first();
const sourcesSection = (page, tablist) => sectionWith(page, page.getByRole('tablist', { name: tablist }));
const section = (page, title) => sectionWith(page, page.getByText(title, { exact: true }));

// the open popover of antd (the menus of the header)
const popover = (page) => page.locator('.ant-popover:not(.ant-popover-hidden)').last();

// the knob above a label in a section
const knobOf = async (page, area, label) => {
  const box = await area.getByText(label, { exact: true }).boundingBox();
  return { x: box.x + box.width / 2, y: box.y - 24 };
};

// a MIDI keyboard plugged in: a stand-in of Web MIDI in the page (the machine that shoots has none, and headless
// Chrome grants no access)
const midiKeyboard = () => {
  const input = Object.assign(new EventTarget(), {
    id: 'keyboard',
    name: 'MIDI Keyboard',
    manufacturer: 'USB',
    type: 'input',
    state: 'connected',
    connection: 'open',
    onmidimessage: null,
    open: async () => input,
    close: async () => input,
  });
  const access = Object.assign(new EventTarget(), {
    inputs: new Map([[input.id, input]]),
    outputs: new Map(),
    sysexEnabled: false,
    onstatechange: null,
  });
  navigator.requestMIDIAccess = async () => access;
};

// the synth on the preset of the first clip in the installed Chrome (else in Playwright's Chromium)
const headerPage = async (fallback) => {
  const { chromium } = loadPlaywright();
  const chrome = await chromium.launch({ channel: 'chrome' }).catch(() => undefined);
  if (!chrome)
    console.warn('no Chrome installed: the popovers of the header from the Chromium of Playwright');
  const context = await (chrome ?? fallback).newContext({ viewport: VIEWPORT, deviceScaleFactor: 2 });
  await context.addInitScript(midiKeyboard);
  const page = await context.newPage();
  await openPreset(page, URL_BASE, presetOf('biting-brass-keys'));
  return { page, close: () => (chrome ? chrome.close() : context.close()) };
};

// the wavetable editor open on the first oscillator, below the header (the dots of the routes of the knobs under it
// show through its window: their z-index)
const EDITOR_CLIP = { x: 0, y: HEADER, width: VIEWPORT.width, height: VIEWPORT.height - HEADER };
const openEditor = async (page) => {
  await page.addStyleTag({ content: '[class*="amount-dot__Root"] { visibility: hidden; }' });
  await page.locator('.anticon-edit').first().click();
  await page.waitForTimeout(1500);
};

const manual = async (browser, devices) => {
  fs.mkdirSync(MANUAL, { recursive: true });

  // the whole synth (1.5× its CSS pixels: sharp at the width of the text, retina screens too) and its parts
  const synth = await open(browser, 'biting-brass-keys', { viewport: VIEWPORT, deviceScaleFactor: 1.5 });
  const map = await measureMap(synth);
  const missing = [...Object.keys(MAP_ELEMENTS), ...Object.values(MAP_SECTIONS)].filter(
    (id) => !map.parts[id]
  );
  if (missing.length) throw new Error(`parts of the synth not found: ${missing.join(', ')}`);
  await synth.screenshot({ path: manualFile('synth-map') });
  fs.writeFileSync(path.join(MANUAL, 'synth-map.json'), `${JSON.stringify(map, null, 2)}\n`);

  await synth.close();

  // the popovers of the header as current Chrome shows them (the latency it lets choose, its count of dropouts;
  // the Chromium of Playwright is older): the settings, MIDI with a keyboard plugged in
  const { page: header, close } = await headerPage(browser);
  await header.getByRole('button', { name: 'Midi' }).click();
  await header.waitForTimeout(800);
  await popover(header).screenshot({ path: manualFile('midi') });
  // (a click on the spectrum closes it)
  await header.mouse.click(400, 40);
  await header.getByRole('button', { name: 'Settings' }).click();
  await header.waitForTimeout(800);
  await popover(header).screenshot({ path: manualFile('settings') });
  await close();

  // a pluck: ENV 2 on the Cutoff; the envelopes on ENV 2, the menu of the knob, LFO 1 dragged onto the Resonance
  const pluck = await open(browser, 'zesty-drive-bass');
  const env = sourcesSection(pluck, 'Envelopes');
  await pluck.getByRole('tab', { name: 'ENV 2', exact: true }).click();
  await pluck.waitForTimeout(600);
  await env.screenshot({ path: manualFile('envelopes') });
  const filter = section(pluck, 'Filter');
  const cutoff = await knobOf(pluck, filter, 'Cutoff');
  await pluck.mouse.click(cutoff.x, cutoff.y, { button: 'right' });
  const menu = pluck.locator('[role="dialog"]').last();
  await menu.waitFor();
  await pluck.waitForTimeout(500);
  // the knobs of the filter (their dots above them) over the menu
  const knobs = await around(pluck, [
    menu,
    filter.getByText('Cutoff', { exact: true }),
    filter.getByText('Gain', { exact: true }),
  ]);
  await pluck.screenshot({
    path: manualFile('knob-menu'),
    clip: { ...knobs, y: knobs.y - 90, height: knobs.height + 90 },
  });
  await pluck.keyboard.press('Escape');
  await pluck.waitForTimeout(300);
  const lfo = sourcesSection(pluck, 'LFOs');
  const tab = await pluck.getByRole('tab', { name: 'LFO 1', exact: true }).boundingBox();
  const res = await knobOf(pluck, filter, 'Res');
  await pluck.mouse.move(tab.x + tab.width / 2, tab.y + tab.height / 2);
  await pluck.mouse.down();
  await pluck.mouse.move(res.x, res.y, { steps: 12 });
  await pluck.waitForTimeout(400);
  await pluck.screenshot({ path: manualFile('modulation-drag'), clip: await around(pluck, [filter, lfo]) });
  await pluck.close();

  // a shape of points: the LFO of the helicopter
  const rotor = await open(browser, 'helicopter');
  await sourcesSection(rotor, 'LFOs').screenshot({ path: manualFile('lfo') });
  await rotor.close();

  // a wavetable: the oscillator on its frame, the browser of the library
  const drone = await open(browser, 'ufo-drone');
  const osc = section(drone, 'Osc 1');
  await osc.screenshot({ path: manualFile('oscillator') });
  await osc.locator('button[aria-haspopup="true"]').first().click();
  await popover(drone).waitFor();
  await drone.waitForTimeout(1500);
  await popover(drone).screenshot({ path: manualFile('wavetable-browser') });
  await drone.close();

  // a phone: its keys
  const phone = await open(browser, 'theremin', phoneOf(devices));
  await phone.getByRole('button', { name: 'Keys' }).click();
  await phone.waitForTimeout(1000);
  await phone.screenshot({ path: manualFile('phone-keys') });
  await phone.close();

  await presets(browser, devices);
};

// the browser of the presets, opened by the name of the preset: the window over the synth (the list, its card), the
// screen of a phone (the list over its player, the card)
const presets = async (browser, devices) => {
  fs.mkdirSync(MANUAL, { recursive: true });
  const synth = await open(browser, 'biting-brass-keys', { viewport: VIEWPORT, deviceScaleFactor: 1.5 });
  await synth.locator('[class*="preset-section__Section"]').getByText('Biting Brass Keys').click();
  const window = synth.locator('[data-testid="preset-window"]');
  await window.waitFor();
  await synth.waitForTimeout(2000);
  await window.screenshot({ path: manualFile('presets') });
  await synth.close();

  const phone = await open(browser, 'biting-brass-keys', phoneOf(devices));
  await phone.locator('[class*="preset-section__Section"]').getByText('Biting', { exact: false }).click();
  await phone.locator('[data-testid="phone-browser"]').waitFor();
  await phone.waitForTimeout(2000);
  await phone.screenshot({ path: manualFile('presets-phone') });
  await phone.getByRole('button', { name: 'Open the card' }).click();
  await phone.waitForTimeout(1000);
  await phone.screenshot({ path: manualFile('presets-phone-card') });
  await phone.close();
};

// the effects no preset of the page of the effects shows in its picture of the FX screen: each a panel alone, set by
// a preset of its own (the name in its select)
const FX_PANELS = [
  { effect: 'Chorus', preset: 'Wide', shot: 'fx-chorus' },
  { effect: 'Compressor', preset: 'OTT', shot: 'fx-compressor' },
  { effect: 'EQ', preset: 'Mid Scoop', shot: 'fx-eq' },
  { effect: 'Filter', preset: 'Squelch', shot: 'fx-filter' },
];
// a chord the computer keyboard plays (C4, E4, G4) on a preset of more than one voice
const CHORD = ['KeyQ', 'KeyE', 'KeyT'];

// the FX screen of a desktop on a preset
const fxScreen = async (browser, slug) => {
  const page = await open(browser, slug, { viewport: VIEWPORT, deviceScaleFactor: 1.5 });
  await page.getByText('FX', { exact: true }).first().click();
  await page.waitForTimeout(1500);
  return page;
};

// the pictures of the page of the effects: the FX screen on a preset of three effects (the list of all of them, the
// rack of the ones it has), then the panels of FX_PANELS on a polyphonic preset whose effects are taken out of the
// chain, each alone in the rack while a chord sounds: the taps of the chorus move, the bars of the compressor show
const effects = async (browser) => {
  fs.mkdirSync(MANUAL, { recursive: true });
  const lead = await fxScreen(browser, 'warehouse-lead');
  await lead.locator('[class*="fx-screen__Root"]').screenshot({ path: manualFile('effects') });
  await lead.close();

  const page = await fxScreen(browser, 'biting-brass-keys');
  // a row of the list: a click adds its effect to the chain or takes it out (a lit row, .on, is in it)
  const list = page.locator('[class*="fx-list__Root"]');
  const toggle = (effect) => list.getByText(effect, { exact: true }).click();
  const lit = list.locator('[class*="fx-list__Row"].on');
  while ((await lit.count()) > 0) await lit.first().click();
  for (const { effect, preset, shot } of FX_PANELS) {
    await toggle(effect);
    const panel = page.locator('[class*="fx-rack__Root"] > *').first();
    await panel.getByText(effect, { exact: true }).first().waitFor();
    await panel.getByRole('group', { name: 'Preset' }).locator('select').selectOption({ label: preset });
    await page.mouse.move(0, VIEWPORT.height - 1);
    for (const key of CHORD) await page.keyboard.down(key);
    await page.waitForTimeout(2000);
    await panel.screenshot({ path: manualFile(shot) });
    for (const key of CHORD) await page.keyboard.up(key);
    await toggle(effect);
  }
  await page.close();
};

// the wavetable editor, from any server of the app (a local build of a change of the editor not yet on production):
// its Draw tab on the table of a preset (the picture of the landing, and of the manual), then the screen of a file, an
// audio file cut into waves (the synth with no preset)
const editor = async (browser) => {
  fs.mkdirSync(MANUAL, { recursive: true });
  const synth = await open(browser, 'biting-brass-keys', { viewport: VIEWPORT, deviceScaleFactor: 1.5 });
  await openEditor(synth);
  await synth.screenshot({ path: file('editor'), clip: EDITOR_CLIP });
  await synth.close();

  // the editor of the table of the drone: its frames, harmonics and wave, the pointer over the wave (its readout)
  const table = await open(browser, 'ufo-drone', { viewport: VIEWPORT, deviceScaleFactor: 1.5 });
  await openEditor(table);
  const wave = await table.getByLabel('Wave of the frame').boundingBox();
  if (wave) await table.mouse.move(wave.x + wave.width * 0.3, wave.y + wave.height * 0.3);
  await table.waitForTimeout(300);
  await table.screenshot({ path: manualFile('editor-draw'), clip: EDITOR_CLIP });
  await table.close();

  const page = await browser.newPage({ viewport: VIEWPORT, deviceScaleFactor: 1.5 });
  await page.goto(URL_BASE, { waitUntil: 'networkidle' });
  await page.waitForTimeout(3000);
  await page.addStyleTag({ content: '#sleek-button { display: none !important; }' });
  await openEditor(page);
  await page.getByRole('radio', { name: 'Audio file' }).click();
  await page.waitForTimeout(800);
  await page.getByRole('button', { name: 'Bass sound' }).click();
  await page.getByText('W Count', { exact: true }).waitFor();
  await page.waitForTimeout(1500);
  await page.screenshot({ path: manualFile('editor-audio'), clip: EDITOR_CLIP });
  await page.close();
};

// Automate in clip: the menu of the Wave knob of Osc 1 on the preset of Getting started, then the piano roll it opens
// on the line of a free macro, the lane taller and a line drawn in it (a rise, a fall, then held) under the notes of
// its clip
const clip = async (browser) => {
  fs.mkdirSync(MANUAL, { recursive: true });
  const page = await open(browser, 'biting-brass-keys', { viewport: VIEWPORT, deviceScaleFactor: 1.5 });
  const osc = section(page, 'Osc 1');
  // (the knob's label, not the one of the frame under the wave)
  const label = osc.getByText('Wave', { exact: true }).last();
  const box = await label.boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y - 24, { button: 'right' });
  const menu = page.locator('[role="dialog"]').last();
  await menu.waitFor();
  await page.waitForTimeout(500);
  const knobs = await around(page, [menu, label, osc.getByText('Gain', { exact: true }).last()]);
  await page.screenshot({
    path: manualFile('automate-menu'),
    clip: { ...knobs, y: knobs.y - 90, height: knobs.height + 90 },
  });
  await menu.getByRole('button', { name: /Automate in clip/ }).click();
  await page.getByTestId('roll-line').waitFor();
  await page.waitForTimeout(800);
  // the lane up to 200 px (its separator dragged), then the line drawn through it
  const separator = await page.getByTestId('lane-separator').boundingBox();
  const lane = await page.getByTestId('roll-line').boundingBox();
  const from = separator.y + separator.height / 2;
  await page.mouse.move(separator.x + 40, from);
  await page.mouse.down();
  await page.mouse.move(separator.x + 40, from - (200 - lane.height), { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(500);
  const line = await page.getByTestId('roll-line').boundingBox();
  const at = (share, level) => [line.x + 2 + share * line.width, line.y + line.height * (1 - level)];
  await page.mouse.move(...at(0, 0.15));
  await page.mouse.down();
  await page.mouse.move(...at(0.27, 0.85), { steps: 24 });
  await page.mouse.move(...at(0.54, 0.3), { steps: 24 });
  await page.mouse.move(...at(0.8, 0.3), { steps: 12 });
  await page.mouse.up();
  await page.mouse.move(0, VIEWPORT.height - 1);
  await page.waitForTimeout(800);
  const keys = await page.locator('[class*="desktop-piano__Keys"]').boundingBox();
  await page.screenshot({
    path: manualFile('roll-lines'),
    clip: { x: 0, y: HEADER, width: VIEWPORT.width, height: keys.y - HEADER },
  });
  await page.close();
};

const main = async () => {
  const { chromium, devices } = loadPlaywright();
  const browser = await chromium.launch({ args: ['--ignore-certificate-errors'] });
  if (ONLY.includes('landing')) await landing(browser, devices);
  if (ONLY.includes('manual')) await manual(browser, devices);
  else if (ONLY.includes('presets')) await presets(browser, devices);
  if (ONLY.includes('effects')) await effects(browser);
  if (ONLY.includes('editor')) await editor(browser);
  if (ONLY.includes('clip')) await clip(browser);
  await browser.close();
};

await main();
