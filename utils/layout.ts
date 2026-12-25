// ─── Overlay placement on any screen (pure — no React Native imports) ────────

export interface SideInsets {
  left:  number;
  right: number;
}

export interface OverlayFrame {
  left:  number;
  right: number;
}

/**
 * Left / right offsets of a card floating over the map: edge to edge (minus
 * the gutter and the notch) on phones, centred at `maxWidth` on tablets and in
 * landscape, so buttons and text never stretch across a wide screen.
 */
export function overlayFrame(
  windowWidth: number, insets: SideInsets, gutter: number, maxWidth: number,
): OverlayFrame {
  const left = insets.left + gutter;
  const right = insets.right + gutter;
  const spare = windowWidth - left - right - maxWidth;
  return spare > 0 ? { left: left + spare / 2, right: right + spare / 2 } : { left, right };
}
