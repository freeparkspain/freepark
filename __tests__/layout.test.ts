import { MAX_OVERLAY_WIDTH, SCREEN_GUTTER } from '../constants/ui';
import { overlayFrame } from '../utils/layout';

const NONE = { left: 0, right: 0 };
const widthOf = (window: number, frame: { left: number; right: number }) => window - frame.left - frame.right;

describe('overlayFrame', () => {
  it('phones: edge to edge minus the gutter', () => {
    for (const width of [320, 360, 390, 430]) {
      expect(overlayFrame(width, NONE, SCREEN_GUTTER, MAX_OVERLAY_WIDTH)).toEqual({ left: SCREEN_GUTTER, right: SCREEN_GUTTER });
    }
  });

  it('tablets: centred at the maximum width', () => {
    for (const width of [768, 834, 1024, 1366]) {
      const frame = overlayFrame(width, NONE, SCREEN_GUTTER, MAX_OVERLAY_WIDTH);
      expect(widthOf(width, frame)).toBe(MAX_OVERLAY_WIDTH);
      expect(frame.left).toBe(frame.right);
    }
  });

  it('landscape: never under the notch', () => {
    const insets = { left: 59, right: 59 };
    const frame = overlayFrame(852, insets, SCREEN_GUTTER, MAX_OVERLAY_WIDTH);
    expect(frame.left).toBeGreaterThanOrEqual(insets.left);
    expect(widthOf(852, frame)).toBe(MAX_OVERLAY_WIDTH);
    // One-sided inset on a narrow window: the card keeps clear of it.
    expect(overlayFrame(400, { left: 59, right: 0 }, 10, MAX_OVERLAY_WIDTH)).toEqual({ left: 69, right: 10 });
  });
});
