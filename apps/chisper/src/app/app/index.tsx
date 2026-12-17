import React from 'react';
import { styled } from 'styled-components';
import { QueryClientProvider } from '@tanstack/react-query';
import { GlobalStyle, theme, useIsMobile } from '@chisper/ui-kit';
import { Toasts } from '../common/components';
import { AccountProvider, SignInDialog } from '../account';
import { AppProvider, useApp } from './modules';
import {
  urlSnapshotPlugin,
  getSnapshot,
  applySnapshot,
  $snapshotChanges,
  snapshotScope,
} from './plugins/snapshot';
import { createQueryClient } from './query-client';
import { useNoBrowserMenu } from './no-browser-menu';

export {
  AppProvider,
  useApp,
  urlSnapshotPlugin,
  getSnapshot,
  applySnapshot,
  $snapshotChanges,
  snapshotScope,
};

const queryClient = createQueryClient();

const Root = styled.div`
  background: ${theme.colors.primary};
  height: 100vh;
  display: grid;
  grid-template-rows: 80px 1fr;

  &.mobile {
    height: 100dvh;
    grid-template-rows: auto minmax(0, 1fr);
    padding: env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom)
      env(safe-area-inset-left);
    box-sizing: border-box;
    overflow: hidden;
  }
`;

export const App = ({ children }: React.PropsWithChildren) => {
  const isMobile = useIsMobile();
  useNoBrowserMenu();
  return (
    <QueryClientProvider client={queryClient}>
      <AppProvider initial={{}}>
        <AccountProvider initial={undefined}>
          <GlobalStyle />
          <Root className={isMobile ? 'mobile' : undefined}>{children}</Root>
          <SignInDialog />
          <Toasts />
        </AccountProvider>
      </AppProvider>
    </QueryClientProvider>
  );
};
