import React from 'react';
import { styled } from 'styled-components';
import cls from 'classnames';
import hexToRgba from 'hex-to-rgba';
import { theme } from '../common/constants';

interface Props {
  onFileDrop?: (file: File) => void;
  // its look (a screen): `droppable` while a file it takes is over it
  className?: string;
}

// the names of audio files, for those a system gives no type (a .wav often comes without one)
const AUDIO_EXTENSIONS = 'wav wave aif aiff aifc caf mp3 ogg oga opus flac m4a aac webm'.split(' ');
const AUDIO_NAME = new RegExp(`\\.(${AUDIO_EXTENSIONS.join('|')})$`, 'i');

// the audio files a file dialog offers (`accept` of its input)
export const AUDIO_ACCEPT = ['audio/*', ...AUDIO_EXTENSIONS.map((extension) => `.${extension}`)].join(',');

// an audio file by its type or by its name
export const isAudioFile = ({ type, name }: Pick<File, 'type' | 'name'>) =>
  type.startsWith('audio/') || AUDIO_NAME.test(name);

// lit while a file it takes is over it, as a .mid over the piano roll (its look otherwise the one given)
const FileDropRoot = styled.div`
  transition: box-shadow 150ms;

  &.droppable {
    box-shadow:
      inset 0 1px 3px rgb(0 0 0 / 50%),
      0 0 0 2px ${theme.colors.accent},
      0 0 12px ${hexToRgba(theme.colors.accent, 0.5)};
  }
`;

export const FileDrop = ({ children, onFileDrop, className }: React.PropsWithChildren<Props>) => {
  const [droppable, setDroppable] = React.useState(false);
  // a dragged file tells only its type (no name): an audio one, or one of no type, may be dropped
  const onDragEnter = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    const item = e.dataTransfer.items[0];
    if (item?.kind === 'file' && (item.type === '' || item.type.startsWith('audio/'))) setDroppable(true);
  };
  const onDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
  };
  const onDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (!droppable) return;
    setDroppable(false);
    const file = e.dataTransfer.files[0];
    if (file && isAudioFile(file)) onFileDrop?.(file);
  };
  const onDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDroppable(false);
  };
  return (
    <FileDropRoot
      className={cls(className, { droppable })}
      onDragEnter={onDragEnter}
      onDrop={onDrop}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
    >
      {children}
    </FileDropRoot>
  );
};
