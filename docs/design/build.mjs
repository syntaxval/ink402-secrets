import { buildSync } from 'esbuild'; import { readFileSync, writeFileSync } from 'node:fs';
const F = { LaBelleAurore: 'La Belle Aurore', HomemadeApple: 'Homemade Apple', NothingYouCouldDo: 'Nothing You Could Do', CedarvilleCursive: 'Cedarville Cursive', CourierPrime: 'Courier Prime', EBGaramond: 'EB Garamond' };
const css = Object.entries(F).map(([f, n]) => `@font-face{font-family:"${n}";${f === 'EBGaramond' ? 'font-style:italic;' : ''}src:url(data:font/woff2;base64,${readFileSync(`fonts/${f}.woff2`).toString('base64')}) format("woff2")}`).join('');
for (const [js, page, out] of [['main.js', 'page.html', 'notes-preview.html'], ['app.js', 'app.html', 'app-preview.html']]) {
  const code = buildSync({ entryPoints: [js], bundle: true, minify: true, format: 'esm', write: false }).outputFiles[0].text.replaceAll('</script', '<\\/script');
  writeFileSync(out, readFileSync(page, 'utf8').replace('/*FONTS*/', () => css).replace('/*JS*/', () => code));
}
