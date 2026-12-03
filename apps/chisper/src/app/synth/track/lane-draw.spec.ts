import hexToRgba from 'hex-to-rgba';
import { CLIP_BAR, CLIP_PPQ } from '@chisper/preset-schema';
import { drawn } from '@chisper/ui-kit/test-utils';
import { LinePart } from './auto-edit';
import { drawRecordingLine } from './lane-draw';
import { lineY } from './lane-view';
import { ROLL_COLORS } from './roll-draw';
import { RollView, tickX } from './roll-view';

// 4 bars across 1000 px, a lane 100 px high
const view: RollView = { tick0: 0, scale: 1000 / (4 * CLIP_BAR), top: 0, row: 1, width: 1000, height: 100 };
const COLOR = '#ff8800';

const canvas = () => {
  const element = document.createElement('canvas');
  element.width = view.width;
  element.height = view.height;
  return { element, context: element.getContext('2d') as CanvasRenderingContext2D };
};

const xy = (tick: number, level: number): [number, number] => [tickX(view, tick), lineY(view.height, level)];

describe('lane draw', () => {
  it('draws a part REC writes over the line: where it goes shaded, its points, its last level held to its end', () => {
    const { element, context } = canvas();
    const part: LinePart = {
      from: CLIP_PPQ,
      to: 2 * CLIP_PPQ,
      points: [
        [CLIP_PPQ, 200],
        [1.5 * CLIP_PPQ, 600],
      ],
    };
    drawRecordingLine(context, view, [part], COLOR);
    const [x0, x1] = [tickX(view, CLIP_PPQ), tickX(view, 2 * CLIP_PPQ)];
    const corners = [
      xy(CLIP_PPQ, 0.2),
      xy(1.5 * CLIP_PPQ, 0.6),
      xy(1.5 * CLIP_PPQ, 0.6),
      xy(2 * CLIP_PPQ, 0.6),
    ];
    const [shade, area, line, ...rest] = drawn(element);
    expect(rest).toHaveLength(0);
    expect(shade).toMatchObject({
      op: 'fill',
      style: hexToRgba(ROLL_COLORS.background, 0.6),
      rects: [[x0, 0, x1 - x0, view.height]],
    });
    expect(area).toMatchObject({
      op: 'fill',
      style: hexToRgba(COLOR, 0.14),
      points: [...corners, [x1, view.height], [x0, view.height]],
      closed: true,
    });
    expect(line).toMatchObject({ op: 'stroke', style: COLOR, lineWidth: 1.5, points: corners });
  });

  it('draws the parts through the seam, none off the view', () => {
    const { element, context } = canvas();
    const parts: LinePart[] = [
      { from: 3 * CLIP_BAR, to: 4 * CLIP_BAR, points: [[3 * CLIP_BAR, 500]] },
      { from: 0, to: CLIP_PPQ, points: [[0, 500]] },
    ];
    drawRecordingLine(context, view, parts, COLOR);
    expect(drawn(element).filter(({ op }) => op === 'stroke')).toHaveLength(2);
    context.clearRect(0, 0, view.width, view.height);
    drawRecordingLine(context, { ...view, tick0: 5 * CLIP_BAR }, parts, COLOR);
    expect(drawn(element)).toHaveLength(0);
  });
});
