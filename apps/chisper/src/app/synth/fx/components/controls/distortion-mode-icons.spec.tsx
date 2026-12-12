import { render, screen } from '@testing-library/react';
import { DISTORTION_MODES } from '../../effects/distortion-modes';
import { DISTORTION_MODE_ICONS, modeCurve } from './distortion-mode-icons';
import { GUIDES } from './mode-icon';

const [TOP, BOTTOM] = GUIDES;
const [soft, hard, tube] = DISTORTION_MODES.map((mode) => modeCurve(mode));
const ys = (curve: [number, number][]) => curve.map(([, y]) => y);

describe('distortion mode icons', () => {
  it('draws one in the mode switch frame for every mode', () => {
    DISTORTION_MODES.forEach((mode) => {
      render(<div>{DISTORTION_MODE_ICONS[mode.id]}</div>);
      const icon = screen.getByTestId(`distortion-mode-${mode.id}`);
      expect(icon).toHaveAttribute('viewBox', '0 0 56 24');
      expect(icon.querySelectorAll('line')).toHaveLength(GUIDES.length);
      expect(icon.querySelector('polyline')).toBeInTheDocument();
    });
  });

  it('the curves rise from the bottom guide to the top one, through the middle', () => {
    [soft, hard, tube].forEach((curve) => {
      const values = ys(curve);
      expect(Math.max(...values)).toBeLessThanOrEqual(BOTTOM);
      expect(Math.min(...values)).toBeGreaterThanOrEqual(TOP);
      expect(values[(values.length - 1) / 2]).toBe((TOP + BOTTOM) / 2);
      values.slice(1).forEach((y, i) => expect(y).toBeLessThanOrEqual(values[i]));
    });
  });

  it('hard clip sits flat on the guides, soft clip only comes near them', () => {
    expect(ys(hard)[0]).toBe(BOTTOM);
    expect(ys(hard).filter((y) => y === TOP).length).toBeGreaterThan(5);
    expect(ys(soft).filter((y) => y === TOP)).toHaveLength(0);
    expect(Math.min(...ys(soft))).toBeLessThan(TOP + 0.2);
  });

  it('tube rises steeply from the middle, then keeps rising under the guide: neither clip', () => {
    const values = ys(tube);
    const middle = (values.length - 1) / 2;
    const half = (BOTTOM - TOP) / 2;
    // a tenth of the way to the edge it is over a third of the way up, at the edge still short of the guide
    expect(values[middle] - values[middle + 2]).toBeGreaterThan(half / 3);
    expect(Math.min(...values)).toBeGreaterThan(TOP + 0.1 * half);
    expect(Math.min(...values)).toBeLessThan(TOP + 0.3 * half);
    // no flat part: every point of its upper half higher than the one before
    values.slice(middle + 1).forEach((y, i) => expect(y).toBeLessThan(values[middle + i]));
    // steeper than the soft clip at its start, under it at the edge
    expect(values[middle + 2]).toBeLessThan(ys(soft)[middle + 2] - 0.8);
    expect(values.at(-1)).toBeGreaterThan(ys(soft).at(-1)! + 0.8);
  });
});
