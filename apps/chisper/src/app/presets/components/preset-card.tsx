import React from 'react';
import { styled } from 'styled-components';
import cls from 'classnames';
import hexToRgba from 'hex-to-rgba';
import { Popconfirm, Tooltip } from 'antd';
import {
  AiFillStar,
  AiOutlineDown,
  AiOutlineEdit,
  AiOutlineExpandAlt,
  AiOutlineFire,
  AiOutlineFlag,
  AiOutlineLeft,
  AiOutlineLink,
  AiOutlineRight,
  AiOutlineStar,
} from 'react-icons/ai';
import { Turnstile } from '@marsidev/react-turnstile';
import toast from 'react-hot-toast';
import { keepFocus, text10, text12, textBold12, theme } from '@chisper/ui-kit';
import { categoryLabel, FEATURE_LOOKS, tagLabel } from '@chisper/preset-schema';
import {
  DownloadIcon,
  Ext,
  screenScrollStyle,
  SCREEN_LINE,
  ScreenKey,
  TipWrap,
} from '../../common/components';
import { ExportPresetWav } from '../../synth/track/components/export-wav-dialog';
import { exportMidi } from '../../synth/track/export-midi';
import { lengthLabel } from '../../synth/track/track-edit';
import { PresetBrowserState, SelectedPreset } from '../hooks/use-preset-browser';
import { reportPreset, sharePreset, TURNSTILE_SITE_KEY, useCaptchaTimeout } from '../services';
import { BlockedTip, LISTS, NARROWER_WINDOW, programOf, typeOf } from './browser-parts';
import { barsOf, ClipNotes, usePlayingBar } from './clip-notes';
import { FEATURE_ICONS, PlayIcon, StopIcon } from './feature-icons';
import { FILTER_FEATURES } from './preset-filters';
import { PresetMacros } from './preset-macros';

const { colors } = theme;

// the card of the selected preset: its clip over what it is, its keys at the bottom (the rest scrolled above them)
const Root = styled.section`
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
`;

const Body = styled.div`
  ${screenScrollStyle};
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 12px 14px;

  .phone & {
    gap: 12px;
    padding: 10px 12px 14px;
  }
`;

// the clip of the preset on a darker screen, its macros under it (a desktop)
const ClipBox = styled.div`
  flex: none;
  display: flex;
  flex-direction: column;
  border: 1px solid ${hexToRgba(colors.white, 0.06)};
  border-radius: 3px;
  background: rgb(0 0 0 / 30%);
  overflow: hidden;

  .phone & {
    border: none;
    background: none;
  }
`;

// the clip: its notes, the key that plays it under them
const ClipScreen = styled.div`
  flex: none;
  display: flex;
  flex-direction: column;
  height: 172px;

  .phone & {
    height: auto;
  }
`;

// its head and its notes: a click opens it in the piano roll (the clip known, not while REC records), hovered the edge
// of the accent of the loop as the clip right of the keys
const ClipView = styled.div`
  position: relative;
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  border-radius: 3px;
  box-shadow: inset 0 0 0 1px transparent;
  transition: box-shadow 150ms;

  .phone & {
    flex: none;
  }

  &[role='button'] {
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
  }

  &[role='button']:hover {
    box-shadow: inset 0 0 0 1px ${colors.secondAccent};
  }
`;

// the expand of the clip right of the keys: in its head, on a phone in the corner of its notes
const OpenMark = styled.span`
  display: flex;
  margin-left: 8px;
  font-size: 13px;
  color: ${colors.primaryDarkHighContrast};
  transition: color 150ms;

  ${ClipView}:hover & {
    color: ${colors.white};
  }

  .phone & {
    position: absolute;
    top: 6px;
    right: 6px;
    margin: 0;
    font-size: 16px;
    pointer-events: none;
  }
`;

const ClipHead = styled.div`
  ${text10};
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 26px;
  padding: 0 10px;
  border-bottom: ${SCREEN_LINE};
  color: ${colors.primaryDarkHighContrast};
  font-weight: 700;
  letter-spacing: 1.5px;

  & > span + span {
    display: flex;
    align-items: center;
    font-weight: 600;
    letter-spacing: 0.3px;
  }
`;

const Notes = styled(ClipNotes)`
  flex: 1 1 auto;
  margin: 6px 10px;

  .phone & {
    flex: none;
    height: 112px;
    margin: 0;
    border-radius: 3px;
    background: rgb(0 0 0 / 30%);
  }
`;

const PlayRow = styled.div`
  flex: none;
  display: flex;
  align-items: center;
  gap: 10px;
  height: 40px;
  padding: 0 10px;
  border-top: ${SCREEN_LINE};

  .phone & {
    height: auto;
    padding: 8px 0 0;
    border-top: none;
    flex-direction: column;
    align-items: stretch;
    gap: 6px;
  }
`;

// Play of the clip: the green of Play of the track, a line of it while it plays
const PlayKey = styled.button.attrs({ type: 'button', onMouseDown: keepFocus })`
  ${textBold12};
  flex: none;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 26px;
  padding: 0 12px;
  border: none;
  border-radius: 2px;
  background: ${colors.accent};
  color: ${colors.primaryDark};
  letter-spacing: 1px;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
  transition:
    background 120ms,
    color 120ms;

  svg {
    width: 14px;
    height: 14px;
  }

  &[aria-pressed='true'] {
    background: ${hexToRgba(colors.accent, 0.16)};
    color: ${colors.accent};
  }

  &:disabled {
    opacity: 0.4;
    cursor: default;
  }

  &:focus-visible {
    outline: 1px solid ${colors.white};
  }

  .phone & {
    height: 46px;
    font-size: 14px;
  }
`;

const Small = styled.span`
  ${text12};
  color: ${colors.primaryDarkHighContrast};
  font-variant-numeric: tabular-nums;

  .phone ${PlayRow} > & {
    text-align: center;
  }
`;

// the files of the clip (a computer), right of the row of its Play
const Files = styled.div`
  flex: none;
  display: flex;
  gap: 4px;
  margin-left: auto;
`;

// a file of the clip saved: the icon and the extension of the piano roll, on the dark of the clip (narrower than
// there: with PLAY CLIP in the narrower card)
const FileKey = styled(ScreenKey)`
  height: 26px;
  gap: 3px;
  padding: 0 5px;
  border: 1px solid ${colors.primaryDarkMediumContrast};
  font-size: 11px;

  &:disabled {
    opacity: 0.4;
  }
`;

// a key of a file and its tip (why it is off, else what it saves)
const FileTip = ({ tip, children }: React.PropsWithChildren<{ tip: string }>) => (
  <Tooltip title={tip}>
    <TipWrap>{children}</TipWrap>
  </Tooltip>
);

// the files of the clip of the preset: its notes as a .mid, its sound as a .wav (the preset as it was saved, the
// dialog of the export of the piano roll); off until the preset is known
const ClipFiles = ({ preset }: { preset: SelectedPreset }) => {
  const { saved } = preset;
  return (
    <Files role='group' aria-label='Download'>
      <FileTip tip={saved ? 'Download .mid' : 'Loading its clip…'}>
        <FileKey
          aria-label='Export MIDI'
          disabled={!saved}
          onClick={() => saved && exportMidi(saved.clip, 'card')}
        >
          <DownloadIcon />
          <Ext>.mid</Ext>
        </FileKey>
      </FileTip>
      <ExportPresetWav
        preset={preset}
        saved={saved}
        renderKey={(why, onClick) => (
          <FileTip tip={why ?? 'Export .wav'}>
            <FileKey aria-label='Export WAV' disabled={why !== null} onClick={onClick}>
              <DownloadIcon />
              <Ext>.wav</Ext>
            </FileKey>
          </FileTip>
        )}
      />
    </Files>
  );
};

// no clip: what Space plays instead
const NoClip = styled.div`
  ${text12};
  flex: none;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 172px;
  padding: 0 16px;
  border: 1px dashed ${colors.primaryDarkMediumContrast};
  border-radius: 3px;
  color: ${colors.primaryDarkHighContrast};
  text-align: center;

  & > b {
    ${text10};
    font-weight: 700;
    letter-spacing: 1.5px;
  }

  .phone & {
    height: 112px;
  }
`;

const Meta = styled.div`
  ${text10};
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  color: ${colors.primaryDarkHighContrast};
  font-weight: 600;
  letter-spacing: 0.5px;
`;

const Program = styled.span`
  color: ${colors.accent};
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  letter-spacing: 1px;
`;

const Origin = styled.span`
  padding: 0 5px;
  border: 1px solid ${colors.primaryDarkMediumContrast};
  border-radius: 2px;
  font-size: 9px;
  line-height: 15px;
  letter-spacing: 1px;
  text-transform: uppercase;
`;

const Listeners = styled.span`
  display: flex;
  align-items: center;
  gap: 3px;
  margin-left: auto;
  font-variant-numeric: tabular-nums;
`;

const Name = styled.h3`
  margin: -8px 0 0;
  font-size: 24px;
  line-height: 28px;
  font-weight: 700;
  color: ${colors.white};
  overflow-wrap: anywhere;
`;

const Type = styled.div`
  ${text12};
  margin-top: -10px;
  color: ${colors.secondAccent};
  font-weight: 600;

  &:empty {
    display: none;
  }
`;

// the pack the preset is of: a key into it (the tab of the packs)
const PackKey = styled.button.attrs({ type: 'button', onMouseDown: keepFocus })`
  ${text12};
  align-self: flex-start;
  display: flex;
  align-items: center;
  gap: 6px;
  max-width: 100%;
  margin-top: -6px;
  padding: 0;
  border: none;
  background: none;
  color: ${colors.white};
  font-weight: 600;
  text-align: left;
  cursor: pointer;

  b {
    ${text10};
    flex: none;
    color: ${colors.primaryDarkHighContrast};
    font-weight: 700;
    letter-spacing: 1.5px;
  }

  span {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  svg {
    flex: none;
    color: ${colors.primaryDarkHighContrast};
  }

  &:hover span {
    color: ${colors.secondAccent};
  }

  &:focus-visible {
    outline: 1px solid ${colors.secondAccent};
  }
`;

const Tags = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
`;

const Tag = styled.span`
  ${text10};
  height: 20px;
  display: flex;
  align-items: center;
  padding: 0 8px;
  border-radius: 2px;
  background: ${hexToRgba(colors.primaryDarkMediumContrast, 0.55)};
  color: ${colors.white};
  font-weight: 600;
`;

const Description = styled.p`
  margin: 0;
  font-size: 13px;
  line-height: 19px;
  color: ${hexToRgba(colors.white, 0.78)};
  overflow-wrap: anywhere;

  &.none {
    color: ${hexToRgba(colors.primaryDarkHighContrast, 0.7)};
  }
`;

const Features = styled.div`
  display: flex;
  flex-direction: column;
  gap: 8px;
`;

const Heading = styled.div`
  ${text10};
  color: ${colors.primaryDarkHighContrast};
  font-weight: 700;
  letter-spacing: 1.5px;
`;

// a feature: its icon, its name level with it (a line as tall as the icon), its note under them
const Feature = styled.div`
  display: grid;
  grid-template-columns: 16px minmax(0, 1fr);
  column-gap: 8px;
  align-items: start;

  svg {
    width: 16px;
    height: 16px;
    color: ${colors.primaryDarkHighContrast};
  }

  b {
    ${text12};
    display: block;
    line-height: 16px;
    font-weight: 600;
    color: ${colors.white};
  }

  span {
    display: block;
    font-size: 11.5px;
    line-height: 15px;
    color: ${colors.primaryDarkHighContrast};
  }
`;

// the keys of the preset under the card: its star, its link, Edit info of an own one, a report
const Keys = styled.div`
  flex: none;
  display: flex;
  gap: 4px;
  padding: 8px 14px 12px;
  border-top: ${SCREEN_LINE};

  .phone & {
    gap: 6px;
    padding: 8px 12px;
  }

  & > span {
    flex: 1 1 0;
    display: flex;
  }
`;

const CardKey = styled(ScreenKey)`
  flex: 1 1 0;
  min-width: 0;
  height: 30px;
  gap: 5px;
  padding: 0 4px;
  justify-content: center;
  border: 1px solid ${colors.primaryDarkMediumContrast};
  font-size: 11px;
  letter-spacing: 0.5px;
  white-space: nowrap;

  &.star[aria-pressed='true'],
  &.star[aria-pressed='true']:hover {
    color: ${colors.thirdAccent};
    border-color: ${hexToRgba(colors.thirdAccent, 0.5)};
  }

  &.square {
    flex: none;
    width: 30px;
  }

  &:disabled {
    opacity: 0.4;
  }

  /* (the narrower card of a narrower window: the labels alone) */
  ${NARROWER_WINDOW} {
    letter-spacing: 0;

    &:not(.square) svg {
      display: none;
    }
  }

  .phone & {
    height: 46px;
    font-size: 12px;
  }

  .phone &.square {
    width: 46px;
  }
`;

// the top of the card of a phone: back to the list it is of, its place in it and the steps through it
const Top = styled.div`
  flex: none;
  display: flex;
  align-items: center;
  gap: 4px;
  height: 48px;
  padding: 0 4px 0 6px;
  border-bottom: ${SCREEN_LINE};
`;

const Back = styled(ScreenKey)`
  min-width: 0;
  height: 40px;
  font-size: 12px;
  text-transform: none;
  letter-spacing: 0.3px;

  & > span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
`;

const Place = styled.span`
  ${text12};
  flex: none;
  margin-left: auto;
  padding: 0 4px;
  color: ${colors.primaryDarkHighContrast};
  font-variant-numeric: tabular-nums;
`;

const StepKey = styled(ScreenKey)`
  width: 40px;
  height: 40px;
  padding: 0;
  justify-content: center;
`;

const Empty = styled.div`
  ${text12};
  flex: 1 1 auto;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
  color: ${colors.primaryDarkHighContrast};
  text-align: center;
`;

// the clip of the selected preset: its notes (a click on them opens it in the editor of the track: `onOpenClip`), Play
// (a clip of another preset heard: Stop of it, the card shows the one selected), the bar it plays; none: what Space
// plays instead (a phone: no keys, but Stop while Play is on: the loop of the track, or silent until the next preset
// with a clip). Its macros under it: in its frame on a desktop, else a frame of their own
const ClipPanel = ({
  browser,
  preset,
  phone,
  onOpenClip,
}: {
  browser: PresetBrowserState;
  preset: SelectedPreset;
  phone: boolean;
  onOpenClip?: () => void;
}) => {
  const playing = browser.auditioning === preset.id;
  const bar = usePlayingBar(playing);
  if (!browser.hasClip)
    return (
      <>
        <NoClip role='note'>
          <b>NO CLIP</b>
          {!phone && 'Space plays the loop of the track under this preset'}
        </NoClip>
        {phone && browser.playing && (
          <PlayRow>
            <PlayKey aria-pressed onClick={browser.togglePlay}>
              <StopIcon />
              STOP
            </PlayKey>
          </PlayRow>
        )}
        <PresetMacros browser={browser} />
      </>
    );
  const { clip } = preset;
  const blocked = playing ? null : browser.auditionBlocked;
  // a click on it: its clip in the track (the one heard plays on), its editor open (the browser closes)
  const opens = onOpenClip !== undefined && browser.canTakeClip;
  const open = () => {
    if (onOpenClip && browser.takeClip()) onOpenClip();
  };
  const mark = opens && (
    <OpenMark aria-hidden>
      <AiOutlineExpandAlt />
    </OpenMark>
  );
  return (
    <>
      <ClipBox>
        <ClipScreen aria-label='Clip'>
          <ClipView
            {...(opens && {
              role: 'button',
              tabIndex: -1,
              'aria-label': 'Open the clip in the piano roll',
              onMouseDown: keepFocus,
              onClick: open,
            })}
          >
            {!phone && (
              <ClipHead>
                <span>CLIP</span>
                {clip && (
                  <span>
                    {lengthLabel(clip.length)} · {Math.round(clip.bpm)} BPM
                    {mark}
                  </span>
                )}
              </ClipHead>
            )}
            <Notes clip={clip} playing={bar !== null} />
            {phone && mark}
          </ClipView>
          <PlayRow>
            <BlockedTip reason={blocked}>
              <PlayKey
                aria-pressed={playing}
                disabled={blocked !== null}
                onClick={() => (playing ? browser.stopListening() : browser.playClip())}
              >
                {playing ? <StopIcon /> : <PlayIcon />}
                {playing ? 'STOP' : 'PLAY CLIP'}
              </PlayKey>
            </BlockedTip>
            {/* (the bar it plays: a phone; on a computer the playhead over its notes, the files of the clip there) */}
            {phone && clip && (
              <Small>
                Bar {bar ?? 1} of {barsOf(clip.length)}
              </Small>
            )}
            {!phone && <ClipFiles preset={preset} />}
          </PlayRow>
        </ClipScreen>
        {!phone && <PresetMacros browser={browser} inside />}
      </ClipBox>
      {phone && <PresetMacros browser={browser} />}
    </>
  );
};

// shown only when the visitor has to interact (a managed widget): over the window, right
const ReportCaptcha = styled.div`
  position: fixed;
  top: 120px;
  right: 16px;
  z-index: 1100;
`;

// a report of the preset, confirmed first, sent with a Turnstile token of its own: its widget is made once confirmed
// and removed as it answers (no token: no report, a toast tells why)
const ReportKey = ({ id }: { id: string }) => {
  const [reporting, setReporting] = React.useState(false);
  const [checking, setChecking] = React.useState(false);
  const fail = React.useCallback((message: string) => {
    setChecking(false);
    toast.error(message);
  }, []);

  const giveUp = React.useCallback(() => fail('The captcha did not answer'), [fail]);
  const onBeforeInteractive = useCaptchaTimeout(checking || null, giveUp);

  const report = (turnstileToken: string) => {
    setChecking(false);
    reportPreset(id, turnstileToken)
      .then(() => toast.success('Thanks, the preset has been reported'))
      .catch((e) => toast.error(e.message));
  };
  return (
    <>
      <Popconfirm
        title='Report this preset?'
        okText='Report'
        open={reporting}
        onOpenChange={setReporting}
        onConfirm={() => setChecking(true)}
      >
        <CardKey
          className={cls('square', { open: reporting })}
          aria-label='Report preset'
          disabled={checking}
        >
          <AiOutlineFlag />
        </CardKey>
      </Popconfirm>
      {checking && (
        <ReportCaptcha>
          <Turnstile
            siteKey={TURNSTILE_SITE_KEY}
            options={{ appearance: 'interaction-only' }}
            onSuccess={report}
            onBeforeInteractive={onBeforeInteractive}
            onError={() => fail('The captcha failed, try again')}
            onUnsupported={() => fail('Captcha is not supported by this browser')}
          />
        </ReportCaptcha>
      )}
    </>
  );
};

// what EDIT INFO does, or why it is off: a preset of another browser, its info not known yet (edited as empty, a
// Save would wipe it)
const editTip = (own: boolean, infoKnown: boolean) => {
  if (!own) return 'Only presets saved from this browser';
  return infoKnown ? 'Edit info: its category, tags and description' : 'Loading its info…';
};

const PresetKeys = ({
  browser,
  preset,
  phone,
}: {
  browser: PresetBrowserState;
  preset: SelectedPreset;
  phone: boolean;
}) => {
  const favorite = browser.favorites.has(preset.id);
  const own = browser.mine.has(preset.id);
  return (
    <Keys>
      <CardKey
        className='star'
        aria-label={favorite ? 'Remove from Favorites' : 'Add to Favorites'}
        aria-pressed={favorite}
        onClick={() => browser.toggleFavorite(preset.id)}
      >
        {favorite ? <AiFillStar /> : <AiOutlineStar />}
        FAVORITE
      </CardKey>
      <CardKey aria-label='Copy link' onClick={() => sharePreset(preset.id)}>
        <AiOutlineLink />
        {phone ? 'LINK' : 'COPY LINK'}
      </CardKey>
      <Tooltip title={editTip(own, preset.infoKnown)}>
        <TipWrap>
          <CardKey aria-label='Edit info' disabled={!own || !preset.infoKnown} onClick={browser.editSelected}>
            <AiOutlineEdit />
            EDIT INFO
          </CardKey>
        </TipWrap>
      </Tooltip>
      {/* (another preset selected: a confirm of its own, never one left open over it) */}
      <ReportKey key={preset.id} id={preset.id} />
    </Keys>
  );
};

interface Props {
  browser: PresetBrowserState;
  // a phone: the card in place of the list, back to it on its top (none: the card beside the list)
  phone?: boolean;
  onBack?: () => void;
  // the editor of the clip of the track opened (the roll over the synth, the screen of the clip of a phone) once a
  // click on the clip of the card took it into the track (none: the clip is no key)
  onOpenClip?: () => void;
  className?: string;
}

// the card of the selected preset (the one opening, else the current one): its clip and Play, its number in the list,
// whose it is, its listeners, its name, type, tags and description, what it does, its keys
export const PresetCard = ({ browser, phone = false, onBack, onOpenClip, className }: Props) => {
  const preset = browser.selected;
  const { category } = browser.filter;
  return (
    <Root aria-label='Preset card' className={cls(className, { phone })}>
      {onBack && (
        <Top>
          <Back aria-label='Back to the list' onClick={onBack}>
            <AiOutlineDown />
            <span>
              {LISTS[browser.tab].label}
              {category && ` · ${categoryLabel(category)}`}
            </span>
          </Back>
          {browser.index >= 0 && browser.total !== null && (
            <Place>
              {browser.index + 1} of {browser.total}
            </Place>
          )}
          <StepKey aria-label='Previous preset in the list' onClick={() => browser.step(-1)}>
            <AiOutlineLeft />
          </StepKey>
          <StepKey aria-label='Next preset in the list' onClick={() => browser.step(1)}>
            <AiOutlineRight />
          </StepKey>
        </Top>
      )}
      {preset ? (
        <>
          <Body>
            <ClipPanel browser={browser} preset={preset} phone={phone} onOpenClip={onOpenClip} />
            <Meta>
              {browser.index >= 0 && <Program>#{programOf(browser.index)}</Program>}
              <Origin>{preset.factory ? 'Factory' : 'Community'}</Origin>
              {preset.uniqueUsers !== undefined && preset.uniqueUsers > 0 && (
                <Listeners>
                  <AiOutlineFire />
                  {preset.uniqueUsers} {preset.uniqueUsers === 1 ? 'listener' : 'listeners'}
                </Listeners>
              )}
            </Meta>
            <Name>{preset.name}</Name>
            <Type>{typeOf(preset.info)}</Type>
            {preset.pack && (
              <PackKey
                aria-label={`Pack: ${preset.pack.name}`}
                onClick={() => preset.pack && browser.packs.showPack(preset.pack.slug)}
              >
                <b>PACK</b>
                <span>{preset.pack.name}</span>
                <AiOutlineRight />
              </PackKey>
            )}
            {preset.info.tags.length > 0 && (
              <Tags aria-label='Character'>
                {preset.info.tags.map((tag) => (
                  <Tag key={tag}>{tagLabel(tag)}</Tag>
                ))}
              </Tags>
            )}
            {preset.info.description ? (
              <Description>{preset.info.description}</Description>
            ) : (
              <Description className='none'>No description</Description>
            )}
            {preset.features.length > 0 && (
              <Features aria-label='Features'>
                <Heading>FEATURES</Heading>
                {FILTER_FEATURES.filter((feature) => preset.features.includes(feature)).map((feature) => {
                  const { label, hint } = FEATURE_LOOKS[feature];
                  const FeatureIcon = FEATURE_ICONS[feature];
                  return (
                    <Feature key={feature}>
                      <FeatureIcon />
                      <div>
                        <b>{label}</b>
                        {hint && <span>{hint}</span>}
                      </div>
                    </Feature>
                  );
                })}
              </Features>
            )}
          </Body>
          <PresetKeys browser={browser} preset={preset} phone={phone} />
        </>
      ) : (
        <Empty>Init: no preset is open</Empty>
      )}
    </Root>
  );
};
