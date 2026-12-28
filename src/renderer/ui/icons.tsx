const paths: Record<string, string> = {
  sidebar: 'M2.5 3h11v10h-11z M6 3v10',
  bell: 'M4 11V7a4 4 0 0 1 8 0v4l1 1.2H3L4 11z M6.8 13.8a1.4 1.4 0 0 0 2.4 0',
  plus: 'M8 3v10 M3 8h10',
  back: 'M10 3.5 5.5 8l4.5 4.5',
  forward: 'M6 3.5 10.500 8 6 12.500',
  reload: 'M12.5 8a4.5 4.5 0 1 1-1.3-3.2 M12.5 2.500v2.800H9.700',
  terminal: 'M2 3h12v10H2z M4.500 6l2 2-2 2 M8 10h3',
  globe: 'M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2z M2 8h12 M8 2c-4 3.500-4 8.500 0 12 M8 2c4 3.500 4 8.500 0 12',
  splitRight: 'M2.500 3h11v10h-11z M8 3v10',
  splitDown: 'M2.500 3h11v10h-11z M2.500 8h11',
  close: 'M4.500 4.500l7 7 M11.500 4.500l-7 7',
  folder: 'M2 4h4l1.500 1.500H14V12.500H2z',
  up: 'M4 10l4-4 4 4',
  down: 'M4 6l4 4 4-4',
  pin: 'M6 2.500h4L9.500 7l2 2h-7l2-2L6 2.500z M8 9v4.500',
  zoom: 'M3 6V3h3 M10 3h3v3 M13 10v3h-3 M6 13H3v-3',
  code: 'M6 4.500 2.500 8 6 11.500 M10 4.500 13.500 8 10 11.500',
};

export function Icon({ name, size = 16 }: { name: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={paths[name]} />
    </svg>
  );
}
