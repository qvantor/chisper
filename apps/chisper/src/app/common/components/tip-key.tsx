import React from 'react';
import { Tooltip } from 'antd';
import { Key } from './section-bar';

// a key of a header with its tooltip (as the keys of the strips: after a while): the roll, the wavetable editor
export const TipKey = ({ tip, ...props }: React.ComponentProps<typeof Key> & { tip: string }) => (
  <Tooltip title={tip}>
    <Key {...props} />
  </Tooltip>
);
