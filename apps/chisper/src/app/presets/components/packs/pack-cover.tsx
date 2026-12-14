import React from 'react';
import { styled } from 'styled-components';
import hexToRgba from 'hex-to-rgba';
import { theme } from '@chisper/ui-kit';
import { PackListItem } from '@chisper/preset-schema';
import { bucketUrl, PACKS_ORIGIN, PACKS_PROXY } from '../../../synth/services/buckets';
import { bpmLabel, contentsOf } from '../../hooks/pack-list';

const { colors } = theme;

// what a cover is drawn of: a pack of the list or the one chosen (its count: its presets)
export type CoverPack = Pick<PackListItem, 'slug' | 'name' | 'kind' | 'cover' | 'bpm'> & { count: number };

// the inks of a cover drawn for a pack whose picture isn't there (yet, or it doesn't load), by its slug
const INKS = ['#c08be0', '#1abc9c', '#e67e22', '#3498db', '#2ecc71', '#f1c40f', '#e74c3c', '#5dade2'];

const hashOf = (text: string) => [...text].reduce((hash, char) => (hash * 31 + char.charCodeAt(0)) >>> 0, 7);

// the ink on the dark of the screen at a share of it
const tint = (ink: string, share: number) => {
  const value = parseInt(ink.slice(1), 16);
  const dark = [14, 20, 27];
  const rgb = [value >> 16, (value >> 8) & 255, value & 255].map((part, k) =>
    Math.round(dark[k] + (part - dark[k]) * share)
  );
  return `rgb(${rgb.join(', ')})`;
};

// the two lines of the title of a pack without its own: the words of its name before a colon, cut where the lines are
// the most even
const linesOf = (name: string): [string, string] => {
  const title = name.split(':')[0].trim();
  const words = title.split(/\s+/);
  const off = (cut: number) => Math.abs(words.slice(0, cut).join(' ').length - title.length / 2);
  const cut = words.slice(2).reduce((best, _, k) => (off(k + 2) < off(best) ? k + 2 : best), 1);
  return [words.slice(0, cut).join(' '), words.slice(cut).join(' ')];
};

// the bars of the notes drawn on a cover, of its slug: a roll as the clips have them (no clip read: a picture)
const notesOf = (slug: string) => {
  let seed = (hashOf(slug) % 2147483646) + 1;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const notes: { x: number; y: number; width: number; dim: boolean }[] = [];
  let pitch = 12;
  for (let step = 0; step < 24;) {
    const length = random() < 0.7 ? 1 : 2;
    if (random() < 0.72) {
      pitch = Math.max(2, Math.min(20, pitch + Math.round((random() - 0.5) * 7)));
      notes.push({
        x: (step / 24) * 100,
        y: 90 - (pitch / 28) * 84,
        width: (length / 24) * 100 - 0.6,
        dim: notes.length % 3 !== 0,
      });
    }
    step += length;
  }
  return notes;
};

const Frame = styled.span`
  position: relative;
  display: block;
  overflow: hidden;
  border-radius: 3px;
  background: ${colors.primaryDark};
`;

const Picture = styled.img`
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
`;

// drawn on its color: what it has, its notes, its title in two lines, where it is made (sized by its own width)
const Drawn = styled.span`
  position: absolute;
  inset: 0;
  container-type: inline-size;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  padding: 8cqw;
  color: ${colors.white};
  text-align: left;
`;

const Kicker = styled.span`
  font-size: 5.6cqw;
  font-weight: 700;
  letter-spacing: 0.4cqw;
  text-transform: uppercase;
`;

const Roll = styled.span`
  position: relative;
  height: 30cqw;
`;

const Bar = styled.span`
  position: absolute;
  height: 2.2cqw;
  border-radius: 0.6cqw;
`;

const Title = styled.span`
  font-weight: 800;
  line-height: 0.9;
  letter-spacing: -0.4cqw;
  text-transform: uppercase;
  white-space: pre-line;
  overflow-wrap: anywhere;
`;

const Made = styled.span`
  font-size: 4.8cqw;
  font-weight: 600;
  color: ${hexToRgba(colors.white, 0.7)};
`;

// the picture of a pack from the bucket of the covers (through the site where its domain fails: of sound effects
// always, of loops one may have), a pack of loops without one drawn (and one whose picture loads from neither); a
// picture, not what plays: still, in the DOM
export const PackCover = ({ pack, className }: { pack: CoverPack; className?: string }) => {
  const image = 'image' in pack.cover ? pack.cover.image : null;
  // the route of its picture: its domain, the site, none (drawn)
  const [route, setRoute] = React.useState(0);
  const sources = image === null ? [] : [bucketUrl(PACKS_ORIGIN, image), bucketUrl(PACKS_PROXY, image)];
  const source = sources[route];
  const drawn = React.useMemo(() => {
    if (source !== undefined) return null;
    const ink = 'color' in pack.cover ? pack.cover.color : INKS[hashOf(pack.slug) % INKS.length];
    const lines = 'lines' in pack.cover ? pack.cover.lines : linesOf(pack.name);
    const longest = Math.max(...lines.map((line) => line.length), 1);
    return { ink, lines, size: Math.min(14, 82 / (longest * 0.64)), notes: notesOf(pack.slug) };
  }, [source, pack.cover, pack.slug, pack.name]);
  return (
    <Frame className={className} aria-hidden>
      {source !== undefined && (
        <Picture src={source} alt='' loading='lazy' onError={() => setRoute((before) => before + 1)} />
      )}
      {drawn && (
        <Drawn data-testid='drawn-cover' style={{ background: tint(drawn.ink, 0.16) }}>
          <Kicker style={{ color: drawn.ink }}>
            {contentsOf(pack, pack.count)}
            {pack.bpm && ` · ${bpmLabel(pack.bpm)}`}
          </Kicker>
          <Roll>
            {drawn.notes.map((note, k) => (
              <Bar
                key={k}
                style={{
                  left: `${note.x}%`,
                  top: `${note.y}%`,
                  width: `${note.width}%`,
                  background: drawn.ink,
                  opacity: note.dim ? 0.55 : 1,
                }}
              />
            ))}
          </Roll>
          <Title style={{ fontSize: `${drawn.size.toFixed(1)}cqw` }}>
            {drawn.lines.filter(Boolean).join('\n')}
          </Title>
          <Made>
            Made in <span style={{ color: drawn.ink }}>CHISPER</span>
          </Made>
        </Drawn>
      )}
    </Frame>
  );
};
