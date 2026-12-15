import { clock, tenthsClock } from './clock';
import {
  drawWave,
  fit,
  peaksOf,
  playedOf,
  pressWave,
  seek,
  start,
  tellPosition,
  toggle,
  waveKeys,
  type Player,
} from './player';

// The dock of the page of a pack (PackDock.astro): at the bottom of the window from the first sound played, the sound
// heard (what its row's `template[data-info]` says of it, the cover of the pack, the link into the synth), ‹ Play ›,
// its wave and time, the volume. ‹ › and ↑ ↓ play the sound before or after it in the pack (its row scrolled into
// view), Space plays or pauses it; the keys are the page's until the dock opens. A sound that ends stops (no next one).
// The volume and the mute are of every sound of the page, kept in localStorage; where the volume of an <audio> can't be
// set (iOS: the system's) only the mute.

const VOLUME_KEY = 'packVolume';
// a sound shorter than this (s) tells its time in tenths
const SHORT = 10;
const MUTED_KEY = 'packMuted';

const stored = (key: string) => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};

const store = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value);
  } catch {
    // (storage refused: the volume holds until the page closes)
  }
};

// whether the volume of an <audio> can be set (iOS keeps it at 1)
export const volumeSettable = () => {
  const probe = document.createElement('audio');
  try {
    probe.volume = 0.5;
  } catch {
    return false;
  }
  return probe.volume === 0.5;
};

// a key taken by what has the focus: a field, or a key, a link, a slider for Space (a key presses itself)
const typing = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
const pressable = (target: EventTarget | null) =>
  target instanceof Element && target.closest('button, a[href], summary, [role="slider"]') !== null;

const part = <T extends Element>(dock: HTMLElement, selector: string) => {
  const element = dock.querySelector<T>(selector);
  if (!element) throw new Error(`The dock has no ${selector}`);
  return element;
};

export const initDock = (dock: HTMLElement, players: Player[]) => {
  if (players.length === 0) return;
  const play = part<HTMLButtonElement>(dock, '[data-dock-play]');
  const [back, ahead] = [-1, 1].map((step) => part<HTMLButtonElement>(dock, `[data-step="${step}"]`));
  const info = part<HTMLElement>(dock, '[data-dock-info]');
  const wave = part<HTMLElement>(dock, '[data-dock-wave]');
  const canvas = part<HTMLCanvasElement>(wave, 'canvas');
  const context = canvas.getContext('2d');
  const time = part<HTMLElement>(dock, '[data-dock-time]');
  const open = part<HTMLAnchorElement>(dock, '[data-dock-open]');
  const mute = part<HTMLButtonElement>(dock, '[data-mute]');
  const level = part<HTMLInputElement>(dock, '[data-volume]');
  let current = -1;

  const draw = (player: Player) => {
    if (player !== players[current]) return;
    const played = playedOf(player);
    if (context) drawWave(context, canvas.width, canvas.height, peaksOf(player), played.share);
    const format = player.duration < SHORT ? tenthsClock : clock;
    const text = `${format(played.time)} / ${format(player.duration)}`;
    if (time.textContent !== text) time.textContent = text;
    tellPosition(wave, played.time, player.duration);
  };

  // the sound of the dock: the one that started last
  const select = (index: number) => {
    if (index !== current) {
      players[current]?.root.classList.remove('current');
      current = index;
      const { root, duration } = players[index];
      root.classList.add('current');
      const template = root.querySelector<HTMLTemplateElement>('template[data-info]');
      info.replaceChildren(template ? template.content.cloneNode(true) : '');
      const link = root.querySelector<HTMLAnchorElement>('a.open');
      if (link) {
        open.href = link.getAttribute('href') ?? open.href;
        open.setAttribute('aria-label', link.getAttribute('aria-label') ?? '');
      }
      wave.setAttribute('aria-valuemax', String(Math.round(duration)));
      back.disabled = index === 0;
      ahead.disabled = index === players.length - 1;
    }
    if (dock.hidden) {
      dock.hidden = false;
      document.documentElement.classList.add('docked');
      // (hidden it had no size)
      fit(canvas);
    }
    draw(players[index]);
  };

  // the sound before or after it in the pack plays from its start; the dock takes it at once (its play event comes as a
  // task: a key pressed again before it steps on from it)
  const step = (by: number) => {
    const next = players[current + by];
    if (!next) return;
    players[current].audio.pause();
    select(current + by);
    seek(next, 0);
    start(next.audio);
    next.root.scrollIntoView?.({ block: 'nearest' });
  };

  players.forEach((player, index) => {
    player.shown = draw;
    player.audio.addEventListener('play', () => {
      // (a sound paused before its event came: stepped over)
      if (player.audio.paused) return;
      select(index);
      play.setAttribute('aria-pressed', 'true');
    });
    player.audio.addEventListener('pause', () => {
      if (index === current) play.setAttribute('aria-pressed', 'false');
    });
  });

  play.addEventListener('click', () => toggle(players[current]));
  back.addEventListener('click', () => step(-1));
  ahead.addEventListener('click', () => step(1));
  wave.addEventListener('click', (event) => pressWave(players[current], wave, event.clientX));
  wave.addEventListener('keydown', (event) => waveKeys(players[current], event));

  document.addEventListener('keydown', (event) => {
    // (a dock taken off the page takes none)
    if (dock.hidden || !dock.isConnected || event.defaultPrevented || typing(event.target)) return;
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      step(event.key === 'ArrowUp' ? -1 : 1);
    } else if (event.key === ' ' && !pressable(event.target)) {
      event.preventDefault();
      toggle(players[current]);
    }
  });

  // the volume: of every sound of the page, the mute over it; 0 is silent as the mute is
  const settable = volumeSettable();
  level.hidden = !settable;
  const kept = Number(stored(VOLUME_KEY) ?? 1);
  let volume = settable && Number.isFinite(kept) ? Math.min(1, Math.max(0, kept)) : 1;
  let muted = stored(MUTED_KEY) === '1';
  const apply = () => {
    const silent = muted || volume === 0;
    for (const { audio } of players) {
      if (settable) audio.volume = volume;
      audio.muted = muted;
    }
    mute.setAttribute('aria-pressed', String(silent));
    level.value = String(silent ? 0 : volume);
    level.style.setProperty('--level', `${(silent ? 0 : volume) * 100}%`);
  };
  mute.addEventListener('click', () => {
    if (muted || volume === 0) {
      muted = false;
      if (volume === 0) volume = 1;
    } else muted = true;
    store(MUTED_KEY, muted ? '1' : '0');
    store(VOLUME_KEY, String(volume));
    apply();
  });
  level.addEventListener('input', () => {
    volume = Number(level.value);
    muted = false;
    store(MUTED_KEY, '0');
    store(VOLUME_KEY, String(volume));
    apply();
  });
  apply();

  // the canvas follows the size of its box (a wider window, a phone turned)
  if ('ResizeObserver' in window)
    new ResizeObserver(() => {
      if (fit(canvas) && players[current]) draw(players[current]);
    }).observe(canvas);
};
