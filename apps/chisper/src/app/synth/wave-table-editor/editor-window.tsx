import React from 'react';
import ReactDOM from 'react-dom';
import { styled } from 'styled-components';
import cls from 'classnames';
import { AiOutlineClose } from 'react-icons/ai';
import { HighlightOutlined, SoundOutlined } from '@ant-design/icons';
import { useBehaviorSubject } from '@chisper/rxjs-react';
import { theme } from '@chisper/ui-kit';
import {
  Bar,
  BarTitle,
  Choice,
  DownloadIcon,
  Ext,
  HeaderTabs,
  Key,
  NewClipIcon,
  SECTION_SHADOW,
  Segment,
  ShortcutsIcon,
  ShortcutsPopover,
  Spacer,
  TipKey,
} from '../../common/components';
import { useOscillatorContext, useTableName } from '../oscillator/hooks';
import { EditedBadge } from './edited-badge';
import { EDITOR_SHORTCUTS } from './editor-shortcuts';
import { useEditorKeys } from './hooks/use-editor-keys';
import { EditorTab, TableEditorProvider, useTableEditor } from './modules/table-editor';
import { exportTable } from './export-table';
import WaveTableEditor from './index';

// over the synth from under its header to the bottom, over the roll: a section of the synth, its header, the editor
// under it
const Root = styled.div`
  position: fixed;
  top: 80px;
  left: 0;
  right: 0;
  bottom: 0;
  // over the roll (10), under the tooltips and menus
  z-index: 11;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 6px;
  background: ${theme.colors.primary};
  box-shadow: ${SECTION_SHADOW};
`;

const Name = styled.span`
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 400;
  color: ${theme.colors.white};
`;

// the tabs of the editor in its bar, as the lists of the presets: an icon and its label each
const TABS: Choice<EditorTab>[] = [
  {
    value: 'draw',
    name: 'Draw',
    label: (
      <>
        <HighlightOutlined />
        Draw
      </>
    ),
  },
  {
    value: 'audio',
    name: 'Audio file',
    label: (
      <>
        <SoundOutlined />
        Audio file
      </>
    ),
  },
];

export const EditorTabs = () => {
  const [model, actions] = useTableEditor();
  const tab = useBehaviorSubject(model.$tab);
  return <HeaderTabs aria-label='Editor' options={TABS} value={tab} onChange={actions.setTab} />;
};

interface Props {
  // Osc 1, Osc 2
  oscName: string;
  onClose: () => void;
}

const Window = ({ oscName, onClose }: Props) => {
  const [osc] = useOscillatorContext();
  const editor = useTableEditor();
  const [, actions] = editor;
  // the list of the keys (the ? key of the header, the ? key)
  const [shortcutsOpen, setShortcutsOpen] = React.useState(false);
  useEditorKeys(editor, { shortcutsOpen, setShortcutsOpen });
  const tableName = useTableName();
  const edited = useBehaviorSubject(osc.$edited);
  return (
    <Root role='region' aria-label='Wavetable editor'>
      <Bar>
        <BarTitle>WAVETABLE</BarTitle>
        <Name>
          {oscName} · {tableName}
        </Name>
        {edited && <EditedBadge />}
        <Spacer />
        <EditorTabs />
        <ShortcutsPopover
          open={shortcutsOpen}
          onOpenChange={setShortcutsOpen}
          shortcuts={EDITOR_SHORTCUTS}
          testId='editor-shortcuts'
        >
          <Key className={cls('square', { open: shortcutsOpen })} aria-label='Shortcuts'>
            <ShortcutsIcon />
          </Key>
        </ShortcutsPopover>
        <Segment role='group' aria-label='Table'>
          <TipKey aria-label='New table' tip='A new table: one sine frame' onClick={actions.newTable}>
            <NewClipIcon />
            New
          </TipKey>
          <TipKey
            aria-label='Export WAV'
            tip='Download the table as a .wav'
            onClick={() => exportTable(osc, tableName)}
          >
            <DownloadIcon />
            <Ext>.wav</Ext>
          </TipKey>
        </Segment>
        <TipKey
          className='square'
          aria-label='Close the wavetable editor'
          tip='Close the wavetable editor'
          onClick={onClose}
        >
          <AiOutlineClose />
        </TipKey>
      </Bar>
      <WaveTableEditor />
    </Root>
  );
};

// the editor of the table of an oscillator while it is open: its session (tools, selection) lives as long
export const EditorWindow = (props: Props) => {
  const oscillator = useOscillatorContext();
  return ReactDOM.createPortal(
    <TableEditorProvider initial={undefined} oscillator={oscillator}>
      <Window {...props} />
    </TableEditorProvider>,
    document.body
  );
};
