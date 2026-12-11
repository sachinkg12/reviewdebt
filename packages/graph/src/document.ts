/** Embed an offline viewer after its DOM. Data cannot terminate the script element. */
export function renderStandaloneDocument(data: unknown, assets: { html: string; css: string; js: string }): string {
  const json = JSON.stringify(data).replaceAll('<', '\\u003c').replaceAll('\u2028', '\\u2028').replaceAll('\u2029', '\\u2029');
  return assets.html.replace('<link rel="stylesheet" href="/assets/style.css">', `<style>${assets.css}</style>`)
    .replace('<script src="/assets/app.js" defer></script>', '')
    .replace('</body>', `<script>window.__REVIEWDEBT__=${json};</script><script>${assets.js.replace(/<\/script/gi, '<\\/script')}</script></body>`);
}
