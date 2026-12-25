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

    // the spectrum of the sounds one after another as bands of light, the frequency up on a log scale: the harmonics
    // of the hum as threads that bend with its pitch, a noise as a haze, the loudest white
    blade: () => {
      // a pause between two sounds
      const gap = 14;
      const columns = sounds.reduce((sum, { cells }) => sum + cells.length, 0) + gap * (sounds.length - 1);
      const rows = sounds[0].cells[0].length;
      const image = new ImageData(columns, rows);
      const stops = [
        [0, rgb('#1b4f72')],
        [0.45, rgb('#3498db')],
        [0.8, rgb('#7fe0a8')],
        [1, [255, 255, 255]],
      ];
      const ramp = (t) => {
        const k = stops.findIndex(([at]) => at >= t);
        const [a, ca] = stops[Math.max(0, k - 1)];
        const [b, cb] = stops[Math.max(0, k)];
        const u = b > a ? (t - a) / (b - a) : 0;
        return ca.map((v, i) => Math.round(v + (cb[i] - v) * u));
      };
      // 1 inside, to 0 over `width` at either end of 0..n - 1
      const fade = (k, n, width) => Math.min(1, (k + 0.5) / width, (n - 0.5 - k) / width);
      let column = 0;
      for (const { cells } of sounds) {
        cells.forEach((cell, k) => {
          // each sound faded in and out at its ends
          const along = fade(k, cells.length, 8);
          for (let y = 0; y < rows; y++) {
            // the top third of the levels
            const t = Math.max(0, (cell[rows - 1 - y] - 0.66) / 0.34);
            const [r, g, b] = ramp(t);
            const alpha = along * fade(y, rows, rows * 0.12) * t ** 1.6;
            image.data.set([r, g, b, Math.round(255 * alpha)], (y * columns + column) * 4);
          }
          column++;
        });
        column += gap;
      }
      const band = document.createElement('canvas');
      band.width = columns;
      band.height = rows;
      band.getContext('2d').putImageData(image, 0, 0);
      const pad = 90;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.globalCompositeOperation = 'lighter';
      for (const [blur, alpha] of [
        [24, 0.5],
        [5, 0.5],
        [0, 1],
      ]) {
        ctx.filter = blur ? `blur(${blur}px)` : 'none';
        ctx.globalAlpha = alpha;
        ctx.drawImage(band, 0, pad, W, H - 2 * pad);
      }
    },

    // noises one after another as gusts of air: each a bundle of threads that hold its energy in equal shares over the
    // frequency (up on a log scale), so the bundle climbs and falls as the noise brightens and darkens and narrows
    // where it has a band; a thread is as bright as the noise is loud, in strokes of its own along the way
    gusts: () => {
      const threads = 150;
      const pad = 40;
      // how much of its width a gust lies over the one before
      const overlap = 0.34;
      const colors = ['#5dade2', '#2ecc71', '#9b59b6', '#7cc4f5', '#1abc9c'];
      const mean = (row, half) =>
        row.map((_, i) => {
          let sum = 0;
          let weight = 0;
          for (let d = -half; d <= half; d++) {
            const w = row[i + d] === undefined ? 0 : 1 + Math.cos((Math.PI * d) / (half + 1));
            sum += w * (row[i + d] ?? 0);
            weight += w;
          }
          return sum / weight;
        });
      // a number 0..1 of a thread, the same at every run
      const random = (...seed) => {
        const v =
          Math.sin(seed.reduce((sum, k, i) => sum + k * [12.9898, 78.233, 37.719][i], 0.5)) * 43758.5453;
        return v - Math.floor(v);
      };
      const gusts = sounds.map(({ cells }) => {
        const power = cells.map((cell) => cell.map((level) => (level ? 10 ** ((level - 1) * 7.2) : 0)));
        const loud = power.map((row) => Math.sqrt(row.reduce((sum, v) => sum + v, 0)));
        const top = Math.max(...loud);
        // the shares of a moment by the rows, evened out over the moments around it: a noise is rough
        const rows = cells[0].map((_, r) =>
          mean(
            power.map((row, c) => row[r] / (loud[c] ** 2 || 1)),
            Math.max(3, Math.round(cells.length / 14))
          )
        );
        const heights = Array.from({ length: threads }, (_, k) => {
          const share = (k + 0.5) / threads;
          const line = cells.map((_, c) => {
            const total = rows.reduce((sum, row) => sum + row[c], 0) || 1;
            let sum = 0;
            for (let r = 0; r < rows.length; r++) {
              const next = sum + rows[r][c] / total;
              if (next >= share) return (r + (share - sum) / (next - sum)) / rows.length;
              sum = next;
            }
            return 1;
          });
          return mean(line, Math.max(2, Math.round(cells.length / 20)));
        });
        return { loud: loud.map((v) => v / top), heights, weight: Math.sqrt(cells.length) };
      });
      const across = gusts.reduce(
        (sum, { weight }, i) => sum + weight * (i < gusts.length - 1 ? 1 - overlap : 1),
        0
      );
      const unit = (W - 2 * pad) / across;
      // the threads once, then the glow of them under them
      const layer = document.createElement('canvas');
      layer.width = W;
      layer.height = H;
      const air = layer.getContext('2d');
      air.globalCompositeOperation = 'lighter';
      air.lineWidth = 1.7;
      let x0 = pad;
      gusts.forEach(({ loud, heights, weight }, i) => {
        const [r, g, b] = rgb(colors[i % colors.length]);
        const n = loud.length;
        const span = weight * unit;
        heights.forEach((line, k) => {
          const speed = 1.5 + 3 * random(k, i);
          const phase = random(i, k, 7);
          const light = air.createLinearGradient(x0, 0, x0 + span, 0);
          air.beginPath();
          for (let c = 0; c < n; c++) {
            // a stroke fades in and out as it goes along, all of them at either end of the gust
            const stroke = Math.sin(Math.PI * (((c / n) * speed + phase) % 1)) ** 0.7;
            const ends = Math.min(1, c / 8, (n - 1 - c) / (n * 0.3));
            const alpha = 0.72 * stroke * ends * loud[c] ** 0.85;
            light.addColorStop(c / (n - 1), `rgb(${r} ${g} ${b} / ${alpha.toFixed(3)})`);
            air.lineTo(x0 + (c / (n - 1)) * span, H - pad - line[c] * (H - 2 * pad));
          }
          air.strokeStyle = light;
          air.stroke();
        });
        x0 += span * (1 - overlap);
      });
      ctx.globalCompositeOperation = 'lighter';
      for (const [blur, alpha] of [
        [22, 0.55],
        [0, 1],
      ]) {
        ctx.filter = blur ? `blur(${blur}px)` : 'none';
        ctx.globalAlpha = alpha;
        ctx.drawImage(layer, 0, 0);
      }
    },
  };

  background();
  DESIGNS[design]();
  ctx.globalCompositeOperation = 'source-over';
  ctx.filter = 'none';
  ctx.globalAlpha = 1;
};
