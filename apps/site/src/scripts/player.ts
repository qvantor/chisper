import { clock } from './clock';

// The players of the clips (DemoCard.astro) and of the sounds of a pack (PackRow.astro): a play key, the wave (a
// slider of the position: ← → a step, Home and End its ends; ↑ ↓ are the page's, the dock of a pack page takes them)
// and an <audio> of preload none, so nothing loads before a press. One plays at a time: one that starts pauses the
// others. The wave of a clip is an svg, its played part a clip rectangle; the wave of a sound of a pack is drawn on a
// canvas of its peaks (`data-peaks`), its played part over it. The page reads in full without this script; only the
// keys need it.

// a step of the arrows on the wave, seconds
export const SEEK_STEP = 5;

// the colors of a wave on a canvas (those of DemoCard.astro): its bars, the played part from left to right
const BARS = '#5a7fa4';
const PLAYED = ['#3498db', '#2ecc71'];
// the share of a step a bar takes, the shortest bar (px: silence still shows the line)
const BAR_SHARE = 0.6;
const MIN_BAR = 0.6;

// the bars of the peaks (0..1) on a canvas of `width` × `height` px, the part up to `share` of it in the colors of the
// played part
export const drawWave = (
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
  peaks: number[],
  share: number
) => {
  context.clearRect(0, 0, width, height);
  const step = width / Math.max(1, peaks.length);
  const middle = height / 2;
  const bars = (style: string | CanvasGradient) => {
    context.fillStyle = style;
    context.beginPath();
    peaks.forEach((peak, i) => {
      const half = Math.max(MIN_BAR, peak * (middle - 1));
      context.rect((i + (1 - BAR_SHARE) / 2) * step, middle - half, step * BAR_SHARE, half * 2);
    });
    context.fill();
  };
  bars(BARS);
  if (share <= 0) return;
  const gradient = context.createLinearGradient(0, 0, width, 0);
  gradient.addColorStop(0, PLAYED[0]);
  gradient.addColorStop(0.8, PLAYED[1]);
  context.save();
  context.beginPath();
  context.rect(0, 0, share * width, height);
  context.clip();
  bars(gradient);
  context.restore();
};

type Wave =
  // the clip rectangle of the played part of an svg, the width of the wave in the units of its viewBox
  | { kind: 'svg'; progress: SVGRectElement; span: number }
  // a canvas, its peaks
  | { kind: 'canvas'; canvas: HTMLCanvasElement; context: CanvasRenderingContext2D; peaks: number[] };

export type Player = {
  root: HTMLElement;
  audio: HTMLAudioElement;
  play: HTMLButtonElement;
  wave: HTMLElement;
  drawn: Wave;
  duration: number;
  // told every time its wave is drawn: every frame while it plays, at a pause, a seek, its end (the dock of a pack page
  // follows it: dock.ts)
  shown?: (player: Player) => void;
};

// the peaks of the wave of a player (a clip's svg: none)
export const peaksOf = ({ drawn }: Player) => (drawn.kind === 'canvas' ? drawn.peaks : []);

const waveOf = (wave: HTMLElement): Wave | null => {
  const progress = wave.querySelector<SVGRectElement>('[data-progress]');
  if (progress) return { kind: 'svg', progress, span: Number(wave.dataset['span']) };
  const canvas = wave.querySelector('canvas');
  const context = canvas?.getContext('2d');
  if (!canvas || !context) return null;
  const peaks = (wave.dataset['peaks'] ?? '').split(',').filter(Boolean).map(Number);
  return { kind: 'canvas', canvas, context, peaks };
};

const playerOf = (root: HTMLElement): Player | null => {
  const audio = root.querySelector<HTMLAudioElement>('audio');
  const play = root.querySelector<HTMLButtonElement>('[data-play]');
  const wave = root.querySelector<HTMLElement>('[data-wave]');
  const drawn = wave && waveOf(wave);
  if (!audio || !play || !wave || !drawn) return null;
  // the length of the clip is known before it loads (peaks.json, the preview of a sound)
  const duration = Number(root.dataset['duration']);
  return { root, audio, play, wave, drawn, duration };
};

// a canvas at the pixels of its box
export const fit = (canvas: HTMLCanvasElement) => {
  const ratio = window.devicePixelRatio || 1;
  const width = Math.round(canvas.clientWidth * ratio);
  const height = Math.round(canvas.clientHeight * ratio);
  if (canvas.width === width && canvas.height === height) return false;
  canvas.width = width;
  canvas.height = height;
  return true;
};

// an attribute written only when it changes: the values for screen readers change once a second, not every frame
const update = (element: Element, name: string, value: string) => {
  if (element.getAttribute(name) !== value) element.setAttribute(name, value);
};

// the time of a player within its length and its share of it
export const playedOf = ({ audio, duration }: Player) => {
  const time = Math.min(audio.currentTime, duration);
  return { time, share: duration > 0 ? time / duration : 0 };
};

// the position of a wave for screen readers
export const tellPosition = (wave: Element, time: number, duration: number) => {
  update(wave, 'aria-valuenow', String(Math.round(time)));
  update(wave, 'aria-valuetext', `${clock(time)} / ${clock(duration)}`);
};

const show = (player: Player) => {
  const { wave, drawn, duration } = player;
  const { time, share } = playedOf(player);
  if (drawn.kind === 'svg') drawn.progress.setAttribute('width', String(share * drawn.span));
  else drawWave(drawn.context, drawn.canvas.width, drawn.canvas.height, drawn.peaks, share);
  tellPosition(wave, time, duration);
  player.shown?.(player);
};

export const seek = (player: Player, time: number) => {
  player.audio.currentTime = Math.min(Math.max(0, time), player.duration);
  show(player);
};

// a promise of play() rejects when a pause comes first or the browser refuses: nothing to do then
export const start = (audio: HTMLAudioElement) => {
  const playing = audio.play();
  if (playing) playing.catch(() => undefined);
};

// its key: plays it, or pauses it where it plays
export const toggle = ({ audio }: Player) => (audio.paused ? start(audio) : audio.pause());

// a press on a wave (of the player or of the dock) plays from there
export const pressWave = (player: Player, wave: HTMLElement, clientX: number) => {
  const box = wave.getBoundingClientRect();
  if (box.width <= 0) return;
  seek(player, ((clientX - box.left) / box.width) * player.duration);
  if (player.audio.paused) start(player.audio);
};

// a key on a wave (of the player or of the dock): ← → a step, Home and End its ends; the others not taken
export const waveKeys = (player: Player, event: KeyboardEvent) => {
  const time = player.audio.currentTime;
  const to: Record<string, number> = {
    ArrowLeft: time - SEEK_STEP,
    ArrowRight: time + SEEK_STEP,
    Home: 0,
    End: player.duration,
  };
  const target = to[event.key];
  if (target === undefined) return;
  event.preventDefault();
  seek(player, target);
};

// the players of a page, set up (those without their parts left out), in the order of the page
export const initPlayers = (root: ParentNode = document): Player[] => {
  const players = [...root.querySelectorAll<HTMLElement>('[data-player]')]
    .map(playerOf)
    .filter((player): player is Player => player !== null);
  let frame = 0;

  // the played part follows the time every frame while a clip plays (timeupdate comes 4 times a second)
  const follow = () => {
    const playing = players.find((player) => !player.audio.paused);
    if (!playing) {
      frame = 0;
      return;
    }
    show(playing);
    frame = requestAnimationFrame(follow);
  };

  for (const player of players) {
    const { audio, play, wave, root: element } = player;
    play.addEventListener('click', () => toggle(player));
    audio.addEventListener('play', () => {
      // (the event comes as a task after play(): a clip paused since, two presses at once, plays no more and pauses
      // none)
      if (audio.paused) return;
      for (const other of players) if (other !== player && !other.audio.paused) other.audio.pause();
      play.setAttribute('aria-pressed', 'true');
      element.classList.add('playing');
      if (!frame) frame = requestAnimationFrame(follow);
    });
    audio.addEventListener('pause', () => {
      play.setAttribute('aria-pressed', 'false');
      element.classList.remove('playing');
      show(player);
    });
    audio.addEventListener('timeupdate', () => show(player));
    audio.addEventListener('ended', () => seek(player, 0));
    wave.addEventListener('click', (event) => pressWave(player, wave, event.clientX));
    wave.addEventListener('keydown', (event) => waveKeys(player, event));
    if (player.drawn.kind === 'canvas') fit(player.drawn.canvas);
    show(player);
  }
  // the canvases follow the size of their boxes (a wider window, a phone turned)
  const canvases = players.filter(({ drawn }) => drawn.kind === 'canvas');
  if (canvases.length && 'ResizeObserver' in window) {
    const resized = new ResizeObserver(() => {
      for (const player of canvases)
        if (player.drawn.kind === 'canvas' && fit(player.drawn.canvas)) show(player);
    });
    for (const player of canvases) if (player.drawn.kind === 'canvas') resized.observe(player.drawn.canvas);
  }
  return players;
};
