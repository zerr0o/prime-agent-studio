// Faint dots behind the windows of the canvas: they show every move, even over an
// empty place, and give way around the pointer. One triangle and one small shader:
// the page has nothing to lay out or paint, and nothing is drawn while nothing moves.
const STEP = 28; // Between two dots at 100 %, in surface units.
const TIGHTEST = 20; // On screen: closer than this, every other dot fades away.
const EASE_MS = 70;

const VERTEX = 'attribute vec2 corner; void main() { gl_Position = vec4(corner, 0, 1); }';
const FRAGMENT = `precision highp float;
uniform float height, unit, fine;
uniform vec3 grid, lens, ink;
const float RADIUS = 120.;
// The lens pushes the dots outwards; the other way round, it finds the closest one.
vec2 bend(vec2 at, float power) {
  vec2 away = at - lens.xy;
  float far = length(away) / RADIUS;
  return far < 1. ? lens.xy + away * pow(max(far, .001), power) : at;
}
void main() {
  vec2 here = vec2(gl_FragCoord.x, height - gl_FragCoord.y) / unit;
  float force = 1. + .7 * lens.z;
  vec2 rank = floor((bend(here, force - 1.) - grid.xy) / grid.z + .5);
  float gap = distance(here, bend(rank * grid.z + grid.xy, 1. / force - 1.));
  float odd = max(mod(rank.x, 2.), mod(rank.y, 2.));
  float cover = (1. - smoothstep(.6, .6 + 1. / unit, gap)) * mix(1., fine, odd);
  gl_FragColor = vec4(ink * cover, cover);
}`;

export function createGrid(host, still) {
  const node = document.createElement('canvas');
  node.className = 'canvas-grid';
  let gl;
  let set;
  let on = true;
  let size = { w: 0, h: 0 };
  let camera = null;
  const lens = { x: 0, y: 0, force: 0, goal: 0 };
  let frame = 0;
  let last = 0;

  function start() {
    // Without a real graphics card, a plain background is better than a slow one.
    gl = node.getContext('webgl', { antialias: false, depth: false, failIfMajorPerformanceCaveat: true });
    if (!gl) return;
    const program = gl.createProgram();
    for (const [type, source] of [
      [gl.VERTEX_SHADER, VERTEX],
      [gl.FRAGMENT_SHADER, FRAGMENT],
    ]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    const places = {};
    set = (name, ...values) =>
      gl[`uniform${values.length}f`]((places[name] ??= gl.getUniformLocation(program, name)), ...values);
    tint();
  }
  function tint() {
    if (gl) set('ink', ...getComputedStyle(node).color.match(/[\d.]+/g).slice(0, 3).map((part) => part / 255));
  }
  function draw() {
    if (!on || !camera || !(size.w > 0)) return;
    if (gl === undefined) start();
    if (!gl) return;
    const unit = devicePixelRatio;
    const [width, height] = [Math.round(size.w * unit), Math.round(size.h * unit)];
    if (node.width !== width || node.height !== height) {
      Object.assign(node, { width, height });
      gl.viewport(0, 0, width, height);
    }
    let step = STEP * camera.z;
    while (step < TIGHTEST) step *= 2;
    while (step >= TIGHTEST * 2) step /= 2;
    set('height', height);
    set('unit', unit);
    set('fine', Math.min(1, (step / TIGHTEST - 1) * 4));
    set('grid', camera.x % (step * 2), camera.y % (step * 2), step);
    set('lens', lens.x, lens.y, lens.force);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  function ease(now) {
    frame = 0;
    lens.force += (lens.goal - lens.force) * (1 - Math.exp((last - now) / EASE_MS));
    last = now;
    if (Math.abs(lens.goal - lens.force) < 0.01) lens.force = lens.goal;
    else request();
    draw();
  }
  function request() {
    if (frame) return;
    if (lens.force === lens.goal) last = performance.now();
    frame = requestAnimationFrame(ease);
  }
  // Over a window there is nothing to see: the lens closes, then costs nothing.
  host.addEventListener('pointermove', (event) => {
    lens.goal = Number(on && !still.matches && event.target === host);
    if (!lens.goal && !lens.force) return;
    if (lens.goal) [lens.x, lens.y] = [event.offsetX, event.offsetY];
    request();
  });
  host.addEventListener('pointerleave', () => {
    lens.goal = 0;
    if (lens.force) request();
  });
  node.addEventListener('webglcontextlost', (event) => event.preventDefault());
  node.addEventListener('webglcontextrestored', () => {
    start();
    draw();
  });
  host.prepend(node);

  return {
    draw(at, view) {
      camera = at;
      size = view;
      draw();
    },
    /** Follows the preference, and the colors of the theme. */
    show(value) {
      on = value;
      node.hidden = !on;
      tint();
      draw();
    },
  };
}
