import React from 'react';
import { styled } from 'styled-components';
import hexToRgba from 'hex-to-rgba';
import { theme } from '@chisper/ui-kit';
import { drawnCover, PackListItem } from '@chisper/preset-schema';
import { bucketUrl, PACKS_ORIGIN, PACKS_PROXY } from '../../../synth/services/buckets';
import { bpmLabel, contentsOf } from '../../hooks/pack-list';

const { colors } = theme;

// what a cover is drawn of: a pack of the list or the one chosen (its count: its presets)
export type CoverPack = Pick<PackListItem, 'slug' | 'name' | 'kind' | 'cover' | 'bpm'> & { count: number };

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
  const drawn = React.useMemo(
    () => (source !== undefined ? null : drawnCover({ slug: pack.slug, name: pack.name, cover: pack.cover })),
    [source, pack.cover, pack.slug, pack.name]
  );
  return (
    <Frame className={className} aria-hidden>
      {source !== undefined && (
        <Picture src={source} alt='' loading='lazy' onError={() => setRoute((before) => before + 1)} />
      )}
      {drawn && (
        <Drawn data-testid='drawn-cover' style={{ background: drawn.background }}>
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
