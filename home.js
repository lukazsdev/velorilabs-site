/* Velori Labs: the home page.
   A field of particles draws the mark, then a phone, then a window, as the page scrolls.
   No libraries, no network requests. Without WebGL or with Reduce Motion on, the page is still. */
(() => {
  'use strict';

  const root = document.documentElement;
  const $ = (selector, el = document) => el.querySelector(selector);
  const $$ = (selector, el = document) => Array.from(el.querySelectorAll(selector));
  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ---------- headlines, split into words that rise one by one ---------- */

  function splitWords(el) {
    el.setAttribute('aria-label', el.textContent.replace(/\s+/g, ' ').trim());
    let count = 0;
    let last = null;
    const walk = (node) => {
      for (const child of Array.from(node.childNodes)) {
        if (child.nodeType === 3) {
          const piece = document.createDocumentFragment();
          for (const part of child.textContent.split(/(\s+)/)) {
            if (part === '') continue;
            if (/^\s+$/.test(part)) {
              piece.appendChild(document.createTextNode(' '));
              continue;
            }
            const word = document.createElement('span');
            word.className = 'w';
            word.setAttribute('aria-hidden', 'true');
            const inner = document.createElement('span');
            inner.textContent = part;
            inner.style.setProperty('--w', String(count++));
            word.appendChild(inner);
            piece.appendChild(word);
            last = inner;
          }
          node.replaceChild(piece, child);
        } else if (child.nodeType === 1 && !child.classList.contains('stop')) {
          walk(child);
        }
      }
    };
    walk(el);
    // The closing dot travels with the last word, so it never wraps onto a line of its own.
    const stop = $('.stop', el);
    if (stop && last) last.appendChild(stop);
  }

  /* ---------- the particle field ---------- */

  const SCATTER = 5;
  const WAVES = 3;

  function startField() {
    const canvas = $('#field');
    const gl =
      canvas &&
      canvas.getContext('webgl', {
        alpha: true,
        premultipliedAlpha: true,
        antialias: false,
        powerPreference: 'high-performance',
      });
    if (!gl) return null;

    const vertexSource = `
      attribute vec4 aPos;
      attribute vec2 aRnd;
      uniform vec2 uRes;
      uniform vec3 uPlace;
      uniform vec2 uRot;
      uniform float uDpr;
      uniform float uSize;
      uniform float uAlpha;
      uniform float uOnlyAccent;
      varying float vAlpha;
      varying float vAccent;
      void main() {
        vec3 p = aPos.xyz;
        float cy = cos(uRot.x), sy = sin(uRot.x);
        p = vec3(p.x * cy + p.z * sy, p.y, p.z * cy - p.x * sy);
        float cx = cos(uRot.y), sx = sin(uRot.y);
        p = vec3(p.x, p.y * cx - p.z * sx, p.y * sx + p.z * cx);
        float depth = 4.2 / max(0.6, 4.2 - p.z);
        vec2 px = uPlace.xy + vec2(p.x, -p.y) * depth * uPlace.z;
        vec2 clip = px / uRes * 2.0 - 1.0;
        gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
        gl_PointSize = clamp(aRnd.x * depth * uSize, 1.0, 64.0) * uDpr;
        vAccent = aPos.w;
        vAlpha = aRnd.y * uAlpha * clamp(depth, 0.25, 1.5) * mix(1.0, aPos.w, uOnlyAccent);
      }`;
    const fragmentSource = `
      precision mediump float;
      uniform vec3 uInk;
      uniform vec3 uAccent;
      varying float vAlpha;
      varying float vAccent;
      void main() {
        float r = length(gl_PointCoord - 0.5);
        float a = smoothstep(0.5, 0.16, r) * vAlpha;
        gl_FragColor = vec4(mix(uInk, uAccent, vAccent) * a, a);
      }`;

    const compile = (type, source) => {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      return gl.getShaderParameter(shader, gl.COMPILE_STATUS) ? shader : null;
    };
    const vs = compile(gl.VERTEX_SHADER, vertexSource);
    const fs = compile(gl.FRAGMENT_SHADER, fragmentSource);
    if (!vs || !fs) return null;
    const program = gl.createProgram();
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
    gl.useProgram(program);

    const uniform = {};
    for (const name of [
      'uRes',
      'uPlace',
      'uRot',
      'uDpr',
      'uSize',
      'uAlpha',
      'uOnlyAccent',
      'uInk',
      'uAccent',
    ]) {
      uniform[name] = gl.getUniformLocation(program, name);
    }
    const aPos = gl.getAttribLocation(program, 'aPos');
    const aRnd = gl.getAttribLocation(program, 'aRnd');
    gl.uniform3f(uniform.uInk, 0.93, 0.93, 0.94);
    gl.uniform3f(uniform.uAccent, 0.663, 0.608, 1.0);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.disable(gl.DEPTH_TEST);

    /* How many particles: by screen area, so a phone carries fewer than a desktop. */
    const area = window.innerWidth * window.innerHeight;
    const N = Math.round(clamp(area / 40, 11000, 34000));
    let live = N;

    /* ----- shapes: drawn on a hidden canvas, then sampled. White is ink, red is the accent, and
       the alpha of a pixel is how likely a particle is to land on it. ----- */

    const INK = '#fff';
    const ACCENT = '#f00';
    const box = (g, x, y, w, h, r) => {
      g.beginPath();
      g.moveTo(x + r, y);
      g.arcTo(x + w, y, x + w, y + h, r);
      g.arcTo(x + w, y + h, x, y + h, r);
      g.arcTo(x, y + h, x, y, r);
      g.arcTo(x, y, x + w, y, r);
      g.closePath();
    };
    const disc = (g, x, y, r) => {
      g.beginPath();
      g.arc(x, y, r, 0, Math.PI * 2);
      g.fill();
    };
    const haze = (g, x, y, inner, outer, strength) => {
      const fade = g.createRadialGradient(x, y, inner, x, y, outer);
      fade.addColorStop(0, `rgba(255,255,255,${strength})`);
      fade.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = fade;
      g.fillRect(0, 0, g.canvas.width, g.canvas.height);
    };

    function drawMark(g) {
      haze(g, 256, 256, 40, 256, 0.07);
      g.translate(256, 256);
      g.scale(12.4, 12.4);
      g.translate(-32.95, -31.7);
      g.lineWidth = 7;
      g.lineCap = 'round';
      g.lineJoin = 'round';
      g.strokeStyle = INK;
      g.globalAlpha = 0.82;
      g.beginPath();
      g.moveTo(17.9, 19.2);
      g.lineTo(32, 46.1);
      g.lineTo(46.1, 19.2);
      g.stroke();
      g.globalAlpha = 1;
      g.globalCompositeOperation = 'destination-out';
      disc(g, 46.1, 19.2, 5.9);
      g.globalCompositeOperation = 'source-over';
      g.fillStyle = ACCENT;
      disc(g, 46.1, 19.2, 5.4);
    }

    function drawPhone(g) {
      haze(g, 192, 384, 60, 384, 0.06);
      g.lineCap = 'round';
      g.lineJoin = 'round';
      g.strokeStyle = INK;
      g.fillStyle = INK;
      g.lineWidth = 7;
      box(g, 46, 24, 292, 720, 54);
      g.stroke();
      g.globalAlpha = 0.9;
      box(g, 152, 50, 80, 22, 11);
      g.fill();
      // A title and an avatar.
      g.globalAlpha = 0.55;
      box(g, 78, 104, 112, 14, 7);
      g.fill();
      disc(g, 295, 111, 11);
      // A card with a rising line on it.
      g.globalAlpha = 0.7;
      g.lineWidth = 4;
      box(g, 78, 140, 228, 166, 22);
      g.stroke();
      g.globalAlpha = 1;
      g.strokeStyle = ACCENT;
      g.fillStyle = ACCENT;
      g.lineWidth = 6;
      g.beginPath();
      g.moveTo(102, 272);
      g.lineTo(138, 242);
      g.lineTo(172, 258);
      g.lineTo(212, 206);
      g.lineTo(248, 222);
      g.lineTo(280, 176);
      g.stroke();
      disc(g, 280, 176, 9);
      // Three rows.
      g.strokeStyle = INK;
      g.fillStyle = INK;
      for (let row = 0; row < 3; row++) {
        const y = 330 + row * 70;
        g.globalAlpha = 0.5;
        g.lineWidth = 3.5;
        box(g, 78, y, 228, 54, 16);
        g.stroke();
        g.globalAlpha = 0.75;
        disc(g, 106, y + 27, 10);
        g.globalAlpha = 0.5;
        box(g, 130, y + 15, 98 - row * 16, 9, 4.5);
        g.fill();
        box(g, 130, y + 31, 56 + row * 12, 8, 4);
        g.fill();
      }
      // A button, the tab bar and the home indicator.
      g.globalAlpha = 0.95;
      g.fillStyle = ACCENT;
      box(g, 78, 548, 228, 46, 15);
      g.fill();
      g.fillStyle = INK;
      for (let tab = 0; tab < 4; tab++) {
        g.globalAlpha = tab === 0 ? 0.95 : 0.5;
        disc(g, 102 + tab * 60, 648, 9);
      }
      g.globalAlpha = 0.7;
      box(g, 142, 706, 100, 7, 3.5);
      g.fill();
    }

    function drawWindow(g) {
      haze(g, 400, 280, 90, 420, 0.035);
      g.lineCap = 'round';
      g.strokeStyle = INK;
      g.lineWidth = 6;
      box(g, 34, 34, 732, 492, 26);
      g.stroke();
      g.globalAlpha = 0.55;
      g.lineWidth = 3;
      g.beginPath();
      g.moveTo(37, 94);
      g.lineTo(763, 94);
      g.stroke();
      [70, 102, 134].forEach((x, i) => {
        g.fillStyle = i === 0 ? ACCENT : INK;
        g.globalAlpha = i === 0 ? 1 : 0.6;
        disc(g, x, 64, 9);
      });
      g.fillStyle = INK;
      g.globalAlpha = 0.34;
      box(g, 250, 54, 300, 20, 10);
      g.fill();
      // Lines of code: an indent, then pieces of [length, accent].
      const lines = [
        [0, [72, 1], [150, 0]],
        [1, [112, 0], [60, 1], [92, 0]],
        [1, [62, 0], [184, 0]],
        [2, [92, 1], [124, 0], [52, 0]],
        [2, [164, 0]],
        [1, [52, 0]],
        [0, [124, 0], [72, 1]],
        [0, [42, 0]],
      ];
      lines.forEach((line, row) => {
        let x = 80 + line[0] * 46;
        const y = 134 + row * 46;
        for (let piece = 1; piece < line.length; piece++) {
          const [length, accent] = line[piece];
          g.fillStyle = accent ? ACCENT : INK;
          g.globalAlpha = accent ? 1 : 0.7;
          box(g, x, y, length, 16, 8);
          g.fill();
          x += length + 16;
        }
        if (row === lines.length - 1) {
          g.fillStyle = ACCENT;
          g.globalAlpha = 1;
          g.fillRect(x, y - 5, 12, 26);
        }
      });
    }

    function sampled(width, height, draw, depth) {
      const pad = document.createElement('canvas');
      pad.width = width;
      pad.height = height;
      const g = pad.getContext('2d', { willReadFrequently: true });
      draw(g);
      const pixels = g.getImageData(0, 0, width, height).data;
      const where = [];
      const weight = [];
      let total = 0;
      for (let i = 0, p = 0; i < width * height; i++, p += 4) {
        if (pixels[p + 3] > 6) {
          total += pixels[p + 3];
          where.push(i);
          weight.push(total);
        }
      }
      const pos = new Float32Array(N * 3);
      const accent = new Float32Array(N);
      const unit = 2 / height;
      for (let i = 0; i < N; i++) {
        const pick = Math.random() * total;
        let lo = 0;
        let hi = weight.length - 1;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (weight[mid] < pick) lo = mid + 1;
          else hi = mid;
        }
        const index = where[lo];
        const p = index * 4;
        const solid = pixels[p + 3] / 255;
        // Faint pixels are the haze around a shape: those particles sit further off its plane.
        const spread = depth * (1 + (1 - solid) * (1 - solid) * 9);
        pos[i * 3] = ((index % width) + Math.random() - width / 2) * unit;
        pos[i * 3 + 1] = -(Math.floor(index / width) + Math.random() - height / 2) * unit;
        pos[i * 3 + 2] = (Math.random() - 0.5) * spread;
        accent[i] = pixels[p + 1] < 110 && pixels[p] > 110 ? 1 : 0;
      }
      return { pos, accent, halfWidth: width / height, waves: false };
    }

    function waves() {
      const pos = new Float32Array(N * 3);
      const cols = Math.round(Math.sqrt(N * 2.1));
      const rows = Math.ceil(N / cols);
      // Shuffled, so drawing only some of the particles thins the grid evenly.
      const order = new Uint32Array(N);
      for (let i = 0; i < N; i++) order[i] = i;
      for (let i = N - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        const swap = order[i];
        order[i] = order[j];
        order[j] = swap;
      }
      for (let i = 0; i < N; i++) {
        const cell = order[i];
        pos[i * 3] = ((cell % cols) / (cols - 1) - 0.5) * 12.4;
        pos[i * 3 + 2] = -7 + (Math.floor(cell / cols) / (rows - 1)) * 9.7;
      }
      return { pos, accent: new Float32Array(N), halfWidth: 1, waves: true };
    }

    function scatter() {
      const pos = new Float32Array(N * 3);
      for (let i = 0; i < N; i++) {
        const angle = Math.random() * Math.PI * 2;
        const radius = 1.6 + Math.random() * 3.4;
        pos[i * 3] = Math.cos(angle) * radius * 1.5;
        pos[i * 3 + 1] = Math.sin(angle) * radius;
        pos[i * 3 + 2] = -2.6 + Math.random() * 3.6;
      }
      return { pos, accent: new Float32Array(N), halfWidth: 1, waves: false };
    }

    const mark = sampled(512, 512, drawMark, 0.1);
    const shapes = [
      mark,
      sampled(384, 768, drawPhone, 0.07),
      sampled(800, 560, drawWindow, 0.07),
      waves(),
      mark,
      scatter(),
    ];

    /* ----- particles ----- */

    const state = new Float32Array(N * 4); // x, y, z, accent: what the GPU reads
    const vel = new Float32Array(N * 3);
    const look = new Float32Array(N * 2); // size, brightness
    const stiff = new Float32Array(N);
    const damp = new Float32Array(N);
    const delay = new Float32Array(N);
    const release = new Float32Array(N);
    const phase = new Float32Array(N);
    const aim = new Uint8Array(N).fill(SCATTER);
    for (let i = 0; i < N; i++) {
      state[i * 4] = shapes[SCATTER].pos[i * 3];
      state[i * 4 + 1] = shapes[SCATTER].pos[i * 3 + 1];
      state[i * 4 + 2] = shapes[SCATTER].pos[i * 3 + 2];
      const big = Math.random() < 0.025;
      look[i * 2] = big ? 3.2 + Math.random() * 1.6 : 1.25 + Math.random() * Math.random() * 1.8;
      look[i * 2 + 1] = big ? 0.3 : 0.5 + Math.random() * 0.5;
      const omega = 3.6 + Math.random() * 3.4;
      stiff[i] = omega * omega;
      damp[i] = 2 * omega * (0.62 + Math.random() * 0.2);
      delay[i] = Math.random();
      phase[i] = Math.random() * Math.PI * 2;
    }

    /* Dust: a few far-off specks that drift, for depth. */
    const DUST = 240;
    const dust = new Float32Array(DUST * 4);
    const dustLook = new Float32Array(DUST * 2);
    const dustSpeed = new Float32Array(DUST);
    for (let i = 0; i < DUST; i++) {
      dust[i * 4] = (Math.random() - 0.5) * 3.2;
      dust[i * 4 + 1] = (Math.random() - 0.5) * 2.4;
      dust[i * 4 + 2] = -3 + Math.random() * 3.6;
      dust[i * 4 + 3] = Math.random() < 0.14 ? 1 : 0;
      dustLook[i * 2] = 1 + Math.random() * 1.8;
      dustLook[i * 2 + 1] = 0.12 + Math.random() * 0.3;
      dustSpeed[i] = 0.004 + Math.random() * 0.014;
    }

    const stateBuffer = gl.createBuffer();
    const lookBuffer = gl.createBuffer();
    const dustBuffer = gl.createBuffer();
    const dustLookBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, stateBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, state, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, lookBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, look, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, dustBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, dust, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, dustLookBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, dustLook, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(aPos);
    gl.enableVertexAttribArray(aRnd);

    /* ----- where the shape sits: the box its scene keeps free for it ----- */

    const aura = $('.aura');
    const anchors = {
      0: $('.scene-hero .art'),
      1: $('.scene-mobile .art'),
      2: $('.scene-software .art'),
      4: $('.contact .art'),
    };
    let width = 1;
    let height = 1;
    let dpr = 1;

    function boxFor(scene) {
      const anchor = anchors[scene];
      if (!anchor) {
        // The waves run to a horizon across the whole screen.
        return {
          x: width / 2,
          y: height * 0.42,
          s: Math.max(width * 0.25, height * 0.36),
        };
      }
      const rect = anchor.getBoundingClientRect();
      const shape = shapes[scene];
      return {
        x: rect.left + rect.width / 2,
        y: rect.top + rect.height / 2,
        s: Math.max(40, Math.min(rect.width / (2 * shape.halfWidth), rect.height / 2)),
      };
    }

    let scene = -1;
    let sceneAt = 0;
    let swirl = 1;
    let from = { x: 0, y: 0, s: 1, turn: 1 };
    const place = { x: 0, y: 0, s: 1, turn: 1 };

    function show(next, now) {
      if (next === scene) return;
      from = { x: place.x, y: place.y, s: place.s, turn: place.turn };
      const first = scene < 0;
      scene = next;
      sceneAt = now;
      swirl = -swirl;
      if (first) {
        const start = boxFor(next);
        from = { x: start.x, y: start.y, s: start.s, turn: 1 };
      }
      const spread = first ? 1.5 : 0.5;
      const head = first ? 0.25 : 0;
      for (let i = 0; i < N; i++) release[i] = now + head + delay[i] * spread;
    }

    /* ----- pointer: it parts the particles; a press sends a ripple through them ----- */

    const pointer = { x: 0, y: 0, seen: -10, push: 0, tiltX: 0, tiltY: 0, touch: false };
    let ripple = null;
    window.addEventListener(
      'pointermove',
      (event) => {
        pointer.x = event.clientX;
        pointer.y = event.clientY;
        pointer.seen = performance.now() / 1000;
        pointer.touch = event.pointerType !== 'mouse';
      },
      { passive: true },
    );
    window.addEventListener(
      'pointerdown',
      (event) => {
        pointer.x = event.clientX;
        pointer.y = event.clientY;
        pointer.seen = performance.now() / 1000;
        pointer.touch = event.pointerType !== 'mouse';
        ripple = { x: event.clientX, y: event.clientY };
      },
      { passive: true },
    );
    root.addEventListener('mouseleave', () => {
      pointer.seen = -10;
    });
    // A lost graphics context takes the shapes with it: start again when it comes back.
    canvas.addEventListener('webglcontextlost', (event) => event.preventDefault());
    canvas.addEventListener('webglcontextrestored', () => window.location.reload());

    let scrollY = window.scrollY;
    let wind = 0;
    let spin = 0;
    let spinTo = 0;

    function resize() {
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      if (w === width && h === height && ratio === dpr) return;
      width = w;
      height = h;
      dpr = ratio;
      canvas.width = Math.round(w * ratio);
      canvas.height = Math.round(h * ratio);
      gl.viewport(0, 0, canvas.width, canvas.height);
    }

    /* ----- one frame ----- */

    let last = 0;
    let slow = 0;
    let frames = 0;
    const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

    function frame(ms) {
      requestAnimationFrame(frame);
      const now = ms / 1000;
      const raw = now - last;
      last = now;
      if (raw > 0.25 || scene < 0) return; // back from a hidden tab: skip the jump
      const dt = Math.min(raw, 1 / 30);
      resize();

      // Slow machines carry fewer particles.
      frames++;
      if (raw > 0.03) slow++;
      if (frames >= 90) {
        if (slow > 45 && live > 5000) live = Math.max(5000, Math.round(live * 0.7));
        frames = 0;
        slow = 0;
      }

      // Where the shape sits, eased from where it was.
      const target = boxFor(scene);
      const targetTurn = scene === WAVES ? 0.2 : 1;
      const t = ease(clamp((now - sceneAt) / 1.2, 0, 1));
      place.x = from.x + (target.x - from.x) * t;
      place.y = from.y + (target.y - from.y) * t;
      place.s = from.s + (target.s - from.s) * t;
      place.turn = from.turn + (targetTurn - from.turn) * t;

      // The pointer, in the shape's own units.
      const idle = now - pointer.seen;
      const wanted = idle < (pointer.touch ? 0.9 : 6) ? 1 : 0;
      pointer.push += (wanted - pointer.push) * Math.min(1, dt * 5);
      const mx = (pointer.x - place.x) / place.s;
      const my = -(pointer.y - place.y) / place.s;
      const push = pointer.push * 5.2;
      const reach = 0.36;
      const reach2 = reach * reach;
      pointer.tiltX += ((pointer.x / width - 0.5) * wanted - pointer.tiltX) * Math.min(1, dt * 2.4);
      pointer.tiltY += ((pointer.y / height - 0.5) * wanted - pointer.tiltY) * Math.min(1, dt * 2.4);

      // Scrolling leaves a little wind behind it.
      const moved = window.scrollY - scrollY;
      scrollY = window.scrollY;
      wind += (clamp((moved / dt / place.s) * 0.22, -4, 4) - wind) * Math.min(1, dt * 8);

      let rx = 0;
      let ry = 0;
      let rippling = false;
      if (ripple) {
        rx = (ripple.x - place.x) / place.s;
        ry = -(ripple.y - place.y) / place.s;
        rippling = true;
        ripple = null;
      }

      const colour = Math.min(1, dt * 5);
      for (let i = 0; i < live; i++) {
        const p = i * 4;
        const q = i * 3;
        let x = state[p];
        let y = state[p + 1];
        let z = state[p + 2];
        let vx = vel[q];
        let vy = vel[q + 1];
        let vz = vel[q + 2];

        if (aim[i] !== scene && now >= release[i]) {
          aim[i] = scene;
          // Let go with a turn, so a change of shape is a swirl and not a straight line.
          const kick = swirl * (0.7 + delay[i] * 0.9);
          vx += -y * kick + (phase[i] - 3.14) * 0.12;
          vy += x * kick;
          vz += (delay[i] - 0.5) * 1.4;
        }

        const shape = shapes[aim[i]];
        let tx = shape.pos[q];
        let ty = shape.pos[q + 1];
        const tz = shape.pos[q + 2];
        let accent = shape.accent[i];
        if (shape.waves) {
          const swell =
            Math.sin(tx * 1.25 + now * 0.7) * Math.cos(tz * 0.85 + now * 0.45) +
            0.5 * Math.sin(tx * 0.55 - tz * 0.75 + now * 0.3);
          ty = -0.62 + 0.13 * swell;
          accent = clamp((swell - 0.75) * 1.6, 0, 0.85);
        } else {
          tx += Math.sin(now * 0.9 + phase[i]) * 0.006;
          ty += Math.cos(now * 0.7 + phase[i] * 1.7) * 0.006;
        }

        const k = stiff[i];
        const c = damp[i];
        let ax = (tx - x) * k - vx * c;
        let ay = (ty - y) * k - vy * c + wind;
        const az = (tz - z) * k - vz * c;

        if (push > 0.01) {
          const dx = x - mx;
          const dy = y - my;
          const d2 = dx * dx + dy * dy;
          if (d2 < reach2) {
            const near = 1 - d2 / reach2;
            const force = (near * near * push) / Math.sqrt(d2 + 0.0006);
            ax += dx * force;
            ay += dy * force;
          }
        }
        if (rippling) {
          const dx = x - rx;
          const dy = y - ry;
          const d2 = dx * dx + dy * dy;
          if (d2 < 1.2) {
            const blow = (1 - d2 / 1.2) * 3.4;
            const d = Math.sqrt(d2 + 0.001);
            vx += (dx / d) * blow;
            vy += (dy / d) * blow;
            vz += (phase[i] - 3.14) * 0.25 * blow;
          }
        }

        vx += ax * dt;
        vy += ay * dt;
        vz += az * dt;
        state[p] = x + vx * dt;
        state[p + 1] = y + vy * dt;
        state[p + 2] = z + vz * dt;
        state[p + 3] += (accent - state[p + 3]) * colour;
        vel[q] = vx;
        vel[q + 1] = vy;
        vel[q + 2] = vz;
      }

      for (let i = 0; i < DUST; i++) {
        let y = dust[i * 4 + 1] + dustSpeed[i] * dt + (moved / height) * 0.12 * (1 + dust[i * 4 + 2] * 0.25);
        if (y > 1.25) y -= 2.5;
        else if (y < -1.25) y += 2.5;
        dust[i * 4 + 1] = y;
      }

      /* ----- draw ----- */

      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform2f(uniform.uRes, width, height);
      gl.uniform1f(uniform.uDpr, dpr);

      // Dust.
      gl.bindBuffer(gl.ARRAY_BUFFER, dustBuffer);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, dust);
      gl.vertexAttribPointer(aPos, 4, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, dustLookBuffer);
      gl.vertexAttribPointer(aRnd, 2, gl.FLOAT, false, 0, 0);
      gl.uniform3f(uniform.uPlace, width / 2, height / 2, Math.max(width, height) * 0.5);
      gl.uniform2f(uniform.uRot, pointer.tiltX * 0.1, pointer.tiltY * 0.06);
      gl.uniform1f(uniform.uSize, 1);
      gl.uniform1f(uniform.uAlpha, 1);
      gl.uniform1f(uniform.uOnlyAccent, 0);
      gl.drawArrays(gl.POINTS, 0, DUST);

      // The shape, and a soft glow under whatever is lavender.
      gl.bindBuffer(gl.ARRAY_BUFFER, stateBuffer);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, state);
      gl.vertexAttribPointer(aPos, 4, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, lookBuffer);
      gl.vertexAttribPointer(aRnd, 2, gl.FLOAT, false, 0, 0);
      gl.uniform3f(uniform.uPlace, place.x, place.y, place.s);
      spin += (spinTo - spin) * Math.min(1, dt * 4);
      gl.uniform2f(
        uniform.uRot,
        (pointer.tiltX * 0.5 + Math.sin(now * 0.36) * 0.1 + spin) * place.turn,
        (pointer.tiltY * 0.26 + Math.sin(now * 0.27) * 0.04) * place.turn,
      );
      const size = clamp(place.s / 250, 0.72, 1.5);
      // The glow is drawn with a third of the particles, three times as strong: the same light for
      // a third of the work.
      gl.uniform1f(uniform.uSize, size * 8);
      gl.uniform1f(uniform.uAlpha, 0.09);
      gl.uniform1f(uniform.uOnlyAccent, 1);
      gl.drawArrays(gl.POINTS, 0, Math.round(live / 3));
      gl.uniform1f(uniform.uSize, size);
      gl.uniform1f(uniform.uAlpha, 1);
      gl.uniform1f(uniform.uOnlyAccent, 0);
      gl.drawArrays(gl.POINTS, 0, live);

      if (aura) {
        aura.style.transform = `translate3d(${place.x.toFixed(1)}px, ${place.y.toFixed(1)}px, 0)`;
      }
    }

    resize();
    requestAnimationFrame((ms) => {
      last = ms / 1000;
      requestAnimationFrame(frame);
    });

    return {
      show: (next) => show(next, performance.now() / 1000),
      // Scrolling through a scene turns its shape a little, like a thing on a turntable.
      turn: (amount) => {
        spinTo = amount;
      },
    };
  }

  /* ---------- which scene the scroll position is on ---------- */

  function startStory(field) {
    const story = $('#story');
    const work = $('#work');
    const contact = $('#contact');
    const scenes = $$('.scene');
    const rail = $$('.rail li');
    const cue = $('.cue');
    let current = -1;
    let queued = false;

    const CUTS = [0, 0.2, 0.6, 1];
    const read = () => {
      const vh = window.innerHeight;
      if (contact.getBoundingClientRect().top < vh * 0.62) return 4;
      if (work.getBoundingClientRect().top < vh * 0.72) return 3;
      const rect = story.getBoundingClientRect();
      const span = rect.height - vh;
      const progress = span > 0 ? clamp(-rect.top / span, 0, 1) : 0;
      const at = progress < CUTS[1] ? 0 : progress < CUTS[2] ? 1 : 2;
      const through = (progress - CUTS[at]) / (CUTS[at + 1] - CUTS[at]);
      field.turn((through - 0.5) * 0.46);
      return at;
    };

    const update = () => {
      queued = false;
      const next = read();
      if (cue) cue.classList.toggle('is-gone', window.scrollY > 40);
      if (next === current) return;
      current = next;
      // Past the story its last scene simply scrolls away, still on screen.
      const onStage = Math.min(next, 2);
      scenes.forEach((el, i) => el.classList.toggle('is-active', i === onStage));
      rail.forEach((el, i) => el.classList.toggle('is-on', i === onStage));
      field.show(next);
    };
    const queue = () => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(update);
    };
    window.addEventListener('scroll', queue, { passive: true });
    window.addEventListener('resize', queue);
    update();
  }

  /* ---------- small things ---------- */

  function startNav() {
    // The contact section and the footer share the last screen: tell the section how tall the
    // footer is.
    const foot = $('.foot');
    const measure = () => root.style.setProperty('--foot', `${foot.offsetHeight}px`);
    window.addEventListener('resize', measure);
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(measure);
    measure();

    const nav = $('#nav');
    const stick = () => nav.classList.toggle('is-stuck', window.scrollY > 24);
    window.addEventListener('scroll', stick, { passive: true });
    stick();

    // Hovering the mark sends its dot down the V and back up to the tip.
    const brand = $('.brand');
    const path = $('.mark-v', brand);
    const dot = $('.mark-dot', brand);
    if (reduceMotion || !path || !dot || !path.getTotalLength) return;
    const total = path.getTotalLength();
    let running = false;
    brand.addEventListener('pointerenter', () => {
      if (running) return;
      running = true;
      const began = performance.now();
      const step = (ms) => {
        const t = clamp((ms - began) / 900, 0, 1);
        const there = t < 0.5 ? 1 - t * 2 : (t - 0.5) * 2;
        const eased = there * there * (3 - 2 * there);
        const point = path.getPointAtLength(total * eased);
        dot.setAttribute('cx', point.x.toFixed(2));
        dot.setAttribute('cy', point.y.toFixed(2));
        if (t < 1) requestAnimationFrame(step);
        else running = false;
      };
      requestAnimationFrame(step);
    });
  }

  function startReveals() {
    const items = $$('.reveal');
    if (reduceMotion || !('IntersectionObserver' in window)) {
      items.forEach((el) => el.classList.add('is-in'));
      return;
    }
    const seen = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          entry.target.classList.add('is-in');
          seen.unobserve(entry.target);
        }
      },
      { rootMargin: '0px 0px -12% 0px', threshold: 0.08 },
    );
    items.forEach((el) => seen.observe(el));
  }

  function startSpotlights() {
    if (!matchMedia('(hover: hover)').matches) return;
    for (const el of $$('.spot')) {
      el.addEventListener(
        'pointermove',
        (event) => {
          const rect = el.getBoundingClientRect();
          el.style.setProperty('--mx', `${(event.clientX - rect.left).toFixed(0)}px`);
          el.style.setProperty('--my', `${(event.clientY - rect.top).toFixed(0)}px`);
        },
        { passive: true },
      );
    }
  }

  function startVideos() {
    const videos = $$('video');
    if (reduceMotion || !('IntersectionObserver' in window)) return; // the posters stay
    const watch = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const video = entry.target;
          if (entry.isIntersecting) {
            const playing = video.play();
            if (playing && playing.catch) playing.catch(() => {});
          } else {
            video.pause();
          }
        }
      },
      { threshold: 0.25 },
    );
    videos.forEach((video) => watch.observe(video));
  }

  function startCopy() {
    // The older way to copy, for when the clipboard refuses the newer one.
    const copyByHand = (text) => {
      const holder = document.createElement('textarea');
      holder.value = text;
      holder.setAttribute('readonly', '');
      holder.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
      document.body.appendChild(holder);
      holder.select();
      let copied = false;
      try {
        copied = document.execCommand('copy');
      } catch (error) {
        copied = false;
      }
      document.body.removeChild(holder);
      return copied;
    };
    for (const button of $$('[data-copy]')) {
      const label = $('.copy-label', button);
      const done = () => {
        label.textContent = 'Copied';
        button.classList.add('is-done');
        setTimeout(() => {
          label.textContent = 'Copy';
          button.classList.remove('is-done');
        }, 1800);
      };
      button.hidden = false;
      button.addEventListener('click', () => {
        const text = button.dataset.copy;
        const byHand = () => {
          if (copyByHand(text)) done();
        };
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text).then(done, byHand);
        } else {
          byHand();
        }
      });
    }
  }

  /* ---------- go ---------- */

  let field = null;
  if (!reduceMotion) {
    try {
      field = startField();
    } catch (error) {
      field = null;
    }
  }
  if (field) {
    $$('[data-split]').forEach(splitWords);
    root.classList.add('fx');
    startStory(field);
  } else {
    root.classList.add('still');
  }
  startNav();
  startReveals();
  startSpotlights();
  startVideos();
  startCopy();
})();
