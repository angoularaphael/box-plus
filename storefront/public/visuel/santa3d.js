/**
 * Boxing Center — /visuel, section « Il te cherche. Frappe-le. »
 * Le Père Noël en relief : la même image qu'avant (santa_punch.png), détourée, posée sur le ring et
 * tendue sur un maillage en 3D. Il a un buste, une tête et deux gants qui bougent séparément ; il
 * regarde le curseur, esquive (se baisse, se décale, recule) et encaisse.
 *
 * Au repos, le rendu est l'image d'origine au pixel près : le maillage est « déprojeté » pour que la
 * perspective redonne exactement la photo. Tout ce qui est 3D n'apparaît que quand il bouge.
 *
 * Rien n'est chargé tant que la section n'approche pas (c'est la page qui appelle mount()). Sans
 * WebGL, ou si un fichier manque, la page garde l'image à plat et son ancien comportement.
 */
(function () {
  'use strict';

  var V = '1';
  var SRC = {
    cut: '/visuel/img/santa_cut.webp?v=' + V,
    plate: '/visuel/img/ring_plate.webp?v=' + V,
    rig: '/visuel/img/santa_rig.png?v=' + V
  };

  var CFG = {
    cam: 2.4,          // distance de la caméra, en largeurs de scène
    relief: 0.27,      // profondeur du relief (gant le plus proche ↔ buste), en largeurs de scène
    zero: 0.30,        // valeur de relief du plan du buste (le pivot des rotations)
    nx: 72, ny: 90,    // finesse du maillage
    travel: 115,       // ms entre le geste et l'impact : le temps de le voir esquiver
    swingTravel: 70,   // un revers est déjà lancé : il arrive plus vite
    cooldown: 130,     // ms entre deux coups
    flingSpeed: 1.35,  // px/ms — revers de souris (même seuil que le cadeau de l'accueil)
    swipeSpeed: 0.35,  // px/ms — geste au doigt (idem)
    tapSlop: 10,
    maxDodgesInRow: 2,
    // chance d'esquiver selon les coups déjà encaissés : frais il esquive beaucoup, sonné presque plus
    dodgeChance: [0, 0.66, 0.6, 0.5, 0.38]
  };

  var STYLE = [
    '.gift-stage{touch-action:pan-y}',
    '.gift .s3-plate,.gift .s3-gl,.gift .s3-fx{position:absolute;inset:0;width:100%;height:100%;opacity:0;transition:opacity .35s ease;pointer-events:none}',
    '.gift .s3-plate{object-fit:cover;transform:scale(1.07);will-change:transform}',
    '.gift .s3-gl{display:block}',
    '.gift .s3-fx{overflow:hidden;z-index:2}',
    '.gift.is-3d .s3-plate,.gift.is-3d .s3-gl,.gift.is-3d .s3-fx{opacity:1}',
    '.gift.is-3d-on>img:first-of-type{visibility:hidden}',
    '.gift.is-3d.hit{animation:none}',
    '.gift.is-3d .gift-bubble{will-change:transform}',
    '.gift.s3-shake{animation:s3shake .26s cubic-bezier(.3,.6,.4,1)}',
    '@keyframes s3shake{0%{transform:translate(0,0)}20%{transform:translate(var(--sx,6px),var(--sy,-3px)) scale(.985)}55%{transform:translate(calc(var(--sx,6px)*-.5),calc(var(--sy,-3px)*-.5))}100%{transform:none}}',
    /* mon gant : une comète rouge qui part du bas de l'écran (ou du revers) */
    '.s3-jab{position:absolute;left:0;top:0;width:170px;height:44px;margin:-22px 0 0 -170px;transform-origin:100% 50%;will-change:transform,opacity;pointer-events:none}',
    '.s3-jab::before{content:"";position:absolute;inset:9px 30px 9px 0;border-radius:50%;background:linear-gradient(90deg,rgba(255,236,200,0),rgba(255,226,180,.55) 70%,rgba(255,255,255,.9));filter:blur(3px)}',
    '.s3-jab::after{content:"";position:absolute;right:0;top:0;width:52px;height:44px;border-radius:46% 54% 54% 46%/50%;background:radial-gradient(circle at 62% 34%,#ff8a8a 0,#e8001c 34%,#8f0012 78%,#5a000b 100%);box-shadow:0 0 18px rgba(232,0,28,.55),inset -6px -6px 10px rgba(0,0,0,.35)}',
    '.s3-impact{position:absolute;left:0;top:0;width:120px;height:120px;margin:-60px 0 0 -60px;border-radius:50%;pointer-events:none;background:radial-gradient(circle,#fff 0,rgba(255,224,160,.95) 22%,rgba(242,196,107,.5) 42%,rgba(242,196,107,0) 66%);mix-blend-mode:screen;will-change:transform,opacity}',
    '.s3-ring{position:absolute;left:0;top:0;width:60px;height:60px;margin:-30px 0 0 -30px;border-radius:50%;border:3px solid rgba(255,236,190,.95);pointer-events:none;will-change:transform,opacity}',
    '.s3-spark{position:absolute;left:0;top:0;width:34px;height:3px;margin:-1.5px 0 0 0;border-radius:3px;transform-origin:0 50%;background:linear-gradient(90deg,#fff,rgba(255,214,140,0));pointer-events:none;will-change:transform,opacity}',
    '.pow.pow--miss{color:#dfeaf7;text-shadow:3px 3px 0 #1b2a4a,0 0 18px rgba(0,0,0,.7);font-size:2.1rem}'
  ].join('');

  function load(src) {
    return new Promise(function (res, rej) {
      var im = new Image();
      im.decoding = 'async';
      im.onload = function () { res(im); };
      im.onerror = function () { rej(new Error('image ' + src)); };
      im.src = src;
    });
  }

  // ---- un peu d'algèbre (matrices 4×4, colonnes d'abord) ----
  function ident() { return new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]); }
  function mul(a, b) {
    var o = new Float32Array(16);
    for (var c = 0; c < 4; c++) for (var r = 0; r < 4; r++) {
      o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
    }
    return o;
  }
  function trans(x, y, z) { var m = ident(); m[12] = x; m[13] = y; m[14] = z; return m; }
  function rotX(a) { var c = Math.cos(a), s = Math.sin(a), m = ident(); m[5] = c; m[6] = s; m[9] = -s; m[10] = c; return m; }
  function rotY(a) { var c = Math.cos(a), s = Math.sin(a), m = ident(); m[0] = c; m[2] = -s; m[8] = s; m[10] = c; return m; }
  function rotZ(a) { var c = Math.cos(a), s = Math.sin(a), m = ident(); m[0] = c; m[1] = s; m[4] = -s; m[5] = c; return m; }
  // rotation (roulis, lacet, tangage) autour d'un pivot
  function about(p, roll, yaw, pitch) {
    return mul(mul(trans(p[0], p[1], p[2]), mul(rotZ(roll), mul(rotY(yaw), rotX(pitch)))), trans(-p[0], -p[1], -p[2]));
  }
  function apply(m, p) {
    return [m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12], m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13], m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14]];
  }

  var VS = [
    'attribute vec3 aPos;attribute vec2 aUV;attribute vec3 aW;attribute vec3 aN;',
    'uniform mat4 uT,uH,uL,uR;uniform float uD;uniform vec3 uLight;',
    'varying vec2 vUV;varying float vShade;varying vec2 vScr;',
    'void main(){',
    '  float wt=max(0.0,1.0-aW.x-aW.y-aW.z);',
    '  vec4 p=vec4(aPos,1.0);vec4 n=vec4(aN,0.0);',
    '  vec4 wp=uT*p*wt+uH*p*aW.x+uL*p*aW.y+uR*p*aW.z;',
    '  vec3 wn=normalize((uT*n*wt+uH*n*aW.x+uL*n*aW.y+uR*n*aW.z).xyz);',
    '  vShade=dot(wn,uLight)-dot(aN,uLight);',
    '  float w=uD-wp.z;',
    '  vScr=wp.xy*uD/w;',
    '  vUV=aUV;',
    '  gl_Position=vec4(2.0*uD*wp.x,2.0*uD*wp.y,-wp.z,w);',
    '}'
  ].join('\n');
  var FS = [
    'precision mediump float;',
    'uniform sampler2D uTex;uniform float uFlash,uHurt,uAlpha,uCut;uniform vec2 uHit;',
    'varying vec2 vUV;varying float vShade;varying vec2 vScr;',
    'void main(){',
    '  vec4 c=texture2D(uTex,vUV);',
    '  if(c.a<uCut)discard;',
    '  vec3 rgb=c.rgb*(1.0+clamp(vShade,-1.0,1.0)*0.6);',
    '  float f=uFlash*smoothstep(0.36,0.0,distance(vScr,uHit));',
    '  rgb+=c.a*vec3(1.0,0.86,0.62)*f*0.9;',
    '  rgb=mix(rgb,c.a*vec3(1.0,0.3,0.24),uHurt*0.22);',
    '  gl_FragColor=vec4(rgb,c.a)*uAlpha;',
    '}'
  ].join('\n');

  function compile(gl, type, src) {
    var s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) || 'shader');
    return s;
  }

  function mount(stage, gift, hooks) {
    hooks = hooks || {};
    var reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce || !stage || !gift) return Promise.resolve(null);
    return Promise.all([load(SRC.cut), load(SRC.plate), load(SRC.rig)]).then(function (im) {
      return build(stage, gift, hooks, im[0], im[1], im[2]);
    }).catch(function () { return null; });
  }

  function build(stage, gift, hooks, cutImg, plateImg, rigImg) {
    if (!document.getElementById('s3-style')) {
      var st = document.createElement('style');
      st.id = 's3-style';
      st.textContent = STYLE;
      document.head.appendChild(st);
    }
    var canvas = document.createElement('canvas');
    canvas.className = 's3-gl';
    canvas.setAttribute('aria-hidden', 'true');
    var gl = canvas.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: true, depth: true, stencil: false, preserveDrawingBuffer: false });
    if (!gl) return null;

    // ---- le maillage : positions de repos « déprojetées », poids, normales ----
    var rc = document.createElement('canvas');
    rc.width = rigImg.naturalWidth; rc.height = rigImg.naturalHeight;
    var rx = rc.getContext('2d', { willReadFrequently: true });
    rx.drawImage(rigImg, 0, 0);
    var rig = rx.getImageData(0, 0, rc.width, rc.height).data;
    function rigAt(u, v, ch) {
      var x = Math.min(rc.width - 1.001, Math.max(0, u * (rc.width - 1)));
      var y = Math.min(rc.height - 1.001, Math.max(0, v * (rc.height - 1)));
      var x0 = x | 0, y0 = y | 0, fx = x - x0, fy = y - y0;
      var i = (y0 * rc.width + x0) * 4 + ch, j = i + rc.width * 4;
      return ((rig[i] * (1 - fx) + rig[i + 4] * fx) * (1 - fy) + (rig[j] * (1 - fx) + rig[j + 4] * fx) * fy) / 255;
    }
    var ASPECT = cutImg.naturalHeight / cutImg.naturalWidth; // > 1 : le bas du manteau est prolongé
    var NX = CFG.nx, NY = CFG.ny, D = CFG.cam;
    var count = (NX + 1) * (NY + 1);
    var pos = new Float32Array(count * 3), uv = new Float32Array(count * 2), wts = new Float32Array(count * 3), nor = new Float32Array(count * 3);
    var k = 0, i, j;
    for (j = 0; j <= NY; j++) for (i = 0; i <= NX; i++, k++) {
      var u = i / NX, v = j / NY;
      var z = (rigAt(u, v, 0) - CFG.zero) * CFG.relief;
      var sx = u - 0.5, sy = 0.5 - v * ASPECT; // position à l'écran, en largeurs de scène
      var f = (D - z) / D;                     // déprojection : la perspective redonne (sx, sy)
      pos[k * 3] = sx * f; pos[k * 3 + 1] = sy * f; pos[k * 3 + 2] = z;
      uv[k * 2] = u; uv[k * 2 + 1] = v;
      var g = rigAt(u, v, 2);
      wts[k * 3] = rigAt(u, v, 1);
      wts[k * 3 + 1] = u < 0.44 ? g : 0;
      wts[k * 3 + 2] = u < 0.44 ? 0 : g;
    }
    for (j = 0; j <= NY; j++) for (i = 0; i <= NX; i++) {
      var a = j * (NX + 1) + Math.max(0, i - 1), b = j * (NX + 1) + Math.min(NX, i + 1);
      var c = Math.max(0, j - 1) * (NX + 1) + i, d = Math.min(NY, j + 1) * (NX + 1) + i;
      var px = pos[b * 3] - pos[a * 3], pz = pos[b * 3 + 2] - pos[a * 3 + 2];
      var qy = pos[d * 3 + 1] - pos[c * 3 + 1], qz = pos[d * 3 + 2] - pos[c * 3 + 2];
      // normale = -(dP/di × dP/dj), tournée vers la caméra (qy est négatif : j descend)
      var nx = pz * qy, ny = px * qz, nz = -px * qy;
      var len = Math.hypot(nx, ny, nz) || 1;
      var o = (j * (NX + 1) + i) * 3;
      nor[o] = nx / len; nor[o + 1] = ny / len; nor[o + 2] = nz / len;
    }
    // Du bas vers le haut : quand il plonge, la tête (dessinée en dernier) passe devant le buste.
    var idx = new Uint16Array(NX * NY * 6);
    k = 0;
    for (j = NY - 1; j >= 0; j--) for (i = 0; i < NX; i++) {
      var p0 = j * (NX + 1) + i, p1 = p0 + 1, p2 = p0 + NX + 1, p3 = p2 + 1;
      idx[k++] = p0; idx[k++] = p2; idx[k++] = p1; idx[k++] = p1; idx[k++] = p2; idx[k++] = p3;
    }

    var prog;
    try {
      prog = gl.createProgram();
      gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, VS));
      gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, FS));
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error('link');
    } catch (e) { return null; }
    gl.useProgram(prog);
    function attr(name, data, size) {
      var loc = gl.getAttribLocation(prog, name);
      var buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
    }
    attr('aPos', pos, 3); attr('aUV', uv, 2); attr('aW', wts, 3); attr('aN', nor, 3);
    var ib = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
    var tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, cutImg);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    var U = {};
    ['uT', 'uH', 'uL', 'uR', 'uD', 'uLight', 'uTex', 'uFlash', 'uHurt', 'uAlpha', 'uHit', 'uCut'].forEach(function (n) { U[n] = gl.getUniformLocation(prog, n); });
    gl.uniform1i(U.uTex, 0);
    gl.uniform1f(U.uD, D);
    var L = [-0.34, 0.62, 0.71], ll = Math.hypot(L[0], L[1], L[2]);
    gl.uniform3f(U.uLight, L[0] / ll, L[1] / ll, L[2] / ll);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.clearColor(0, 0, 0, 0);

    // ---- la scène dans la page : le ring, le Père Noël, mes coups ----
    var plate = plateImg;
    plate.className = 's3-plate';
    plate.alt = '';
    plate.setAttribute('aria-hidden', 'true');
    var fx = document.createElement('span');
    fx.className = 's3-fx';
    fx.setAttribute('aria-hidden', 'true');
    var first = gift.querySelector('img');
    gift.insertBefore(fx, first ? first.nextSibling : gift.firstChild);
    gift.insertBefore(canvas, fx);
    gift.insertBefore(plate, canvas);

    // ---- la pose : des ressorts vers une cible ----
    var KEYS = ['tx', 'ty', 'tz', 'roll', 'yaw', 'pitch', 'hy', 'hp', 'hr', 'lx', 'ly', 'lz', 'rx', 'ry', 'rz'];
    var P = {}, Vl = {}, T = {};
    KEYS.forEach(function (n) { P[n] = 0; Vl[n] = 0; T[n] = 0; });
    var STIFF = { tx: 210, ty: 210, tz: 190, roll: 200, yaw: 190, pitch: 200, hy: 260, hp: 260, hr: 240, lx: 170, ly: 170, lz: 170, rx: 170, ry: 170, rz: 170 };
    var DAMP = { tx: 21, ty: 21, tz: 20, roll: 19, yaw: 19, pitch: 20, hy: 19, hp: 19, hr: 18, lx: 15, ly: 15, lz: 15, rx: 15, ry: 15, rz: 15 };
    var PIVOT_T = [0, -0.42, 0];            // la taille
    var PIVOT_H = [-0.02, 0.0, 0.03];       // le cou
    var FACE = [-0.03, 0.19, 0.055];        // le milieu du visage, au repos

    var bubble = gift.querySelector('.gift-bubble');
    var S = {
      size: 0, dpr: 1, visible: false, running: false, raf: 0, last: 0, t: 0,
      look: { x: 0, y: 0, until: 0, has: false },
      act: null, hurtUntil: 0, recoverUntil: 0, dodges: 0, landed: 0, ko: false, dead: false,
      flash: 0, hurt: 0, alpha: 1, hit: [0, 0.15], stop: 0, lastAttack: -1e9, side: 1, gain: 1
    };

    var POSES = {
      // il plonge : descend, bascule vers nous, rentre la tête, gants hauts
      duck: { ty: -0.27, pitch: 0.3, tz: 0.06, hp: 0.12, ly: 0.04, ry: 0.04, lz: 0.02, rz: 0.02 },
      // il se décale (à gauche de l'image / à droite)
      slipL: { tx: -0.19, roll: 0.25, yaw: -0.2, ty: -0.07, hr: -0.1, hy: -0.12 },
      slipR: { tx: 0.19, roll: -0.25, yaw: 0.2, ty: -0.07, hr: 0.1, hy: 0.12 },
      // il recule le buste
      pull: { pitch: -0.3, tz: -0.17, ty: 0.02, hp: -0.1, ly: -0.02, ry: -0.02 }
    };

    function resize() {
      var r = gift.getBoundingClientRect();
      var size = Math.max(1, Math.round(r.width));
      var dpr = Math.min(window.devicePixelRatio || 1, 2);
      if (size === S.size && dpr === S.dpr) return;
      S.size = size; S.dpr = dpr;
      canvas.width = Math.round(size * dpr);
      canvas.height = Math.round(size * dpr);
      gl.viewport(0, 0, canvas.width, canvas.height);
    }

    function matrices() {
      var mt = mul(trans(P.tx, P.ty, P.tz), about(PIVOT_T, P.roll, P.yaw, P.pitch));
      var mh = mul(mt, about(PIVOT_H, P.hr, P.hy, P.hp));
      var ml = mul(mt, trans(P.lx, P.ly, P.lz));
      var mr = mul(mt, trans(P.rx, P.ry, P.rz));
      return { t: mt, h: mh, l: ml, r: mr };
    }
    // où est son visage à l'écran (px dans la scène) — pour qu'un contre le trouve là où il est
    function faceAt() {
      var p = apply(matrices().h, FACE);
      var w = D - p[2];
      return [(p[0] * D / w + 0.5) * S.size, (0.5 - p[1] * D / w) * S.size];
    }

    function draw() {
      var m = matrices();
      gl.depthMask(true);
      gl.colorMask(true, true, true, true);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.uniformMatrix4fv(U.uT, false, m.t);
      gl.uniformMatrix4fv(U.uH, false, m.h);
      gl.uniformMatrix4fv(U.uL, false, m.l);
      gl.uniformMatrix4fv(U.uR, false, m.r);
      gl.uniform1f(U.uFlash, S.flash);
      gl.uniform1f(U.uHurt, S.hurt);
      gl.uniform1f(U.uAlpha, S.alpha);
      gl.uniform2f(U.uHit, S.hit[0], S.hit[1]);
      // 1. la profondeur seule, pour les parties pleines : ce qui est devant cache ce qui est derrière
      gl.colorMask(false, false, false, false);
      gl.uniform1f(U.uCut, 0.5);
      gl.drawElements(gl.TRIANGLES, idx.length, gl.UNSIGNED_SHORT, 0);
      // 2. la couleur : les bords doux (fourrure, barbe) se fondent sur ce qui est derrière eux
      gl.colorMask(true, true, true, true);
      gl.depthMask(false);
      gl.uniform1f(U.uCut, 0.004);
      gl.drawElements(gl.TRIANGLES, idx.length, gl.UNSIGNED_SHORT, 0);
      if (bubble && !S.ko) {
        var f = faceAt();
        var bx = Math.max(-S.size * 0.3, Math.min(S.size * 0.03, (f[0] - S.size * 0.47) * 0.6));
        var by = Math.max(-S.size * 0.02, Math.min(S.size * 0.24, (f[1] - S.size * 0.31) * 0.55));
        bubble.style.transform = 'translate3d(' + bx.toFixed(1) + 'px,' + by.toFixed(1) + 'px,0)';
      }
      // le ring glisse un peu à contre-sens : il est loin derrière
      plate.style.transform = 'translate3d(' + (-P.tx * 42 - P.yaw * 26).toFixed(2) + 'px,' + (P.ty * 22 + P.pitch * 10).toFixed(2) + 'px,0) scale(1.07)';
    }

    function step(dt) {
      var now = S.t;
      // 1. la cible : la garde qui vit + le regard + l'action en cours
      var w = now * 5.6; // ~0,9 rebond par seconde
      KEYS.forEach(function (n) { T[n] = 0; });
      if (!S.ko) {
        T.ty += -0.006 + 0.006 * Math.sin(w);
        T.roll += 0.012 * Math.sin(w * 0.5);
        T.ly += 0.006 * Math.sin(w + 0.6); T.ry += 0.006 * Math.sin(w + 3.4);
        T.lz += 0.012 * Math.sin(w * 0.5 + 1.0); T.rz += 0.012 * Math.sin(w * 0.5 + 4.0);
        var lx = S.look.x, ly = S.look.y;
        if (!S.look.has || now > S.look.until) { // personne à suivre : il cherche
          lx = 0.55 * Math.sin(now * 0.7) + 0.2 * Math.sin(now * 1.9);
          ly = 0.25 * Math.sin(now * 0.53);
        }
        T.yaw += 0.14 * lx; T.hy += 0.22 * lx; T.hr += -0.05 * lx;
        T.hp += 0.14 * ly; T.pitch += 0.05 * ly; T.tx += 0.012 * lx;
      }
      var boost = 1;
      if (S.act) {
        var a = S.act, e = (now - a.t0) * 1000;
        if (e < a.hold) { for (var n in a.pose) T[n] += a.pose[n]; boost = a.snap || 1; }
        else if (!a.keep) S.act = null;
        else for (var n2 in a.pose) T[n2] += a.pose[n2];
      }
      // 2. les ressorts
      for (var q = 0; q < KEYS.length; q++) {
        var key = KEYS[q];
        var kk = STIFF[key] * boost * S.gain, cc = DAMP[key] * Math.sqrt(boost * S.gain);
        Vl[key] += (kk * (T[key] - P[key]) - cc * Vl[key]) * dt;
        P[key] += Vl[key] * dt;
      }
      S.flash = Math.max(0, S.flash - dt * 5.2);
      S.hurt = Math.max(0, S.hurt - dt * 3.4);
      if (S.ko && S.koFade) S.alpha = Math.max(0, S.alpha - dt * 2.6);
    }

    function frame(ts) {
      S.raf = 0;
      if (!S.running) return;
      var dt = Math.min(0.034, Math.max(0.001, (ts - S.last) / 1000));
      S.last = ts;
      if (S.stop > 0) S.stop -= dt; // arrêt sur image à l'impact
      else { S.t += dt; step(dt); }
      draw();
      S.raf = requestAnimationFrame(frame);
    }
    function start() {
      if (S.running || S.dead) return;
      S.running = true;
      S.last = performance.now();
      if (!S.raf) S.raf = requestAnimationFrame(frame);
    }
    function stop() { S.running = false; }

    // ---- mes coups ----
    function el(cls) { var n = document.createElement('i'); n.className = cls; fx.appendChild(n); return n; }
    function anim(node, frames, opts) {
      if (!node.animate) { node.remove(); return; }
      var an = node.animate(frames, opts);
      an.onfinish = an.oncancel = function () { node.remove(); };
    }
    function jabStreak(from, to, ms, through) {
      var ang = Math.atan2(to[1] - from[1], to[0] - from[0]);
      var rot = ' rotate(' + ang.toFixed(3) + 'rad)';
      var end = through ? [to[0] + Math.cos(ang) * 120, to[1] + Math.sin(ang) * 120] : to;
      anim(el('s3-jab'), [
        { transform: 'translate(' + from[0] + 'px,' + from[1] + 'px)' + rot + ' scale(.55,.8)', opacity: 0 },
        { transform: 'translate(' + (from[0] * 0.5 + to[0] * 0.5) + 'px,' + (from[1] * 0.5 + to[1] * 0.5) + 'px)' + rot + ' scale(1.15,1)', opacity: 1, offset: 0.5 },
        { transform: 'translate(' + end[0] + 'px,' + end[1] + 'px)' + rot + ' scale(' + (through ? '1.5,.7' : '.8,1.1') + ')', opacity: through ? 0 : 0.9 }
      ], { duration: through ? ms + 150 : ms + 40, easing: 'cubic-bezier(.3,0,.6,1)' });
    }
    function impact(at, power) {
      var s = 0.8 + power * 0.5;
      anim(el('s3-impact'), [
        { transform: 'translate(' + at[0] + 'px,' + at[1] + 'px) scale(.25)', opacity: 1 },
        { transform: 'translate(' + at[0] + 'px,' + at[1] + 'px) scale(' + (1.5 * s).toFixed(2) + ')', opacity: 0 }
      ], { duration: 300, easing: 'cubic-bezier(.2,.8,.3,1)' });
      anim(el('s3-ring'), [
        { transform: 'translate(' + at[0] + 'px,' + at[1] + 'px) scale(.3)', opacity: 1 },
        { transform: 'translate(' + at[0] + 'px,' + at[1] + 'px) scale(' + (2.6 * s).toFixed(2) + ')', opacity: 0 }
      ], { duration: 380, easing: 'cubic-bezier(.2,.8,.3,1)' });
      for (var n = 0; n < 7; n++) {
        var a = (n / 7) * 6.283 + Math.random() * 0.6, r0 = 14, r1 = 56 + Math.random() * 44 * s;
        anim(el('s3-spark'), [
          { transform: 'translate(' + (at[0] + Math.cos(a) * r0) + 'px,' + (at[1] + Math.sin(a) * r0) + 'px) rotate(' + a + 'rad) scaleX(1)', opacity: 1 },
          { transform: 'translate(' + (at[0] + Math.cos(a) * r1) + 'px,' + (at[1] + Math.sin(a) * r1) + 'px) rotate(' + a + 'rad) scaleX(.2)', opacity: 0 }
        ], { duration: 260 + Math.random() * 140, easing: 'cubic-bezier(.2,.7,.4,1)' });
      }
    }
    function shake(dx, dy) {
      gift.style.setProperty('--sx', dx.toFixed(1) + 'px');
      gift.style.setProperty('--sy', dy.toFixed(1) + 'px');
      gift.classList.remove('s3-shake');
      void gift.offsetWidth;
      gift.classList.add('s3-shake');
    }

    function act(name, hold, snap) { S.act = { pose: POSES[name], t0: S.t, hold: hold, snap: snap || 1 }; }

    function chooseDodge(type, x, dirx) {
      if (type === 'crochet') return Math.random() < 0.75 ? 'duck' : (dirx > 0 ? 'slipL' : 'slipR'); // sous le crochet
      if (type === 'uppercut') return Math.random() < 0.7 ? 'pull' : (x < S.size / 2 ? 'slipR' : 'slipL');
      var r = Math.random();
      if (r < 0.34) return 'duck';
      if (r < 0.5) return 'pull';
      return x < S.size * 0.47 ? 'slipR' : 'slipL'; // il s'écarte du côté opposé au coup
    }

    // Un coup part : { x, y } en px dans la fenêtre (ou rien : la barre d'espace vise le visage).
    function attack(pt, type, vel) {
      if (S.ko || S.dead) return false;
      var nowMs = performance.now();
      if (nowMs - S.lastAttack < CFG.cooldown) return false;
      S.lastAttack = nowMs;
      var r = gift.getBoundingClientRect();
      var sz = r.width;
      var x = pt ? pt.x - r.left : sz * 0.47, y = pt ? pt.y - r.top : sz * 0.33;
      x = Math.min(sz - 8, Math.max(8, x)); y = Math.min(sz - 8, Math.max(8, y));
      var swing = !!vel;
      S.side = -S.side;
      if (!type) type = S.side > 0 ? 'jab' : 'direct';
      var dirx = vel ? vel.x : 0;
      // d'où vient mon gant
      var from;
      if (swing) {
        var sp = Math.hypot(vel.x, vel.y) || 1;
        from = [x - (vel.x / sp) * 150, y - (vel.y / sp) * 150];
      } else from = [x + S.side * sz * 0.2, sz + 40];
      var travel = swing ? CFG.swingTravel : CFG.travel;
      var power = swing ? Math.min(1.4, Math.max(0.6, Math.hypot(vel.x, vel.y) / 1.6)) : 0.8;
      S.look.x = Math.max(-1, Math.min(1, (x / sz - 0.5) * 2.2));
      S.look.y = Math.max(-1, Math.min(1, (y / sz - 0.35) * 2));
      S.look.has = true;
      S.look.until = Math.max(S.look.until, S.t + 1.4);

      var life = hooks.life ? hooks.life() : 5;
      var chance = CFG.dodgeChance[Math.max(0, Math.min(4, life - 1))] || 0;
      var can = S.landed > 0 && life > 0 && S.t * 1000 > S.hurtUntil && S.t * 1000 > S.recoverUntil && S.dodges < CFG.maxDodgesInRow;
      var dodge = can && Math.random() < chance ? chooseDodge(type, x, dirx) : null;
      if (dodge) {
        S.dodges++;
        act(dodge, 300, 2.3);
        S.recoverUntil = S.t * 1000 + 640; // le temps de revenir : là, il est à ma portée
      }
      jabStreak(from, [x, y], travel, !!dodge);
      window.setTimeout(function () {
        if (S.ko || S.dead) return;
        if (dodge) {
          if (hooks.miss) hooks.miss({ x: x, y: y, type: type, dodge: dodge });
          return;
        }
        // s'il est encore en train de revenir d'une esquive, mon coup le trouve là où il est
        var at = [x, y];
        if (S.t * 1000 < S.recoverUntil) { at = faceAt(); at[0] = Math.min(sz - 10, Math.max(10, at[0])); at[1] = Math.min(sz - 10, Math.max(10, at[1])); }
        land(at, type, power, dirx, sz);
      }, travel);
      return true;
    }

    function land(at, type, power, dirx, sz) {
      S.dodges = 0;
      S.landed++;
      S.act = null;
      S.hurtUntil = S.t * 1000 + 300;
      S.flash = 1; S.hurt = 1; S.stop = 0.05;
      S.hit = [at[0] / sz - 0.5, 0.5 - at[1] / sz];
      var side = dirx ? (dirx > 0 ? 1 : -1) : (at[0] < sz * 0.47 ? 1 : -1); // le coup le pousse de ce côté
      var p = power;
      var low = at[1] > sz * 0.62;
      if (type === 'crochet') { Vl.hy += 7.5 * side * p; Vl.hr += -3.6 * side * p; Vl.tx += 0.9 * side * p; Vl.roll += -2.3 * side * p; Vl.yaw += 2.6 * side * p; }
      else if (type === 'uppercut') { Vl.hp += -8.5 * p; Vl.ty += 0.9 * p; Vl.pitch += -2.6 * p; Vl.tz += -0.8 * p; }
      else if (low) { Vl.pitch += 2.6 * p; Vl.ty += -0.7 * p; Vl.hp += 2.2 * p; Vl.ly += -0.5; Vl.ry += -0.5; }
      else { Vl.hp += -5.4 * p; Vl.pitch += -1.9 * p; Vl.tz += -1.5 * p; Vl.hy += 2.6 * side * p; Vl.hr += -1.4 * side * p; Vl.tx += 0.3 * side * p; }
      Vl.lz += -0.6; Vl.rz += -0.6;
      impact(at, p);
      shake(side * (5 + 5 * p), type === 'uppercut' ? -7 * p : -2.5);
      if (hooks.hit) hooks.hit({ x: at[0], y: at[1], type: type, power: p });
    }

    // K.-O. : il part à la renverse et sort du cadre ; le ring reste, puis la page ouvre le lot.
    function ko(done) {
      if (S.ko) return;
      S.ko = true;
      S.gain = 0.22;
      S.act = { pose: { pitch: -1.2, ty: -0.62, tz: -0.5, roll: 0.42 * (Math.random() < 0.5 ? -1 : 1), hp: -0.5, ly: -0.12, ry: -0.12, lx: -0.05, rx: 0.05 }, t0: S.t, hold: 1e9, snap: 1, keep: true };
      Vl.pitch += -4.5; Vl.hp += -7; Vl.ty += 0.9;
      window.setTimeout(function () { S.koFade = true; }, 420);
      window.setTimeout(function () { if (done) done(); }, 880);
      window.setTimeout(function () { stop(); }, 1900);
    }

    // ---- les gestes : un revers de souris ou un geste du doigt qui traverse = un coup ----
    // Un revers = un coup : le suivant ne part qu'après un ralentissement ou un demi-tour.
    var mouse = { x: 0, y: 0, t: 0, lastFling: 0, armed: true, hx: 0, hy: 0 };
    var touch = { id: null, x0: 0, y0: 0, x: 0, y: 0, t: 0, vx: 0, vy: 0, moved: false, hitAt: -1e9, armed: true, hx: 0, hy: 0 };
    var eatClick = 0;
    function typeOf(vx, vy) { return Math.abs(vx) >= Math.abs(vy) * 0.8 ? 'crochet' : (vy < 0 ? 'uppercut' : 'direct'); }
    function inside(e) { var r = gift.getBoundingClientRect(); return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom; }
    function onMove(e) {
      var t = performance.now();
      if (e.pointerType === 'mouse') {
        var r = gift.getBoundingClientRect();
        S.look.x = Math.max(-1, Math.min(1, ((e.clientX - r.left) / r.width - 0.5) * 1.5));
        S.look.y = Math.max(-1, Math.min(1, ((e.clientY - r.top) / r.height - 0.35) * 1.4));
        S.look.has = true; S.look.until = S.t + 2.5;
        var dt = Math.max(1, t - mouse.t);
        var vx = (e.clientX - mouse.x) / dt, vy = (e.clientY - mouse.y) / dt;
        mouse.x = e.clientX; mouse.y = e.clientY; mouse.t = t;
        var sp = Math.hypot(vx, vy);
        if (!mouse.armed && (sp < CFG.flingSpeed * 0.35 || vx * mouse.hx + vy * mouse.hy < 0)) mouse.armed = true;
        if (mouse.armed && dt < 60 && sp > CFG.flingSpeed && t - mouse.lastFling > 150 && inside(e)) {
          mouse.lastFling = t; mouse.armed = false; mouse.hx = vx; mouse.hy = vy;
          attack({ x: e.clientX, y: e.clientY }, typeOf(vx, vy), { x: vx, y: vy });
        }
        return;
      }
      if (touch.id !== e.pointerId) return;
      var dtt = Math.max(1, t - touch.t);
      touch.vx = touch.vx * 0.35 + ((e.clientX - touch.x) / dtt) * 0.65;
      touch.vy = touch.vy * 0.35 + ((e.clientY - touch.y) / dtt) * 0.65;
      touch.x = e.clientX; touch.y = e.clientY; touch.t = t;
      if (!touch.moved && Math.hypot(touch.x - touch.x0, touch.y - touch.y0) > CFG.tapSlop) touch.moved = true;
      var ts = Math.hypot(touch.vx, touch.vy);
      if (!touch.armed && (ts < CFG.swipeSpeed * 0.4 || touch.vx * touch.hx + touch.vy * touch.hy < 0)) touch.armed = true;
      if (touch.armed && touch.moved && inside(e) && ts > CFG.swipeSpeed && t - touch.hitAt > 140) {
        touch.hitAt = t; touch.armed = false; touch.hx = touch.vx; touch.hy = touch.vy;
        eatClick = t + 400;
        attack({ x: e.clientX, y: e.clientY }, typeOf(touch.vx, touch.vy), { x: touch.vx, y: touch.vy });
      }
    }
    function onDown(e) {
      if (e.pointerType === 'mouse') return;
      touch.id = e.pointerId; touch.x0 = touch.x = e.clientX; touch.y0 = touch.y = e.clientY; touch.t = performance.now();
      touch.vx = touch.vy = 0; touch.moved = false; touch.armed = true;
    }
    function onUp(e) { if (touch.id === e.pointerId) touch.id = null; }
    var sec = stage.closest('section') || stage;
    sec.addEventListener('pointermove', onMove, { passive: true });
    stage.addEventListener('pointerdown', onDown, { passive: true });
    window.addEventListener('pointerup', onUp, { passive: true });
    window.addEventListener('pointercancel', onUp, { passive: true });
    sec.addEventListener('pointerleave', function () { S.look.until = S.t + 0.6; }, { passive: true });

    // ---- ne tourne que quand on le voit ----
    var io = new IntersectionObserver(function (en) {
      S.visible = en[0].isIntersecting;
      if (S.visible && !S.ko) { resize(); start(); } else if (!S.visible) stop();
    }, { rootMargin: '120px 0px' });
    io.observe(stage);
    var ro = 'ResizeObserver' in window ? new ResizeObserver(function () { resize(); if (!S.running && !S.dead) draw(); }) : null;
    if (ro) ro.observe(gift);

    function destroy() {
      S.dead = true; stop();
      io.disconnect(); if (ro) ro.disconnect();
      gift.classList.remove('is-3d', 'is-3d-on', 's3-shake');
      if (bubble) bubble.style.transform = '';
      [plate, canvas, fx].forEach(function (n) { if (n.parentNode) n.parentNode.removeChild(n); });
    }
    canvas.addEventListener('webglcontextlost', function (e) { e.preventDefault(); destroy(); if (hooks.lost) hooks.lost(); });

    // ---- première image, puis on passe du plat au relief sans que ça se voie ----
    resize();
    draw();
    requestAnimationFrame(function () {
      gift.classList.add('is-3d');
      window.setTimeout(function () { if (!S.dead) gift.classList.add('is-3d-on'); }, 380);
    });

    var api = {
      attack: function (pt, type) {
        if (pt && performance.now() < eatClick) return false; // ce clic termine un geste déjà compté
        return attack(pt, type, null);
      },
      ko: ko,
      destroy: destroy,
      // pour les essais : ?santadebug
      _debug: { S: S, P: P, V: Vl, T: T, POSES: POSES, act: act, land: land, faceAt: faceAt, draw: draw, step: step, start: start, stop: stop, CFG: CFG }
    };
    return api;
  }

  window.BCSanta3D = { mount: mount };
})();
