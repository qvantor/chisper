import React from 'react';
import cls from 'classnames';
import hexToRgba from 'hex-to-rgba';
import { css, keyframes, styled } from 'styled-components';
import { indicatorDot, PanelButton, text10, theme } from '@chisper/ui-kit';
import { PRIVACY_PATH } from '../../common/components';
import type { AccountUser } from '../services/api';

const { colors } = theme;

// the text of the light of a section: its grey for the lines under a title, a deeper red for an error (the red of
// the synth is a light on the dark)
export const MUTED = '#5f6c6d';
export const ERROR_RED = '#c0392b';
export const FOCUS_RING = `0 0 0 3px ${hexToRgba(colors.secondAccent, 0.25)}`;

// The parts of the dialog of the sign-in and of the window of the account on the light of a section: its fields
// white, its main key the dark of the synth. In a sheet of a phone (`.phone` around them) the keys and fields are
// 48 px and the text of a field 16 px (iOS doesn't zoom into it)

export const Body = styled.div`
  display: flex;
  flex-direction: column;
  padding: 18px 14px 14px;
  color: ${colors.primaryDarkMediumContrast};

  .phone & {
    padding: 20px 16px 16px;
  }
`;

export const Heading = styled.h2`
  margin: 0;
  font-size: 20px;
  line-height: 26px;
  font-weight: 600;
  color: ${colors.primaryDark};

  .phone & {
    font-size: 22px;
    line-height: 28px;
  }
`;

export const Lead = styled.p`
  margin: 6px 0 0;
  font-size: 13px;
  line-height: 18px;
  color: ${MUTED};

  strong {
    font-weight: 600;
    color: ${colors.primaryDark};
    overflow-wrap: anywhere;
  }

  .phone & {
    font-size: 14px;
    line-height: 20px;
  }
`;

export const FieldLabel = styled.label`
  ${text10};
  line-height: 10px;
  font-weight: 600;
  letter-spacing: 1.2px;
  text-transform: uppercase;
  color: ${MUTED};
`;

const control = css`
  height: 40px;
  box-sizing: border-box;
  border-radius: 3px;
  font-family: inherit;

  .phone & {
    height: 48px;
  }
`;

export const TextField = styled.input`
  ${control};
  margin-top: 6px;
  padding: 0 12px;
  border: 1px solid ${colors.primaryHighContrast};
  background: ${colors.white};
  color: ${colors.primaryDark};
  font-size: 14px;
  outline: none;

  &:focus {
    border-color: ${colors.secondAccent};
    box-shadow: ${FOCUS_RING};
  }

  &[aria-invalid='true'] {
    border-color: ${ERROR_RED};
    box-shadow: none;
  }

  .phone & {
    font-size: 16px;
  }
`;

// a line of an error under what it is about
export const ErrorLine = styled.div`
  margin-top: 6px;
  font-size: 12px;
  line-height: 16px;
  color: ${ERROR_RED};
`;

// the main key of a step (Continue with email, Sign in): white on the dark of the synth, uppercase
export const MainKey = styled.button`
  ${control};
  margin-top: 12px;
  border: none;
  background: ${colors.primaryDarkMediumContrast};
  color: ${colors.white};
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 1.5px;
  text-transform: uppercase;
  cursor: pointer;

  &:disabled {
    opacity: 0.55;
    cursor: default;
  }

  &:focus-visible {
    outline: none;
    box-shadow: ${FOCUS_RING};
  }
`;

// Google's mark, its four colors
const GoogleMark = () => (
  <svg width='18' height='18' viewBox='0 0 48 48' aria-hidden='true'>
    <path
      fill='#EA4335'
      d='M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z'
    />
    <path
      fill='#4285F4'
      d='M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z'
    />
    <path
      fill='#FBBC05'
      d='M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z'
    />
    <path
      fill='#34A853'
      d='M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z'
    />
  </svg>
);

const GoogleButton = styled.button`
  ${control};
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  border: 1px solid ${colors.primaryLowContrast};
  background: ${colors.white};
  color: ${colors.primaryDarkMediumContrast};
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;

  &:focus-visible {
    outline: none;
    box-shadow: ${FOCUS_RING};
  }

  .phone & {
    font-size: 15px;
  }
`;

// Continue with Google (and Try Google again): a press opens its window at once
export const GoogleKey = ({
  children = 'Continue with Google',
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement>) => (
  <GoogleButton type='button' {...props}>
    <GoogleMark />
    {children}
  </GoogleButton>
);

// or, between the two ways
export const Or = styled.div`
  ${text10};
  margin-top: 16px;
  display: flex;
  align-items: center;
  gap: 10px;
  line-height: 12px;
  font-weight: 600;
  letter-spacing: 1.2px;
  text-transform: uppercase;
  color: ${MUTED};

  &::before,
  &::after {
    content: '';
    flex: 1 1 0;
    height: 1px;
    background: ${colors.primaryLowContrast};
  }
`;

// a key that reads as a link (Use another email, Resend code)
export const LinkKey = styled.button.attrs({ type: 'button' })`
  padding: 0;
  border: none;
  background: none;
  color: ${colors.primaryDarkMediumContrast};
  font: inherit;
  font-weight: 600;
  text-decoration: underline;
  text-underline-offset: 2px;
  cursor: pointer;
`;

// the Privacy Policy of the site, in a new tab (the synth plays on)
export const PrivacyLink = styled.a.attrs({ href: PRIVACY_PATH, target: '_blank', rel: 'noopener' })`
  color: ${colors.primaryDarkMediumContrast};
  font-weight: 600;
  text-decoration: underline;
  text-underline-offset: 2px;
`;

export const SmallNote = styled.p`
  margin: 12px 0 0;
  font-size: 12px;
  line-height: 16px;
  color: ${MUTED};
`;

const spin = keyframes`
  to {
    transform: rotate(360deg);
  }
`;

const SpinnerSvg = styled.svg`
  animation: ${spin} 900ms linear infinite;

  @media (prefers-reduced-motion: reduce) {
    animation-duration: 2.7s;
  }
`;

// a wait (Google's window, the code checked)
export const Spinner = () => (
  <SpinnerSvg width='40' height='40' viewBox='0 0 40 40' aria-hidden='true'>
    <circle cx='20' cy='20' r='16' fill='none' stroke={colors.primaryLowContrast} strokeWidth='3' />
    <path
      d='M20 4a16 16 0 0 1 16 16'
      fill='none'
      stroke={colors.secondAccent}
      strokeWidth='3'
      strokeLinecap='round'
    />
  </SpinnerSvg>
);

export const Alert = () => (
  <svg
    width='40'
    height='40'
    viewBox='0 0 40 40'
    fill='none'
    stroke={ERROR_RED}
    strokeWidth='3'
    strokeLinecap='round'
    aria-hidden='true'
  >
    <circle cx='20' cy='20' r='16' />
    <path d='M20 12v10M20 28v.5' />
  </svg>
);

// a step of a wait or of an error: in the middle
export const Centered = styled.div`
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  padding: 8px 0 4px;

  ${Heading} {
    margin-top: 16px;
  }

  ${Lead} {
    max-width: 320px;
  }
`;

// a key of a wait (Cancel): outlined
export const QuietKey = styled.button.attrs({ type: 'button' })`
  margin-top: 20px;
  height: 32px;
  padding: 0 16px;
  border: 1px solid ${colors.primaryHighContrast};
  border-radius: 3px;
  background: transparent;
  color: ${colors.primaryDarkMediumContrast};
  font-family: inherit;
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 1.5px;
  text-transform: uppercase;
  cursor: pointer;

  .phone & {
    height: 44px;
  }
`;

// the key of the account in the header, as square as the settings beside it
export const HeaderKey = styled(PanelButton)`
  flex: 0 0 40px;
  gap: 0;
  padding: 0;
`;

const Circle = styled.span`
  position: relative;
  flex: none;
  width: 22px;
  height: 22px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  background: ${colors.primaryDarkMediumContrast};
  color: ${colors.white};
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0;
  line-height: 1;

  &.compact {
    width: 18px;
    height: 18px;
    font-size: 10px;
  }

  &.large {
    width: 36px;
    height: 36px;
    font-size: 16px;
  }
`;

const Dot = styled.span`
  ${indicatorDot};
  position: absolute;
  right: -1px;
  bottom: -1px;
  box-sizing: content-box;
  border: 1.5px solid ${colors.primary};
`;

const initialOf = ({ name, email }: AccountUser) => (name?.trim() || email).charAt(0).toUpperCase();

// the initial of the user (of its name, else its address), the green dot of a session
export const Avatar = ({ user, size }: { user: AccountUser; size?: 'compact' | 'large' }) => (
  <Circle className={cls(size)} aria-hidden='true'>
    {initialOf(user)}
    <Dot />
  </Circle>
);
