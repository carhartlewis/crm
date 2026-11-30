/**
 * The DMG window, shared by the background generator and the electron-builder config: the art is
 * WIDTH × HEIGHT points, and the icons sit on either side of the arrow.
 */
export const WIDTH = 660;
export const HEIGHT = 400;

/** Drawn at 2x; the 1x copy is downscaled from it. */
export const SCALE = 2;
export const ICON_SIZE = 112;
export const ICON_Y = 190;
export const APP_X = 180;
export const APPLICATIONS_X = 480;

export const ARROW = {
  fromX: APP_X + ICON_SIZE / 2 + 16,
  toX: APPLICATIONS_X - ICON_SIZE / 2 - 20,
  y: ICON_Y - 4,
  /** How far the middle dips below a straight line. */
  sag: 5,
} as const;
