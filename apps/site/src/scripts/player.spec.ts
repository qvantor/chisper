import { SEEK_STEP, drawWave, initPlayers } from './player';

// the markup of DemoCard.astro, as much of it as the players read
const card = (slug: string, duration: number) => `
  <article data-player data-duration="${duration}">
    <button type="button" data-play aria-pressed="false" aria-label="Play ${slug}"></button>
    <div data-wave data-span="200" role="slider" tabindex="0" aria-label="Position in ${slug}">
      <svg><clipPath><rect data-progress width="0"></rect></clipPath></svg>
    </div>
    <audio preload="none" src="/demos/${slug}.mp3"></audio>
  </article>`;

// a row of a pack (PackRow.astro): its wave a canvas of its peaks
const row = (duration: number, peaks: string) => `
  <li data-player data-duration="${duration}">
    <button type="button" data-play aria-pressed="false" aria-label="Play Coin"></button>
    <div data-wave data-peaks="${peaks}" role="slider" tabindex="0" aria-label="Position in Coin">
      <canvas></canvas>
    </div>
    <audio preload="none"><source src="https://previews.chisper.qvantor.org/a.mp3" type="audio/mpeg" /></audio>
  </li>`;

// a 2D context that records the rectangles of each fill and the clip of the played part (px)
const recording = () => {
  const drawn = { fills: [] as number[][][], clips: [] as number[][], rects: [] as number[][] };
  const context = {
    clearRect: () => undefined,
    beginPath: () => (drawn.rects = []),
    rect: (...rect: number[]) => drawn.rects.push(rect),
    fill: () => drawn.fills.push(drawn.rects),
    clip: () => drawn.clips.push(drawn.rects[0]),
    save: () => undefined,
    restore: () => undefined,
    createLinearGradient: () => ({ addColorStop: () => undefined }),
    fillStyle: '' as unknown,
  };
  return { drawn, context: context as unknown as CanvasRenderingContext2D };
};

// a canvas of 300 × 40 px whose drawing is recorded
const canvasOf = (canvas: HTMLCanvasElement) => {
  const { drawn, context } = recording();
  canvas.getContext = (() => context) as never;
  Object.defineProperty(canvas, 'clientWidth', { value: 300 });
  Object.defineProperty(canvas, 'clientHeight', { value: 40 });
  return drawn;
};

// jsdom has no playback: play and pause set the state and fire their events as a browser does
const playing = new WeakSet<HTMLMediaElement>();

beforeAll(() => {
  Object.defineProperty(HTMLMediaElement.prototype, 'paused', {
    configurable: true,
    get(this: HTMLMediaElement) {
      return !playing.has(this);
    },
  });
  HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) {
    if (!playing.has(this)) {
      playing.add(this);
      this.dispatchEvent(new Event('play'));
    }
    return Promise.resolve();
  };
  HTMLMediaElement.prototype.pause = function (this: HTMLMediaElement) {
    if (playing.delete(this)) this.dispatchEvent(new Event('pause'));
  };
});

const setup = () => {
  document.body.innerHTML = card('acid-bass', 8.5) + card('theremin', 17.3);
  initPlayers();
  const [first, second] = [...document.querySelectorAll<HTMLElement>('[data-player]')].map((root) => ({
    root,
    audio: root.querySelector('audio') as HTMLAudioElement,
    play: root.querySelector('[data-play]') as HTMLButtonElement,
    wave: root.querySelector('[data-wave]') as HTMLElement,
    progress: root.querySelector('[data-progress]') as SVGRectElement,
  }));
  return { first, second };
};

const at = (audio: HTMLAudioElement, time: number) => {
  audio.currentTime = time;
  audio.dispatchEvent(new Event('timeupdate'));
};

describe('initPlayers', () => {
  it('shows the length of each clip before it loads', () => {
    const { first, second } = setup();
    expect(first.wave.getAttribute('aria-valuetext')).toBe('0:00 / 0:08');
    expect(second.wave.getAttribute('aria-valuetext')).toBe('0:00 / 0:17');
    expect(first.progress.getAttribute('width')).toBe('0');
  });

  it('plays a clip on its key and pauses it on the next press', () => {
    const { first } = setup();
    first.play.click();
    expect(first.audio.paused).toBe(false);
    expect(first.play.getAttribute('aria-pressed')).toBe('true');
    expect(first.root.classList.contains('playing')).toBe(true);

    first.play.click();
    expect(first.audio.paused).toBe(true);
    expect(first.play.getAttribute('aria-pressed')).toBe('false');
    expect(first.root.classList.contains('playing')).toBe(false);
  });

  it('plays one clip at a time', () => {
    const { first, second } = setup();
    first.play.click();
    second.play.click();
    expect(first.audio.paused).toBe(true);
    expect(first.play.getAttribute('aria-pressed')).toBe('false');
    expect(second.audio.paused).toBe(false);
    expect(second.play.getAttribute('aria-pressed')).toBe('true');
  });

  it('draws the played part of the wave and tells the position', () => {
    const { first } = setup();
    first.play.click();
    at(first.audio, 4.25);
    expect(Number(first.progress.getAttribute('width'))).toBeCloseTo(100);
    expect(first.wave.getAttribute('aria-valuenow')).toBe('4');
    expect(first.wave.getAttribute('aria-valuetext')).toBe('0:04 / 0:08');
  });

  it('takes no late play event of a clip paused since: it pauses no other', () => {
    const { first, second } = setup();
    second.play.click();
    first.audio.dispatchEvent(new Event('play'));
    expect(second.audio.paused).toBe(false);
    expect(first.play.getAttribute('aria-pressed')).toBe('false');
    expect(first.root.classList.contains('playing')).toBe(false);
  });

  it('goes back to the start when a clip ends', () => {
    const { first } = setup();
    first.play.click();
    at(first.audio, 8.5);
    playing.delete(first.audio);
    first.audio.dispatchEvent(new Event('ended'));
    expect(first.audio.currentTime).toBe(0);
    expect(first.progress.getAttribute('width')).toBe('0');
  });

  it('plays from where the wave is pressed', () => {
    const { first, second } = setup();
    second.play.click();
    first.wave.getBoundingClientRect = () => ({ left: 100, width: 400 }) as DOMRect;
    first.wave.dispatchEvent(new MouseEvent('click', { clientX: 300, bubbles: true }));
    expect(first.audio.currentTime).toBeCloseTo(4.25);
    expect(first.audio.paused).toBe(false);
    expect(second.audio.paused).toBe(true);
  });

  it('moves by ← → within the clip, Home and End to its ends; ↑ ↓ are the page’s', () => {
    const { first } = setup();
    const key = (name: string) => {
      const event = new KeyboardEvent('keydown', { key: name, cancelable: true });
      first.wave.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(key('ArrowRight')).toBe(true);
    expect(first.audio.currentTime).toBe(SEEK_STEP);
    key('ArrowRight');
    expect(first.audio.currentTime).toBe(8.5);
    key('ArrowLeft');
    expect(first.audio.currentTime).toBe(8.5 - SEEK_STEP);
    key('Home');
    expect(first.audio.currentTime).toBe(0);
    key('End');
    expect(first.audio.currentTime).toBe(8.5);
    expect(key('Tab')).toBe(false);
    expect(key('ArrowUp')).toBe(false);
    expect(key('ArrowDown')).toBe(false);
    expect(first.audio.currentTime).toBe(8.5);
    // the arrows don't start it
    expect(first.audio.paused).toBe(true);
  });

  it('plays a sound of a pack in one at a time with the clips', () => {
    document.body.innerHTML = card('acid-bass', 8.5) + row(1.5, '0.5,1,0.25');
    const drawn = canvasOf(document.querySelector('canvas') as HTMLCanvasElement);
    expect(initPlayers()).toHaveLength(2);
    const [clip, sound] = [...document.querySelectorAll('audio')];
    clip.play();
    (document.querySelectorAll('[data-play]')[1] as HTMLButtonElement).click();
    expect(clip.paused).toBe(true);
    expect(sound.paused).toBe(false);
    at(sound, 0.75);
    // the played part: half of the canvas, over the bars of its three peaks
    expect(drawn.clips.at(-1)).toEqual([0, 0, 150, 40]);
    expect(drawn.fills.at(-1)).toHaveLength(3);
  });

  it('gives the players it set up, in the order of the page', () => {
    document.body.innerHTML =
      card('acid-bass', 8.5) + '<article data-player></article>' + card('theremin', 17.3);
    expect(initPlayers().map(({ duration }) => duration)).toEqual([8.5, 17.3]);
  });

  it('tells whoever follows a player every time its wave is drawn', () => {
    document.body.innerHTML = card('acid-bass', 8.5);
    const [player] = initPlayers();
    const told: number[] = [];
    player.shown = ({ audio }) => told.push(audio.currentTime);
    player.play.click();
    at(player.audio, 2);
    player.wave.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
    player.audio.pause();
    expect(told).toEqual([2, 2 + SEEK_STEP, 2 + SEEK_STEP]);
  });
});

describe('drawWave', () => {
  it('draws a bar a peak around the middle, the shortest still a line', () => {
    const { drawn, context } = recording();
    drawWave(context, 100, 40, [1, 0, 0.5, 0.25], 0);
    expect(drawn.fills).toHaveLength(1);
    const [loud, silent, half] = drawn.fills[0];
    // a step of 25 px, a bar 60 % of it in its middle
    expect(loud).toEqual([5, 1, 15, 38]);
    expect(silent).toEqual([30, 19.4, 15, 1.2]);
    expect(half[1]).toBeCloseTo(10.5);
    expect(drawn.clips).toEqual([]);
  });

  it('draws the played part over the bars, up to its share of the width', () => {
    const { drawn, context } = recording();
    drawWave(context, 100, 40, [1, 0, 0.5, 0.25], 0.3);
    expect(drawn.fills).toHaveLength(2);
    expect(drawn.clips).toEqual([[0, 0, 30, 40]]);
  });
});
