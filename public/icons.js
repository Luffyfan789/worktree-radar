// Fixed, local line icons on a 24px grid. Data never becomes SVG markup.
const paths = {
  keyboard: '<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M6 9h.2m3.8 0h.2m3.8 0h.2m3.8 0h.2M6 12h.2m3.8 0h.2m3.8 0h.2m3.8 0h.2M8 15h8"/>',
  refresh: '<path d="M20 9a8.4 8.4 0 0 0-14.2-3L3 9m0-5v5h5M4 15a8.4 8.4 0 0 0 14.2 3l2.8-3m0 5v-5h-5"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.75"/><path d="m16 16 4.5 4.5"/>',
  branch: '<path d="M6 3v12m0 0a12 12 0 0 0 11-8"/><circle cx="6" cy="18" r="3"/><circle cx="17.5" cy="4.5" r="2.5"/>',
  folder: '<path d="M3 7V5a1 1 0 0 1 1-1h5l2 2h9a1 1 0 0 1 1 1v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zm0 2h18"/>',
  repo: '<path d="M5 18V5a2 2 0 0 1 2-2h12v18H7a2.5 2.5 0 0 1 0-5h12M9 7h5"/>',
  filter: '<path d="M3 5h18M6 12h12m-9 7h6"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  right: '<path d="m9 6 6 6-6 6"/>',
  up: '<path d="M12 20V4m-6 6 6-6 6 6"/>',
  behind: '<path d="M12 4v16m-6-6 6 6 6-6"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  check: '<path d="m4.5 12 5 5 10-10"/>',
  clean: '<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>',
  copy: '<rect x="8" y="8" width="12" height="13" rx="2"/><path d="M4 16V5a2 2 0 0 1 2-2h10"/>',
  external: '<path d="M6 18 18 6M7 6h11v11"/>',
  diff: '<rect x="4" y="3" width="16" height="18" rx="3"/><path d="M9 8h6m-3-3v6m-3 5h6"/>',
  server: '<rect x="3" y="3" width="18" height="7" rx="2"/><rect x="3" y="14" width="18" height="7" rx="2"/><path d="M7 6.5h.1M7 17.5h.1"/>',
  activity: '<path d="M2 12h5l3-8 4 16 3-8h5"/>',
  warning: '<path d="M10.3 4a2 2 0 0 1 3.4 0l8 14a2 2 0 0 1-1.7 3H4a2 2 0 0 1-1.7-3zM12 9v4m0 4h.01"/>',
  lock: '<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3m-4 5v2"/>',
  shield: '<path d="M12 2c3 2 5 3 9 3v6c0 5-4 9-9 11-5-2-9-6-9-11V5c4 0 6-1 9-3Z"/><path d="m8.5 12 2.5 2.5 5-5"/>',
  settings: '<path d="M3 6h3m5 0h10M3 18h10m5 0h3M3 12h9m5 0h4"/><circle cx="8.5" cy="6" r="2.25"/><circle cx="14.5" cy="12" r="2.25"/><circle cx="15.5" cy="18" r="2.25"/>',
  collapse: '<path d="m7 3 5 5 5-5M7 21l5-5 5 5M4 12h16"/>',
  expand: '<path d="m7 8 5-5 5 5m-10 8 5 5 5-5M4 12h16"/>',
  pr: '<circle cx="6" cy="5" r="2.5"/><circle cx="6" cy="19" r="2.5"/><circle cx="18" cy="19" r="2.5"/><path d="M6 7.5v9m12 0V9q0-4-4-4h-2m2-2-2 2 2 2"/>',
  commit: '<circle cx="12" cy="12" r="5"/><path d="M2 12h5m10 0h5"/>',
  sync: '<path d="M5 9h14l-4-4m4 10H5l4 4"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  dot: '<circle cx="12" cy="12" r="5" fill="currentColor" stroke="none"/>'
};

export function icon(name, size = 18) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"
    aria-hidden="true" focusable="false">${paths[name]}</svg>`;
}
