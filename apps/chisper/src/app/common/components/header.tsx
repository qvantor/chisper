import React from 'react';
import { styled } from 'styled-components';
import { theme } from '@chisper/ui-kit';

const Root = styled.div`
  border-bottom: 1px solid ${theme.colors.primaryLowContrast};
  padding: 0 10px;
  display: flex;
  align-items: center;
  gap: 20px;
  justify-content: space-between;
`;

const Logo = styled.a`
  text-decoration: none;
  border-right: 1px solid ${theme.colors.primaryLowContrast};
  height: 100%;
  display: flex;
  flex-direction: column;
  justify-content: center;
  padding-right: 20px;
`;

const Name = styled.h1`
  color: ${theme.colors.secondAccent};
  font-size: 36px;
  font-weight: 700;
  background: -webkit-linear-gradient(45deg, ${theme.colors.secondAccent}, ${theme.colors.accent} 80%);
  -webkit-background-clip: text;
  -webkit-text-fill-color: transparent;
  margin: 0;
`;

const Small = styled.small`
  display: block;
  font-size: 12px;
  text-align: right;
  color: ${theme.colors.primaryDarkMediumContrast};
  font-weight: bold;
  margin-top: -6px;
`;

// the promo page of the synth (apps/site), its English version: the logo links to it in a new tab (the synth plays
// on in its own with what no snapshot keeps: a table drawn or imported in the editor)
export const ABOUT_PATH = '/wavetable-synth/';
export const ABOUT_TITLE = 'About Chisper';
// its manual, the English Getting started (the hub of the manual of apps/site), in a new tab too
export const MANUAL_PATH = '/manual/getting-started/';
// the Privacy Policy of the site, in English: what an account keeps (a new tab from the sign-in and the account)
export const PRIVACY_PATH = '/privacy/';

// a full-height header section, divided from the previous one by a line
export const HeaderSection = styled.div`
  border-left: 1px solid ${theme.colors.primaryLowContrast};
  display: flex;
  align-items: center;
  background: ${theme.colors.primary};
`;

export const Header = ({ children }: React.PropsWithChildren) => {
  return (
    <Root>
      <Logo href={ABOUT_PATH} target='_blank' rel='noopener' title={ABOUT_TITLE}>
        <Name>CHISPER</Name>
        <Small>by Qvantor</Small>
      </Logo>
      {children}
    </Root>
  );
};
