import { initDock } from './dock';
import { SEEK_STEP, initPlayers } from './player';

// a row of a pack (PackRow.astro), as much of it as the players and the dock read
const row = (number: number, name: string, duration: number) => `
  <li class="row" data-player data-duration="${duration}">
    <button type="button" data-play aria-pressed="false" aria-label="Play ${name}"></button>
    <div data-wave data-peaks="0.5,1,0.25,0.75" role="slider" tabindex="0"><canvas></canvas></div>
    <a class="open" href="/?preset=${number}&pack=retro" aria-label="Open ${name} in Chisper">Open in Chisper</a>
    <template data-info>
      <span class="info-name"><span class="info-title">${name}</span></span>
      <span class="info-meta"><span>${number} of 3</span><span>Retro</span></span>
    </template>
    <audio preload="none"><source src="/files/previews/${number}.mp3" type="audio/mpeg" /></audio>
  </li>`;

// the dock (PackDock.astro)
const DOCK = `
  <section data-dock hidden>
    <button type="button" data-step="-1"></button>
    <button type="button" data-dock-play aria-pressed="false"></button>
    <button type="button" data-step="1"></button>
    <div data-dock-info></div>
    <div data-dock-wave role="slider" tabindex="0"><canvas></canvas></div>
    <span data-dock-time></span>
    <button type="button" data-mute aria-pressed="false"></button>
    <input type="range" min="0" max="1" step="0.01" value="1" data-volume />
    <a data-dock-open href="/?pack=retro">Open in Chisper</a>
  </section>`;

// what each canvas drew: the clip of its played part (px)
const clips = new WeakMap<HTMLCanvasElement, number[][]>();
const playing = new WeakSet<HTMLMediaElement>();
// the events of play and pause as a browser sends them, a task each after the call (none: at once)
let tasks: (() => void)[] | null = null;
const fire = (media: HTMLMediaElement, type: string) => {
  const send = () => media.dispatchEvent(new Event(type));
  if (tasks) tasks.push(send);
  else send();
};

beforeAll(() => {
  HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement) {
    const drawn: number[][] = [];
    clips.set(this, drawn);
    let rects: number[][] = [];
    return {
      clearRect: () => undefined,
      beginPath: () => (rects = []),
      rect: (...rect: number[]) => rects.push(rect),
      fill: () => undefined,
      clip: () => drawn.push(rects[0]),
      save: () => undefined,
      restore: () => undefined,
      createLinearGradient: () => ({ addColorStop: () => undefined }),
    } as unknown as CanvasRenderingContext2D;
  } as never;
  // jsdom has no playback: play and pause set the state and fire their events as a browser does
  Object.defineProperty(HTMLMediaElement.prototype, 'paused', {
    configurable: true,
    get(this: HTMLMediaElement) {
      return !playing.has(this);
    },
  });
  HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) {
    if (!playing.has(this)) {
      playing.add(this);
      fire(this, 'play');
    }
    return Promise.resolve();
  };
  HTMLMediaElement.prototype.pause = function (this: HTMLMediaElement) {
    if (playing.delete(this)) fire(this, 'pause');
  };
});

beforeEach(() => {
  localStorage.clear();
  document.documentElement.className = '';
  Element.prototype.scrollIntoView = jest.fn();
});

const setup = () => {
  document.body.innerHTML = `<ol>${row(1, 'Coin', 0.5)}${row(2, 'Jump', 1.5)}${row(3, 'Hit', 2)}</ol>${DOCK}`;
  const dock = document.querySelector('[data-dock]') as HTMLElement;
  const canvas = dock.querySelector('canvas') as HTMLCanvasElement;
  Object.defineProperty(canvas, 'clientWidth', { value: 300 });
  Object.defineProperty(canvas, 'clientHeight', { value: 40 });
  initDock(dock, initPlayers());
  const rows = [...document.querySelectorAll<HTMLElement>('.row')].map((root) => ({
    root,
    audio: root.querySelector('audio') as HTMLAudioElement,
    play: root.querySelector('[data-play]') as HTMLButtonElement,
    wave: root.querySelector('[data-wave]') as HTMLElement,
  }));
  const part = <T extends Element>(selector: string) => dock.querySelector(selector) as T;
  return {
    dock,
    rows,
    canvas,
    play: part<HTMLButtonElement>('[data-dock-play]'),
    back: part<HTMLButtonElement>('[data-step="-1"]'),
    ahead: part<HTMLButtonElement>('[data-step="1"]'),
    info: part<HTMLElement>('[data-dock-info]'),
    wave: part<HTMLElement>('[data-dock-wave]'),
    time: part<HTMLElement>('[data-dock-time]'),
    open: part<HTMLAnchorElement>('[data-dock-open]'),
    mute: part<HTMLButtonElement>('[data-mute]'),
    level: part<HTMLInputElement>('[data-volume]'),
  };
};

// a key pressed on an element (the page: the body); whether something took it
const press = (key: string, target: Element = document.body, init: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event.defaultPrevented;
};

const playingRow = (rows: ReturnType<typeof setup>['rows']) => rows.findIndex(({ audio }) => !audio.paused);

describe('initDock', () => {
  it('is hidden until a sound plays, the keys the page’s', () => {
    const { dock, rows } = setup();
    expect(dock.hidden).toBe(true);
    expect(press('ArrowDown')).toBe(false);
    expect(press(' ')).toBe(false);
    expect(playingRow(rows)).toBe(-1);
  });

  it('shows the sound played: what its row tells of it, its link, its place lit', () => {
    const { dock, rows, info, open, play, time, wave } = setup();
    rows[1].play.click();
    expect(dock.hidden).toBe(false);
    expect(document.documentElement.classList.contains('docked')).toBe(true);
    expect(info.querySelector('.info-title')?.textContent).toBe('Jump');
    expect(info.querySelector('.info-meta')?.textContent).toBe('2 of 3Retro');
    expect(open.getAttribute('href')).toBe('/?preset=2&pack=retro');
    expect(open.getAttribute('aria-label')).toBe('Open Jump in Chisper');
    expect(play.getAttribute('aria-pressed')).toBe('true');
    expect(rows[1].root.classList.contains('current')).toBe(true);
    // a short sound in tenths
    expect(time.textContent).toBe('0:00.0 / 0:01.5');
    expect(wave.getAttribute('aria-valuemax')).toBe('2');

    rows[1].play.click();
    expect(play.getAttribute('aria-pressed')).toBe('false');
    // still its sound, paused
    expect(rows[1].root.classList.contains('current')).toBe(true);

    rows[2].play.click();
    expect(info.querySelector('.info-title')?.textContent).toBe('Hit');
    expect(rows[1].root.classList.contains('current')).toBe(false);
    expect(rows[2].root.classList.contains('current')).toBe(true);
  });

  it('plays and pauses the sound of the dock on its key', () => {
    const { rows, play } = setup();
    rows[0].play.click();
    play.click();
    expect(rows[0].audio.paused).toBe(true);
    expect(rows[0].play.getAttribute('aria-pressed')).toBe('false');
    play.click();
    expect(rows[0].audio.paused).toBe(false);
  });

  it('plays the sound before or after it from its start on ‹ ›, none past the ends', () => {
    const { rows, back, ahead } = setup();
    rows[0].play.click();
    expect(back.disabled).toBe(true);
    expect(ahead.disabled).toBe(false);
    rows[1].audio.currentTime = 1;
    ahead.click();
    expect(playingRow(rows)).toBe(1);
    expect(rows[1].audio.currentTime).toBe(0);
    expect(rows[1].root.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
    ahead.click();
    expect(playingRow(rows)).toBe(2);
    expect(ahead.disabled).toBe(true);
    ahead.click();
    expect(playingRow(rows)).toBe(2);
    back.click();
    expect(playingRow(rows)).toBe(1);
    // a paused sound: the next one plays
    rows[1].audio.pause();
    back.click();
    expect(playingRow(rows)).toBe(0);
  });

  it('steps on from the sound it went to before that one tells it plays, as a browser tells it', () => {
    const { rows, ahead, play } = setup();
    rows[0].play.click();
    tasks = [];
    try {
      ahead.click();
      expect(press('ArrowDown')).toBe(true);
      expect(rows[2].root.classList.contains('current')).toBe(true);
      while (tasks.length) tasks.shift()?.();
    } finally {
      tasks = null;
    }
    // the late play of the sound stepped over paused none
    expect(playingRow(rows)).toBe(2);
    expect(rows[2].root.classList.contains('current')).toBe(true);
    expect(rows[2].play.getAttribute('aria-pressed')).toBe('true');
    expect(rows[1].play.getAttribute('aria-pressed')).toBe('false');
    expect(play.getAttribute('aria-pressed')).toBe('true');
  });

  it('takes ↑ ↓ and Space once it is open, not from a field, a key or with a modifier', () => {
    const { rows, level } = setup();
    rows[0].play.click();
    expect(press('ArrowDown')).toBe(true);
    expect(playingRow(rows)).toBe(1);
    expect(press('ArrowUp')).toBe(true);
    expect(playingRow(rows)).toBe(0);
    // at the first sound ↑ stays there, the page not scrolled
    expect(press('ArrowUp')).toBe(true);
    expect(playingRow(rows)).toBe(0);
    // the wave of a row: ← → its own, ↑ ↓ the dock's
    expect(press('ArrowDown', rows[0].wave)).toBe(true);
    expect(playingRow(rows)).toBe(1);

    expect(press(' ')).toBe(true);
    expect(playingRow(rows)).toBe(-1);
    expect(press(' ')).toBe(true);
    expect(playingRow(rows)).toBe(1);

    expect(press('ArrowDown', level)).toBe(false);
    expect(press(' ', rows[2].play)).toBe(false);
    expect(press('ArrowDown', document.body, { shiftKey: true })).toBe(false);
    expect(press('ArrowDown', document.body, { metaKey: true })).toBe(false);
    expect(playingRow(rows)).toBe(1);
  });

  it('draws the played part on its wave, plays from where it is pressed, moves by ← →', () => {
    const { rows, wave, canvas, time } = setup();
    rows[2].play.click();
    rows[2].audio.currentTime = 1;
    rows[2].audio.dispatchEvent(new Event('timeupdate'));
    // half of the 300 px of the canvas
    expect(clips.get(canvas)?.at(-1)).toEqual([0, 0, 150, 40]);
    expect(time.textContent).toBe('0:01.0 / 0:02.0');
    expect(wave.getAttribute('aria-valuenow')).toBe('1');

    rows[2].audio.pause();
    wave.getBoundingClientRect = () => ({ left: 0, width: 400 }) as DOMRect;
    wave.dispatchEvent(new MouseEvent('click', { clientX: 300, bubbles: true }));
    expect(rows[2].audio.currentTime).toBe(1.5);
    expect(rows[2].audio.paused).toBe(false);

    rows[2].audio.currentTime = 0;
    expect(press('ArrowRight', wave)).toBe(true);
    expect(rows[2].audio.currentTime).toBe(Math.min(SEEK_STEP, 2));
    expect(press('Home', wave)).toBe(true);
    expect(rows[2].audio.currentTime).toBe(0);
    // ↑ ↓ on its wave: the sounds
    expect(press('ArrowUp', wave)).toBe(true);
    expect(playingRow(rows)).toBe(1);
  });

  it('sets the volume and the mute of every sound, kept for the next page', () => {
    const first = setup();
    first.level.value = '0.4';
    first.level.dispatchEvent(new Event('input'));
    expect(first.rows.map(({ audio }) => audio.volume)).toEqual([0.4, 0.4, 0.4]);
    first.mute.click();
    expect(first.mute.getAttribute('aria-pressed')).toBe('true');
    expect(first.rows.every(({ audio }) => audio.muted)).toBe(true);
    expect(first.level.value).toBe('0');

    const second = setup();
    expect(second.rows.map(({ audio }) => [audio.volume, audio.muted])).toEqual([
      [0.4, true],
      [0.4, true],
      [0.4, true],
    ]);
    second.mute.click();
    expect(second.rows.every(({ audio }) => !audio.muted)).toBe(true);
    expect(second.level.value).toBe('0.4');
    // the level at 0 is silent too; the mute key gives a level back
    second.level.value = '0';
    second.level.dispatchEvent(new Event('input'));
    expect(second.mute.getAttribute('aria-pressed')).toBe('true');
    second.mute.click();
    expect(second.rows.map(({ audio }) => audio.volume)).toEqual([1, 1, 1]);
    expect(second.mute.getAttribute('aria-pressed')).toBe('false');
  });

  it('has the mute alone where the volume of a sound can’t be set (iOS)', () => {
    const volume = Object.getOwnPropertyDescriptor(
      HTMLMediaElement.prototype,
      'volume'
    ) as PropertyDescriptor;
    Object.defineProperty(HTMLMediaElement.prototype, 'volume', {
      configurable: true,
      get: () => 1,
      set: () => undefined,
    });
    try {
      localStorage.setItem('packVolume', '0.3');
      const { level, mute, rows } = setup();
      expect(level.hidden).toBe(true);
      mute.click();
      expect(rows.every(({ audio }) => audio.muted)).toBe(true);
    } finally {
      Object.defineProperty(HTMLMediaElement.prototype, 'volume', volume);
    }
  });
});
