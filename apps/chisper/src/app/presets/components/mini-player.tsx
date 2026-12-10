import React from 'react';
import { styled } from 'styled-components';
import hexToRgba from 'hex-to-rgba';
import { AiOutlineUp } from 'react-icons/ai';
import { text10, text12, theme } from '@chisper/ui-kit';
import { CLIP_BAR } from '@chisper/preset-schema';
import { ScreenKey } from '../../common/components';
import { lengthLabel } from '../../synth/track/track-edit';
import { PresetBrowserState } from '../hooks/use-preset-browser';
import { only, typeOf } from './browser-parts';
import { barsOf, ClipNotes, ClipProgress, usePlayingBar } from './clip-notes';
import { PlayIcon, StopIcon } from './feature-icons';

const { colors } = theme;

// a strip under the list: the selected preset, its Play; a tap opens its card
const Root = styled.div`
  position: relative;
  flex: none;
  display: flex;
  flex-direction: column;
  background: #1b2631;
  border-top: 1px solid ${hexToRgba(colors.white, 0.06)};
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
`;

const Row = styled.div`
  height: 66px;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 0 4px 0 10px;
`;

const Thumb = styled.div`
  flex: none;
  position: relative;
  width: 64px;
  height: 44px;
  display: flex;
  border-radius: 3px;
  background: rgb(0 0 0 / 30%);

  & > div {
    flex: 1 1 auto;
    margin: 4px;
  }

  &.none {
    ${text10};
    align-items: center;
    justify-content: center;
    border: 1px dashed ${colors.primaryDarkMediumContrast};
    background: none;
    color: ${colors.primaryDarkHighContrast};
    font-size: 8px;
    font-weight: 700;
    letter-spacing: 1px;
  }
`;

const Info = styled.div`
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;

  & > * {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
`;

const Name = styled.b`
  font-size: 14.5px;
  line-height: 18px;
  color: ${colors.white};
`;

const Meta = styled.span`
  ${text12};
  font-size: 11.5px;
  color: ${colors.primaryDarkHighContrast};

  &.playing {
    color: ${colors.accent};
  }
`;

const PlayKey = styled(ScreenKey)`
  width: 46px;
  height: 46px;
  padding: 0;
  justify-content: center;
  border-radius: 50%;
  background: ${colors.accent};
  color: ${colors.primaryDark};

  svg {
    font-size: 18px;
    width: 18px;
    height: 18px;
  }

  &:hover:not(:disabled) {
    background: ${colors.accent};
    color: ${colors.primaryDark};
  }

  &[aria-pressed='true'],
  &[aria-pressed='true']:hover {
    background: ${hexToRgba(colors.accent, 0.16)};
    color: ${colors.accent};
  }

  &:disabled {
    opacity: 0.4;
  }
`;

const Up = styled(ScreenKey)`
  width: 36px;
  height: 46px;
  padding: 0;
  justify-content: center;
`;

// the player of a phone under the list: the clip of the selected preset (its notes, how far it plays), its name and
// what it is (the bar of its clip heard), Play (Space of a computer: its clip, else the loop of the track) and the way
// to its card
export const MiniPlayer = ({ browser, onOpen }: { browser: PresetBrowserState; onOpen: () => void }) => {
  const preset = browser.selected;
  const hearing = preset !== null && browser.auditioning === preset.id;
  const bar = usePlayingBar(hearing);
  if (!preset) return null;
  const { clip } = preset;
  const playing = bar !== null && !!clip;
  return (
    <Root role='region' aria-label='Player' onClick={onOpen}>
      <ClipProgress length={clip?.length ?? CLIP_BAR} on={hearing} />
      <Row>
        {browser.hasClip ? (
          <Thumb aria-hidden>
            <ClipNotes clip={clip} playing={false} />
          </Thumb>
        ) : (
          <Thumb className='none'>NO CLIP</Thumb>
        )}
        <Info>
          <Name>{preset.name}</Name>
          <Meta className={playing ? 'playing' : undefined}>
            {playing
              ? `Playing · bar ${bar} of ${barsOf(clip.length)}`
              : [typeOf(preset.info), clip && lengthLabel(clip.length)].filter(Boolean).join(' · ')}
          </Meta>
        </Info>
        <PlayKey
          aria-label={browser.playing ? 'Stop' : 'Play'}
          aria-pressed={browser.playing}
          disabled={!browser.canPlay}
          onClick={only(browser.togglePlay)}
        >
          {browser.playing ? <StopIcon /> : <PlayIcon />}
        </PlayKey>
        <Up aria-label='Open the card' onClick={only(onOpen)}>
          <AiOutlineUp />
        </Up>
      </Row>
    </Root>
  );
};
