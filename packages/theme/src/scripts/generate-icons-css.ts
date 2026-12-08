/**
 * Regenerates src/browser/style/icons.css from src/browser/icons.ts.
 * Run after changing an icon: `npx tsc -b packages/theme && node packages/theme/lib/scripts/generate-icons-css.js`.
 */
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { forgeIconsCss } from '../browser/icons.js';

/** packages/theme/lib/scripts → packages/theme/src/browser/style/icons.css */
export const ICONS_CSS_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'src', 'browser', 'style', 'icons.css');

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    fs.writeFileSync(ICONS_CSS_PATH, forgeIconsCss());
    console.log(`Wrote ${ICONS_CSS_PATH}`);
}
