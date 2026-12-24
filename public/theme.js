/* Dark mode for Church Finder. Follows the system until the button picks Light or Dark.
   In index.html, after styles.css and without defer:  <script src="theme.js"></script> */
(() => {
  const system = matchMedia('(prefers-color-scheme: dark)');
  const THEMES = { auto: ['\u25D0', 'Auto'], light: ['\u2600', 'Light'], dark: ['\u263E', 'Dark'] };
  let theme = 'auto';
  try { theme = localStorage.getItem('theme') || 'auto'; } catch { /* storage is blocked */ }
  if (!THEMES[theme]) theme = 'auto';
  const isDark = () => theme === 'dark' || (theme === 'auto' && system.matches);
  window.mapStyle = () => `https://tiles.openfreemap.org/styles/${isDark() ? 'dark' : 'liberty'}`;

  const D = '[data-mode="dark"]';
  const tips = { bottom: 'top', 'bottom-left': 'top', 'bottom-right': 'top', top: 'bottom', 'top-left': 'bottom', 'top-right': 'bottom', left: 'right', right: 'left' };
  const style = document.createElement('style');
  style.textContent = `
    .theme { display: grid; place-items: center; width: 32px; height: 32px; margin-left: auto; padding: 0; font-size: 18px; color: var(--muted); background: none; border: 0; border-radius: 8px; cursor: pointer; }
    .theme + .collapse { margin-left: 0; }
    :root${D} { color-scheme: dark; --ink: #E8EEF2; --muted: #A9B7C4; --line: #2E3B47; --field: #6E7F8E; --accent: #0F766E; --accent-dark: #A7E0D8; --tint: #163B37; }
    ${D} body, ${D} .panel, ${D} .combo, ${D} .combo-panel, ${D} .secondary, ${D} input:not([type="checkbox"]), ${D} .choice, ${D} .show-panel, ${D} .badge.hollow { background-color: #151D25; }
    ${D} select { background-color: #151D25; background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16' viewBox='0 0 16 16'%3E%3Cpath d='M4 6l4 4 4-4' fill='none' stroke='%23E8EEF2' stroke-width='1.6'/%3E%3C/svg%3E"); }
    ${D} .secondary:hover, ${D} .collapse:hover, ${D} .show-panel:hover, ${D} .choice:hover, ${D} .opt:hover { color: var(--ink); background-color: #22303C; }
    ${D} label, ${D} .foot, ${D} .grp, ${D} .links .none, ${D} .badge.hollow { color: var(--muted); }
    ${D} .opt { color: var(--ink); }
    ${D} .card, ${D} .more, ${D} .combo-panel { border-color: var(--line); }
    ${D} .card.on .badge { background: #151D25; }
    ${D} .links a { color: #6FD0C4; }
    ${D} #status.error { color: #FF9B9B; }
    ${D} #map { background: #10161C; }
    ${D} .maplibregl-popup-content { background: #1D2731; color: var(--ink); }
    ${Object.entries(tips).map(([anchor, side]) => `${D} .maplibregl-popup-anchor-${anchor} .maplibregl-popup-tip { border-${side}-color: #1D2731; }`).join('\n')}
    ${D} .maplibregl-ctrl-group { filter: invert(.9) hue-rotate(180deg); }`;
  document.head.append(style);
  document.documentElement.dataset.mode = isDark() ? 'dark' : 'light';   // before first paint

  document.addEventListener('DOMContentLoaded', () => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'theme';
    document.getElementById('hide-panel').before(button);
    const show = () => {
      const [icon, label] = THEMES[theme];
      button.textContent = icon;
      button.title = `Theme: ${label}`;
      button.setAttribute('aria-label', `Theme: ${label}. Change theme`);
      const mode = isDark() ? 'dark' : 'light';
      if (document.documentElement.dataset.mode === mode) return;
      document.documentElement.dataset.mode = mode;
      // `map` is app.js's variable; it stays null until the map has loaded.
      if (typeof map !== 'undefined' && map) map.setStyle(window.mapStyle(), { diff: false });
    };
    button.addEventListener('click', () => {
      const names = Object.keys(THEMES);
      theme = names[(names.indexOf(theme) + 1) % names.length];
      try {
        if (theme === 'auto') localStorage.removeItem('theme');
        else localStorage.setItem('theme', theme);
      } catch { /* the choice lasts for this visit only */ }
      show();
    });
    system.addEventListener('change', show);
    show();
  });
})();
