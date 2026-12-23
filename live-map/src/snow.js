/* Snow in the air above the map: a light 2D canvas, still while the page is hidden. */
export function snowfall(canvas, night) {
  const g = canvas.getContext('2d');
  let w = 0;
  let h = 0;
  const size = () => {
    w = canvas.width = innerWidth;
    h = canvas.height = innerHeight;
  };
  size();
  addEventListener('resize', size);
  const n = Math.min(80, Math.round((innerWidth * innerHeight) / 7000));
  const flakes = Array.from({ length: n }, () => {
    const near = Math.random() ** 2;
    return { x: Math.random(), y: Math.random(), r: 0.9 + near * 2.4, v: 18 + near * 46, p: Math.random() * 6, a: (night ? 0.5 : 0.75) + near * 0.25 };
  });
  return function draw(dt, t) {
    g.clearRect(0, 0, w, h);
    for (const f of flakes) {
      f.y += (f.v * dt) / h;
      if (f.y > 1.02) {
        f.y = -0.02;
        f.x = Math.random();
      }
      const x = f.x * w + Math.sin(t * 0.7 + f.p) * 14;
      g.globalAlpha = f.a;
      g.fillStyle = '#fff';
      g.beginPath();
      g.arc(x, f.y * h, f.r, 0, 7);
      g.fill();
      if (!night && f.r > 1.8) {
        g.globalAlpha = 0.16;
        g.strokeStyle = '#4c6a9c';
        g.lineWidth = 0.7;
        g.stroke();
      }
    }
    g.globalAlpha = 1;
  };
}
