import React from 'react';
import { styled } from 'styled-components';
import { Tooltip } from 'antd';
import { AiOutlineLeft, AiOutlineLink, AiOutlineReload, AiOutlineRight, AiOutlineSave } from 'react-icons/ai';
import toast from 'react-hot-toast';
import { LoadProgress, PanelButton, theme, useIsMobile } from '@chisper/ui-kit';
import { useBehaviorSubject } from '@chisper/rxjs-react';
import { useApp } from '../../app';
import { INIT_NAME, usePresets } from '../modules/presets';
import { PRIVATE_PRESET_SHARED, sharePreset } from '../services';
import { useTableReplaceGuard } from '../../synth/wave-table-editor/edited-tables';
import { SaveDialog } from './save-dialog';
import { UsageReporter } from './usage-reporter';

const Dirty = styled.span`
  color: ${theme.colors.secondAccent};
`;

// two rows of equal height: ◀ name Init ▶ on top, a strip of action keys below
const Section = styled.div`
  min-width: 0;
  display: grid;
  grid-template-rows: 1fr 1fr;
  gap: 1px;
  background: ${theme.colors.primaryLowContrast};
`;

const Row = styled.div`
  min-width: 0;
  display: flex;
  gap: 1px;
`;

const RowButton = styled.button`
  border: none;
  background: ${theme.colors.primary};
  font-size: 15px;
  cursor: pointer;
  transition: color 120ms;

  &:hover {
    color: ${theme.colors.secondAccent};
  }
`;

// a square key: ◀, ▶ and Init
const IconButton = styled(RowButton)`
  flex: 0 0 40px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: ${theme.colors.primaryHighContrast};
`;

// the name over the progress of a preset opening: a click opens the browser of the presets, another one closes it;
// lit while it is open (white, a line of the blue under it)
const SectionName = styled(RowButton)`
  position: relative;
  flex: 1 1;
  min-width: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 0 12px;
  color: ${theme.colors.primaryDark};
  font-weight: 600;
  -webkit-tap-highlight-color: transparent;
  transition:
    color 120ms,
    background 120ms,
    box-shadow 120ms;

  &[aria-expanded='true'] {
    background: ${theme.colors.white};
    box-shadow: inset 0 -2px 0 ${theme.colors.secondAccent};
  }
`;

const NameText = styled.span`
  position: relative;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
`;

// (its own component: the progress of a download changes with every chunk, the section renders not)
const OpeningProgress = () => {
  const [{ $loadProgress }] = usePresets();
  const progress = useBehaviorSubject($loadProgress);
  return <LoadProgress progress={progress} look='fill' color={theme.colors.secondAccent} />;
};

interface SectionProps {
  // more keys after Save and Share
  actions?: React.ReactNode;
  className?: string;
}

export const PresetSection = ({ actions, className }: SectionProps) => {
  const [{ $saveRequest }] = useApp();
  const [{ $current, $dirty, $opening, $browserOpen, $own, $opened }, { next, prev, reset, toggleBrowser }] =
    usePresets();
  const current = useBehaviorSubject($current);
  const dirty = useBehaviorSubject($dirty);
  // a preset opening shows its name at once ('Loading…' until it is known: a link)
  const opening = useBehaviorSubject($opening);
  const name = opening ? (opening.name ?? 'Loading…') : (current?.name ?? INIT_NAME);
  const browserOpen = useBehaviorSubject($browserOpen);
  // (no tooltip of the name on a phone: a tap shows it over the header, kept while the browser is open)
  const isMobile = useIsMobile();
  // another preset over a drawn table asks first
  const { guard, dialog } = useTableReplaceGuard();
  const [saveOpen, setSaveOpen] = React.useState(false);

  // Cmd/Ctrl+S
  React.useEffect(() => {
    const subscription = $saveRequest.subscribe(() => setSaveOpen(true));
    return () => subscription.unsubscribe();
  }, [$saveRequest]);

  const share = () => {
    if (!current) {
      toast.error('Save the preset first to share it');
      return;
    }
    // (one of the account private: its row of Mine, else as it opened)
    const own = $own.value?.find(({ id }) => id === current.id);
    const opened = $opened.value;
    const isPrivate = own ? own.private : opened?.id === current.id && opened.private === true;
    sharePreset(current.id, isPrivate ? PRIVATE_PRESET_SHARED : undefined);
  };

  return (
    <Section className={className}>
      <Row>
        <IconButton aria-label='Previous preset' onClick={() => guard(prev)}>
          <AiOutlineLeft />
        </IconButton>
        <Tooltip title={isMobile ? undefined : browserOpen ? 'Close the presets' : 'Browse presets'}>
          <SectionName aria-expanded={browserOpen} onClick={toggleBrowser}>
            <OpeningProgress />
            <NameText>
              {name}
              {!opening && dirty && <Dirty> *</Dirty>}
            </NameText>
          </SectionName>
        </Tooltip>
        <Tooltip title='Init preset'>
          <IconButton aria-label='Init preset' onClick={() => guard(reset)}>
            <AiOutlineReload />
          </IconButton>
        </Tooltip>
        <IconButton aria-label='Next preset' onClick={() => guard(next)}>
          <AiOutlineRight />
        </IconButton>
      </Row>
      <Row>
        <Tooltip title='Save as a new preset (⌘S)'>
          <PanelButton icon={<AiOutlineSave />} onClick={() => setSaveOpen(true)}>
            Save
          </PanelButton>
        </Tooltip>
        <Tooltip title='Copy link'>
          <PanelButton icon={<AiOutlineLink />} onClick={share}>
            Share
          </PanelButton>
        </Tooltip>
        {actions}
      </Row>
      <SaveDialog open={saveOpen} onClose={() => setSaveOpen(false)} />
      <UsageReporter />
      {dialog}
    </Section>
  );
};
