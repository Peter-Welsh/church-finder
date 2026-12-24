/* "Parks | Churches" switch, shared by both apps. The current search travels with the person.
   Add to index.html:  <script src="switch.js" data-app="parks" defer></script>   (or "churches") */
(() => {
  const APPS = {
    parks: ['Parks', 'https://park-finder-hgxz.onrender.com/'],
    churches: ['Churches', 'https://church-finder-w0cn.onrender.com/'],
  };
  const here = document.currentScript.dataset.app;
  const brand = document.querySelector('.brand');
  if (!brand || !APPS[here]) return;

  const style = document.createElement('style');
  style.textContent = `
    .switch { display: flex; gap: 4px; margin: 10px 24px 0; padding: 3px; border: 1px solid var(--line); border-radius: 10px; }
    .switch a { flex: 1; padding: 6px; border-radius: 7px; font-size: 14px; font-weight: 600; text-align: center; text-decoration: none; color: var(--ink); }
    .switch a[aria-current] { color: #fff; background: var(--accent); }
    @media (max-width: 800px) { .switch { margin: 8px 20px 0; } }`;
  document.head.append(style);

  // The other app's address, with this search's place and distance.
  function carry(base) {
    const now = new URLSearchParams(location.search);
    const next = new URLSearchParams();
    for (const key of ['zip', 'lat', 'lon', 'label']) if (now.has(key)) next.set(key, now.get(key));
    if (![...next].length) return base;
    const radius = document.getElementById('rad');
    if (radius) next.set('r', radius.value);   // the two apps have different default distances
    return `${base}?${next}`;
  }

  const nav = document.createElement('nav');
  nav.className = 'switch';
  nav.setAttribute('aria-label', 'Switch app');
  for (const [key, [label, url]] of Object.entries(APPS)) {
    const link = document.createElement('a');
    link.textContent = label;
    link.href = url;
    if (key === here) link.setAttribute('aria-current', 'page');
    else for (const type of ['pointerdown', 'focus', 'click', 'contextmenu']) link.addEventListener(type, () => { link.href = carry(url); });
    nav.append(link);
  }
  brand.after(nav);
})();
