import { useBehaviorSubject } from '@chisper/rxjs-react';
import { Handle } from '@chisper/ui-kit';
import { BRUSH_RANGE, GRID_X_RANGE, GRID_Y_RANGE, useTableEditor } from '../modules/table-editor';

// left of the wave: the grid the tools draw on, its columns (Grid X) and rows (Grid Y), the width of Smooth (Brush:
// of no other tool, disabled under them)
export const GridKnobs = () => {
  const [model, actions] = useTableEditor();
  const gridX = useBehaviorSubject(model.$gridX);
  const gridY = useBehaviorSubject(model.$gridY);
  const brush = useBehaviorSubject(model.$brush);
  const tool = useBehaviorSubject(model.$tool);
  return (
    <>
      <Handle
        min={GRID_X_RANGE[0]}
        max={GRID_X_RANGE[1]}
        value={gridX}
        precision={1}
        onChange={(value) => actions.setGridX(Math.round(value))}
        label='Grid X'
        name='Columns of the grid'
        formatValue={(value) => `${2 ** Math.round(value)}`}
      />
      <Handle
        min={GRID_Y_RANGE[0]}
        max={GRID_Y_RANGE[1]}
        value={gridY}
        precision={1}
        onChange={(value) => actions.setGridY(Math.round(value))}
        label='Grid Y'
        name='Rows of the grid'
        formatValue={(value) => `${2 ** Math.round(value)}`}
      />
      <Handle
        min={BRUSH_RANGE[0]}
        max={BRUSH_RANGE[1]}
        value={brush}
        precision={1}
        disabled={tool !== 'smooth'}
        onChange={(value) => actions.setBrush(Math.round(value))}
        label='Brush'
        name='Width of Smooth'
        formatValue={(value) => `${Math.round(value)}%`}
      />
    </>
  );
};
