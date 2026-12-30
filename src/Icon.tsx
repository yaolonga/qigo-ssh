const paths = {
  bolt:'M14 2 4 14h7l-1 8 10-12h-7z',
  palette:'M12 3a9 9 0 1 0 0 18c3 0 1-3 2-4s3 0 5-2c4-4 0-12-7-12ZM7 12h.3M10 8h.3M15 8h.3M17 12h.3',
  plus:'M12 5v14M5 12h14',
  close:'m6 6 12 12M6 18 18 6',
  server:'M5 4h14q2 0 2 2v3q0 2-2 2H5q-2 0-2-2V6q0-2 2-2Zm0 9h14q2 0 2 2v3q0 2-2 2H5q-2 0-2-2v-3q0-2 2-2ZM7 7.5h.2M7 16.5h.2',
  search:'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6',
  star:'M12 2.5 15 9l7 .9-5.1 5 1.3 7-6.2-3.4-6.2 3.4 1.3-7-5.1-5L9 9Z',
  term:'m4 6 6 6-6 6m9 0h7',
  broadcast:'M10 12a2 2 0 1 0 4 0 2 2 0 1 0-4 0ZM7.8 7.8a6 6 0 0 0 0 8.4M16.2 7.8a6 6 0 0 1 0 8.4M5 5a10 10 0 0 0 0 14M19 5a10 10 0 0 1 0 14',
  bookmark:'M6 3h12a1 1 0 0 1 1 1v17l-7-4-7 4V4a1 1 0 0 1 1-1Z',
  forward:'M3 7h17m-4-4 4 4-4 4m5 6H4m4-4-4 4 4 4',
  right:'m9 6 6 6-6 6',
  down:'m6 9 6 6 6-6',
  up:'M5 11l7-7 7 7m-7-7v16',
  refresh:'M20 10a8 8 0 1 0-2 8M20 4v6h-6',
  more:'M5 12h.1M12 12h.1M19 12h.1',
  edit:'m4 15 12-12q1-1 2 0l3 3-13 13-5 1Zm10-10 5 5',
  trash:'M4 6h16M9 5V3h6v2m-9 2 1 14h10l1-14m-8 3v7m4-7v7',
  power:'M12 2v9M6.5 5.5a9 9 0 1 0 11 0',
  file:'M6 3h8l5 5v13H5V3Zm7 0v6h6M8 13h8m-8 4h6',
  folder:'M3 7q0-2 2-2h5l2 2h7q2 0 2 2v9q0 2-2 2H5q-2 0-2-2Z',
  folderOpen:'M3 18V6q0-2 2-2h5l2 2h7q2 0 2 2M3 19l3-9h16l-3 9Z',
  upload:'M12 15V3m-5 5 5-5 5 5M4 15v5h16v-5',
  download:'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5',
  cpu:'M5 5h14v14H5zM9 9h6v6H9zM9 2v3m6-3v3m-6 14v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3',
  box:'m12 2 9 5v10l-9 5-9-5V7l9-5Zm-9 5 9 5 9-5m-9 5v10M7.5 4.5l9 5',
  memory:'M3 6h18v11H3zM7 10v3m5-3v3m5-3v3M6 17v2m4-2v2m4-2v2m4-2v2',
  disk:'m3 13 3-8h12l3 8M3 13h18v6H3zM7 16h.1M11 16h.1',
  bell:'M5 10a7 7 0 0 1 14 0c0 6 2 6 2 8H3c0-2 2-2 2-8M10 21h4',
  pulse:'M2 12h5l3-9 4 18 3-9h5',
  time:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM12 7v6l3 2',
  shield:'M12 2 4 5v6q0 7 8 11 8-4 8-11V5ZM8 12l3 3 5-6',
  panels:'M3 4h18v16H3zM9 4v16',
  split:'M3 4h18v16H3zM12 4v16',
  single:'M3 4h18v16H3zM7 12h10',
  stats:'M3 4h18v16H3zM15 4v16',
  bottom:'M3 4h18v16H3zM3 14h18',
  clear:'m4 13 10-10 7 7-10 10H8l-5-5q-1-1 1-2Zm3-3 7 7m-3 3h10',
  expand:'M4 9V4h5m6 0h5v5m0 6v5h-5M9 20H4v-5',
  shrink:'M9 4v5H4m16 0h-5V4m0 16v-5h5M4 15h5v5',
  key:'M20 8a5 5 0 1 1-10 0 5 5 0 1 1 10 0Zm-9 4-8 8m3-3 2 2m0-5 2 2',
  bot:'M5 7h14q2 0 2 2v9H3V9q0-2 2-2ZM12 7V3H9M8 11v3m8-3v3M1 11v3m22-3v3',
  copy:'M9 9h12v12H9zM5 15H3V3h12v2',
  settings:'M10 2h4l.6 2.6 2.4 1.4 2.6-.8 2 3.5-2 1.9v2.8l2 1.9-2 3.5-2.6-.8-2.4 1.4L14 22h-4l-.6-2.6L7 18l-2.6.8-2-3.5 2-1.9v-2.8l-2-1.9 2-3.5L7 6l2.4-1.4ZM15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0',
  info:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM12 11v6m0-10v.1',
  lock:'M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3m-4 4v3',
  check:'m4 12 5 5L20 6',
  globe:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM3 12h18M12 3q-8 9 0 18 8-9 0-18Z',
}
export type SymbolName = keyof typeof paths
export function Icon({ name, size = 16 }: { name: SymbolName; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth={name === 'more' ? 3.4 : 1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={paths[name]} />
  </svg>
}
export function Button({ icon, label, onClick, disabled, active, danger, caption }: {
  icon: SymbolName; label: string; caption?: string; onClick: () => void; disabled?: boolean; active?: boolean; danger?: boolean
}) {
  return <button type="button" title={label} aria-label={label} disabled={disabled}
    className={'square' + (active ? ' active' : '') + (danger ? ' danger' : '')}
    aria-pressed={caption ? active : undefined} onClick={onClick}><Icon name={icon} />{caption && <span>{caption}</span>}</button>
}
