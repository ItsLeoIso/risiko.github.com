// Geometry of the Earth board: an equirectangular projection laid on the hex grid (hex width = 1 grid unit).
import { gridPos } from './mapgen.js';

export const EARTH_GRID = {
  cols: 120,
  rows: 53,
  deg: 3, // degrees of longitude (and latitude) per grid unit
  lon0: -169, // left edge; the map wraps between the Bering Strait's two shores
  lat0: 80, // top edge
  threshold: 0.3, // share of a hex that must be land
};

/** Longitude/latitude at a cell centre, optionally offset (in grid units). */
export function cellLonLat(c, r, dx = 0, dy = 0) {
  const [x, y] = gridPos(c, r);
  const lon = EARTH_GRID.lon0 + (x + dx) * EARTH_GRID.deg;
  const lat = EARTH_GRID.lat0 - (y + dy) * EARTH_GRID.deg;
  return [lon, lat];
}

/** Grid coordinates (fractional) of a longitude/latitude. */
export function lonLatToGrid(lon, lat) {
  let l = lon;
  while (l < EARTH_GRID.lon0) l += 360;
  return [(l - EARTH_GRID.lon0) / EARTH_GRID.deg, (EARTH_GRID.lat0 - lat) / EARTH_GRID.deg];
}
