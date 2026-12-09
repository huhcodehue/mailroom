// Builds the static site into ./dist (Tailwind CSS + copies of the HTML/JS).
const { execSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const dist = path.join(root, 'dist');
fs.rmSync(dist, { recursive: true, force: true });
fs.mkdirSync(dist, { recursive: true });

execSync('npx tailwindcss -i ./src/input.css -o ./dist/styles.css --minify', { cwd: root, stdio: 'inherit' });
for (const f of ['index.html', 'app.js']) fs.copyFileSync(path.join(root, 'public', f), path.join(dist, f));
console.log('Built ./dist');
