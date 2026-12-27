// Draws an SVG as square PNGs: node icons.mjs <svg> <folder> <size>...
// Mozilla's site takes only PNG or JPEG for the icon on an add-on's page.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Resvg } from '@resvg/resvg-js';

const [svg, folder, ...sizes] = process.argv.slice(2);
for (const size of sizes) {
  const png = new Resvg(readFileSync(svg, 'utf8'), { fitTo: { mode: 'width', value: Number(size) } }).render().asPng();
  writeFileSync(join(folder, `tubarium-icon-${size}.png`), png);
}
