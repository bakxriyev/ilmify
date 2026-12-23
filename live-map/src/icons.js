const P = {
  back: '<path d="M15 5l-7 7 7 7"/>',
  all: '<circle cx="9" cy="8.5" r="3.2"/><path d="M3.5 19c.4-3.4 2.6-5.2 5.5-5.2s5.1 1.8 5.5 5.2M15.8 5.7a3 3 0 010 5.7M17.3 14.2c1.9.6 3 2.2 3.3 4.8"/>',
  me: '<path d="M20.5 3.5L3.8 10.4l7 2.8 2.8 7z"/>',
  school: '<path d="M3 20.5h18M5 20.5V10l7-5 7 5v10.5M10 20.5v-5h4v5M12 5V2.5h3.2"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  pin: '<path d="M12 21s7-6.1 7-11.2A7 7 0 005 9.8C5 14.9 12 21 12 21z"/><circle cx="12" cy="9.8" r="2.5"/>',
  shield: '<path d="M12 3l7.5 2.8v5.4c0 4.6-3 8.2-7.5 9.8-4.500-1.600-7.500-5.200-7.500-9.800V5.800z"/><path d="M8.800 12l2.300 2.300 4.300-4.500"/>',
  phone: '<rect x="7" y="2.800" width="10" height="18.400" rx="2.400"/><path d="M11 18h2"/>',
  off: '<path d="M12 3v8M6.800 6.600a7.600 7.600 0 1010.400 0"/>',
  eye: '<path d="M2.500 12S6 5.500 12 5.500 21.500 12 21.500 12 18 18.500 12 18.500 2.500 12 2.500 12z"/><circle cx="12" cy="12" r="2.800"/>',
};
export const icon = (k, size = 22) => {
  const s = document.createElement('span');
  s.className = 'ic';
  s.innerHTML = `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[k]}</svg>`;
  return s;
};
