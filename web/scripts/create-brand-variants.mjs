import fs from 'node:fs';
import path from 'node:path';

// Code-native color treatment: embedded source pixels stay unchanged. The SVG
// converts dark strokes to white and original white details to transparent holes.
const root = path.resolve(import.meta.dirname, '..');
const source = fs.readFileSync(path.join(root, 'public/branding/zonet-logo.png'));
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1254 1254" width="1254" height="1254">
  <title>ZoneT white logo</title>
  <defs><filter id="white" x="0" y="0" width="100%" height="100%" color-interpolation-filters="sRGB">
    <feColorMatrix type="matrix" values="0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  -0.2126 -0.7152 -0.0722 0 1" result="white"/>
    <feComposite in="white" in2="SourceAlpha" operator="in"/>
  </filter></defs>
  <image width="1254" height="1254" href="data:image/png;base64,${source.toString('base64')}" filter="url(#white)"/>
</svg>\n`;
fs.writeFileSync(path.join(root, 'public/branding/zonet-logo-white.svg'), svg);
console.log(
  'Created deterministic white SVG variant from the unchanged ZoneT source logo.',
);
