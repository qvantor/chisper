import React from 'react';
import { styled } from 'styled-components';
import { MdWarningAmber } from 'react-icons/md';
import { text12, theme } from '@chisper/ui-kit';

const Root = styled.div`
  position: absolute;
  inset: 0;
  z-index: 2;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 4px;
  padding: 0 6px;
  ${text12};
  line-height: 16px;
  text-align: center;
  color: ${theme.colors.primaryDarkHighContrast};
  background: ${theme.colors.primaryDark}cc;

  svg {
    flex: 0 0 auto;
    font-size: 12px;
    color: ${theme.colors.red};
  }
`;

// why the audio module can't play (there is no native fallback); none: it can (or it is loading)
export const audioStatusMessage = (status: 'loading' | 'ready' | 'unsupported' | 'failed') => {
  switch (status) {
    // browsers expose AudioWorklet only on https and localhost (e.g. not on http://<LAN IP>)
    case 'unsupported':
      return window.isSecureContext === false ? 'Needs HTTPS or localhost' : 'Not supported by this browser';
    case 'failed':
      return 'Failed to load';
    default:
      return undefined;
  }
};

// a text button: the Retry of a warning
export const RetryKey = styled.button.attrs({ type: 'button' })`
  padding: 0;
  border: none;
  background: none;
  font: inherit;
  font-weight: bold;
  color: ${theme.colors.secondAccent};
  text-decoration: underline;
  cursor: pointer;

  &:focus {
    outline: none;
  }

  &:focus-visible {
    outline: 1px solid ${theme.colors.secondAccent};
    outline-offset: 2px;
  }
`;

interface Props {
  // Retry, when there is one
  onRetry?: (() => void) | false;
  className?: string;
}

// over a window of a source (the noise, the sub): a warning, why it doesn't play, and Retry; it covers its parent
// (positioned)
export const SourceAlert = ({ onRetry, className, children }: React.PropsWithChildren<Props>) => (
  <Root role='alert' className={className}>
    <MdWarningAmber aria-hidden />
    <span>{children}</span>
    {onRetry && <RetryKey onClick={onRetry}>Retry</RetryKey>}
  </Root>
);
