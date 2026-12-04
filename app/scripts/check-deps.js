// Exit 1 when a dependency from package.json is missing (e.g. after an update), so the
// launcher runs `npm install`. Works offline; never touches the network itself.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const missing = Object.keys(pkg.dependencies || {}).filter((d) => !fs.existsSync(path.join(root, 'node_modules', d, 'package.json')));
if (missing.length) {
  console.log('Installing: ' + missing.join(', '));
  process.exit(1);
}
