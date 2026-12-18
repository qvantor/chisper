// How a cover of an article is drawn (article-covers.mjs): on a canvas of a page, from what sound-analysis.mjs read of
// its sounds, on the dark of the site with its colors. One function, whole in itself: the page gets its source
// (`${drawCover}`), nothing of this module.
export const drawCover = (canvas, design, sounds, plan) => {
  const ctx = canvas.getContext('2d');
  const { width: W, height: H } = canvas;
  const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

  // the page of the site (--page), lit green on the right and blue at the top left as its Open Graph images are
  const background = () => {
    ctx.fillStyle = '#0e151b';
    ctx.fillRect(0, 0, W, H);
    for (const [x, y, r, color] of [
      [W * 0.85, H * 0.3, W * 0.44, 'rgb(46 204 113 / 14%)'],
      [0, 0, W / 2, 'rgb(52 152 219 / 16%)'],
    ]) {
      const glow = ctx.createRadialGradient(x, y, 0, x, y, r);
      glow.addColorStop(0, color);
      glow.addColorStop(1, 'rgb(14 21 27 / 0%)');
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, W, H);
    }
  };

  const DESIGNS = {
    // the pitch of each sound and its harmonics as lines of light, each sound across the whole width, the frequency
    // up on a log scale from `low` to `high`: lasers falling and rising across one another
    beams: () => {
      const colors = ['#2ecc71', '#3498db', '#9b59b6', '#7cc4f5', '#f1c40f'];
      const { low, high } = plan;
      const y = (f) => H - ((Math.log(f) - Math.log(low)) / (Math.log(high) - Math.log(low))) * H;
      ctx.globalCompositeOperation = 'lighter';
      ctx.lineCap = 'butt';
      ctx.lineJoin = 'round';
      // a harmonic in runs of one alpha (a 24th), each one path: no beads where the pieces would meet
      const strokes = (blur, width, gain) => {
        ctx.filter = blur ? `blur(${blur}px)` : 'none';
        sounds.forEach(({ frames, gain: own }, i) => {
          const [r, g, b] = rgb(colors[i % colors.length]);
          const n = frames.length;
          const at = (j, h) => [(j / (n - 1)) * W, y(frames[j].f0 * h)];
          for (let h = 1; h <= frames[0].amps.length; h++) {
            let run = null;
            const end = () => {
              if (run?.alpha > 0) {
                ctx.strokeStyle = `rgb(${r} ${g} ${b} / ${Math.min(1, run.alpha)})`;
                ctx.lineWidth = width * (h === 1 ? 1.5 : 1);
                ctx.beginPath();
                run.points.forEach(([px, py], k) => (k ? ctx.lineTo(px, py) : ctx.moveTo(px, py)));
                ctx.stroke();
              }
              run = null;
            };
            for (let j = 1; j < n; j++) {
              const p = frames[j - 1];
              const q = frames[j];
              // no line across a jump of more than a fifth, nor from under the bottom (the onset of a note)
              const alpha =
                Math.abs(Math.log2(q.f0 / p.f0)) > 0.58 || Math.min(p.f0, q.f0) * h < low
                  ? 0
                  : Math.round(
                      24 *
                        own *
                        gain *
                        Math.min(p.level, q.level) ** 2 *
                        Math.min(p.amps[h - 1], q.amps[h - 1]) ** 0.85
                    ) / 24;
              if (run?.alpha !== alpha) {
                end();
                run = { alpha, points: [at(j - 1, h)] };
              }
              run.points.push(at(j, h));
            }
            end();
          }
        });
      };
      strokes(14, 10, 0.9);
      strokes(0, 2.6, 1.5);
    },

    // each sound a tile of square pixels in four levels, its spectrum over time: the screens of the old consoles
    pixels: () => {
      const colors = ['#2ecc71', '#3498db', '#f1c40f', '#9b59b6', '#5dade2', '#e67e22', '#1abc9c', '#e74c3c'];
      const columns = 4;
      const gap = 36;
      const pad = 72;
      const rows = Math.ceil(sounds.length / columns);
      const tw = (W - 2 * pad - (columns - 1) * gap) / columns;
      const th = (H - 2 * pad - (rows - 1) * gap) / rows;
      sounds.forEach(({ cells }, i) => {
        const x0 = pad + (i % columns) * (tw + gap);
        const y0 = pad + Math.floor(i / columns) * (th + gap);
        ctx.shadowBlur = 0;
        ctx.fillStyle = 'rgb(255 255 255 / 3%)';
        ctx.beginPath();
        ctx.roundRect(x0, y0, tw, th, 10);
        ctx.fill();
        const n = cells.length;
        const m = cells[0].length;
        const cell = Math.min(tw / n, th / m);
        const [r, g, b] = rgb(colors[i % colors.length]);
        for (let x = 0; x < n; x++)
          for (let y = 0; y < m; y++) {
            // the top 65 % of the levels in four steps, the loudest glowing
            const level = Math.floor((Math.max(0, cells[x][m - 1 - y] - 0.35) / 0.65) * 4) / 4;
            if (level <= 0) continue;
            ctx.fillStyle = `rgb(${r} ${g} ${b} / ${level})`;
            ctx.shadowColor = `rgb(${r} ${g} ${b} / 80%)`;
            ctx.shadowBlur = level >= 0.75 ? 14 : 0;
            ctx.fillRect(
              x0 + (tw - n * cell) / 2 + x * cell + 1.5,
              y0 + (th - m * cell) / 2 + y * cell + 1.5,
              cell - 3,
              cell - 3
            );
          }
      });
      ctx.shadowBlur = 0;
    },

    // a game played: its events one after another as the bars of their waves (as the players of the packs draw a
    // sound), each wider by the root of its length, over the bars of its ambience along the whole way
    session: () => {
      const [bed, ...events] = sounds;
      const colors = [
        ['#7cc4f5', '#3498db'],
        ['#c39bd3', '#9b59b6'],
        ['#f1c40f', '#f39c12'],
        ['#e67e22', '#e74c3c'],
        ['#2ecc71', '#1abc9c'],
      ];
      const mid = H / 2;
      const step = 9;
      const share = 0.6;
      const bars = (peaks, x0, width, height, style, min = 1) => {
        const n = Math.floor(width / step);
        ctx.fillStyle = style;
        ctx.beginPath();
        for (let i = 0; i < n; i++) {
          const half = Math.max(min, peaks[Math.floor((i / n) * peaks.length)] * height);
          ctx.roundRect(x0 + i * step + ((1 - share) * step) / 2, mid - half, step * share, half * 2, 3);
        }
        ctx.fill();
      };
      bars(bed.peaks, 0, W, H * 0.08, 'rgb(90 127 164 / 35%)', 2);
      const pad = 70;
      const gap = 60;
      const weights = events.map(({ duration }) => 0.5 + Math.sqrt(duration));
      const total = weights.reduce((sum, weight) => sum + weight, 0);
      let x = pad;
      events.forEach(({ peaks }, i) => {
        const width = ((W - 2 * pad - gap * (events.length - 1)) * weights[i]) / total;
        const [edge, middle] = colors[i % colors.length];
        const gradient = ctx.createLinearGradient(0, mid - H * 0.37, 0, mid + H * 0.37);
        gradient.addColorStop(0, edge);
        gradient.addColorStop(0.5, middle);
        gradient.addColorStop(1, edge);
        ctx.filter = 'blur(16px)';
        ctx.globalAlpha = 0.55;
        bars(peaks, x, width, H * 0.37, gradient);
        ctx.filter = 'none';
        ctx.globalAlpha = 1;
        bars(peaks, x, width, H * 0.37, gradient);
        x += width + gap;
      });
    },
  };

  background();
  DESIGNS[design]();
  ctx.globalCompositeOperation = 'source-over';
  ctx.filter = 'none';
  ctx.globalAlpha = 1;
};
