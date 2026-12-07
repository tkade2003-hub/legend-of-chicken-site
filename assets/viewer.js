// Ashfall mythic GLB viewer.
// Loads each .glb-view slot's real GLB model and presents it the way the
// Frozeverse case study presents its pieces: the item floats in a dark
// smoky void, a soft nebula glow in the slot's aura color burning behind
// it, dramatic key and rim light carving the form out of the dark, fine
// ember motes and small debris shards drifting at different depths, and
// bloom that lives in the model's own runes, eyes, and gems instead of
// washing over the whole silhouette. The presentation is hands off: a
// slow turntable and a gentle hover bob, no drag, no orbit controls,
// and the canvas never captures a scroll or touch meant for the page.
// Offscreen viewers pause, and any failure leaves the slot's poster art
// in place.

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

const loader = new GLTFLoader();
const viewers = [];

// The canvas is presentation only. It takes no pointer input at all, so
// drags, scrolls, and touches pass straight through to the page.
const noTouch = document.createElement('style');
noTouch.textContent =
  '.glb-view canvas{pointer-events:none !important;touch-action:auto !important;cursor:default !important;}';
document.head.appendChild(noTouch);

function webglAvailable() {
  try {
    const c = document.createElement('canvas');
    return !!(window.WebGLRenderingContext &&
      (c.getContext('webgl2') || c.getContext('webgl')));
  } catch (e) {
    return false;
  }
}

function emberSprite() {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.35, 'rgba(255,255,255,0.55)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
const spriteTex = emberSprite();

// The nebula backdrop: the aura color burning soft at the center and
// falling away into near black at the edges, so the item sits in a void
// with a vignette instead of on a flat panel. Painted dim on purpose:
// it must stay under the bloom threshold, the glow belongs to the item.
function backdropTexture(themeHex) {
  const s = 512;
  const c = document.createElement('canvas');
  c.width = c.height = s;
  const g = c.getContext('2d');
  const theme = new THREE.Color(themeHex);
  const rgb = (k, a) =>
    'rgba(' + Math.round(theme.r * 255 * k) + ',' +
    Math.round(theme.g * 255 * k) + ',' +
    Math.round(theme.b * 255 * k) + ',' + a + ')';
  g.fillStyle = '#050303';
  g.fillRect(0, 0, s, s);
  // Tight core, fast falloff: the glow pools behind the item and the
  // rest of the frame stays void. The texture radius runs well past
  // the frame edges, so the visible pool is the inner third of this
  // gradient at most.
  const grad = g.createRadialGradient(s / 2, s * 0.46, 0, s / 2, s * 0.46, s * 0.52);
  grad.addColorStop(0, rgb(0.45, 0.9));
  grad.addColorStop(0.16, rgb(0.3, 0.6));
  grad.addColorStop(0.34, rgb(0.13, 0.3));
  grad.addColorStop(0.55, 'rgba(5,3,3,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, s, s);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// A loose wash of smoke blobs in the aura color, very faint, laid
// between the backdrop and the item so the glow has depth to sit in.
// The blobs cluster toward the middle and the whole sheet is masked
// by a radial falloff, so the haze pools behind the item instead of
// flooding the frame edge to edge.
function smokeTexture(themeHex) {
  const s = 512;
  const c = document.createElement('canvas');
  c.width = c.height = s;
  const g = c.getContext('2d');
  const theme = new THREE.Color(themeHex);
  const base = 'rgba(' + Math.round(theme.r * 255) + ',' +
    Math.round(theme.g * 255) + ',' + Math.round(theme.b * 255) + ',';
  for (let i = 0; i < 22; i++) {
    const a = Math.random() * Math.PI * 2;
    const d = Math.pow(Math.random(), 1.6) * s * 0.26;
    const x = s / 2 + Math.cos(a) * d;
    const y = s * 0.46 + Math.sin(a) * d;
    const r = 40 + Math.random() * 120;
    const grad = g.createRadialGradient(x, y, 0, x, y, r);
    grad.addColorStop(0, base + (0.04 + Math.random() * 0.06) + ')');
    grad.addColorStop(1, base + '0)');
    g.fillStyle = grad;
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.fill();
  }
  g.globalCompositeOperation = 'destination-out';
  const mask = g.createRadialGradient(s / 2, s * 0.46, s * 0.18, s / 2, s * 0.46, s * 0.5);
  mask.addColorStop(0, 'rgba(0,0,0,0)');
  mask.addColorStop(1, 'rgba(0,0,0,1)');
  g.fillStyle = mask;
  g.fillRect(0, 0, s, s);
  g.globalCompositeOperation = 'source-over';
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// Dress the model's materials for the void. The environment map stays
// (full metal renders black without one) but its flat fill is pulled
// back so the key and rim lights do the shaping. Glow is concentrated
// where the model already glows: a material with its own emissive
// color or an emissive map gets boosted hard enough to pass the bloom
// threshold, everything else gets only a whisper of the aura color so
// the silhouette itself never washes.
function treatMaterials(root, themeHex, intensity, envIntensity) {
  const theme = new THREE.Color(themeHex);
  // Collect each material once before touching any of them: meshes
  // share materials, and processing a shared material twice would
  // mistake the blanket tint laid down on the first pass for the
  // model's own glow on the second, and boost it into a beacon.
  const seen = new Set();
  root.traverse((obj) => {
    if (!obj.isMesh) return;
    obj.frustumCulled = false;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    mats.forEach((m) => { if (m) seen.add(m) });
  });
  seen.forEach((m) => {
      if (!m) return;
      if ('envMapIntensity' in m) m.envMapIntensity = envIntensity * 0.85;
      if (!('emissive' in m) || !m.emissive) return;
      const hasOwnColor = m.emissive.r > 0.01 || m.emissive.g > 0.01 || m.emissive.b > 0.01;
      if (hasOwnColor || m.emissiveMap) {
        // Its own glow: runes, eyes, gems. If an emissive map exists
        // under a black emissive color the map contributes nothing, so
        // lift the color to white and let the map paint the glow.
        // Boosted well past the bloom threshold, which sits above
        // anything plain lambertian light can reach, so lit diffuse
        // (a white duck, say) never blooms while these do.
        if (!hasOwnColor) m.emissive.setRGB(1, 1, 1);
        m.emissiveIntensity = Math.min(Math.max(m.emissiveIntensity || 1, 1) * 2.0, 3.2);
      } else {
        m.emissive.copy(theme);
        m.emissiveIntensity = intensity * 0.25;
      }
      m.needsUpdate = true;
  });
}

// Ember motes on a shader, so every mote carries its own size, alpha,
// and pace. Most are fine ash; a few are large and soft, and because
// size attenuates with distance the ones drifting near the camera go
// big and blurry, which is where the parallax depth comes from. They
// rise like suspended ash in still air, barely moving, swaying a
// little, never a fountain.
function makeMotes(themeHex, radius, height) {
  const count = 240;
  const pos = new Float32Array(count * 3);
  const scale = new Float32Array(count);
  const alpha = new Float32Array(count);
  const phase = new Float32Array(count);
  const speed = new Float32Array(count);
  const span = height * 1.6;
  for (let i = 0; i < count; i++) {
    const a = Math.random() * Math.PI * 2;
    const r = radius * (0.3 + Math.pow(Math.random(), 0.7) * 1.5);
    pos[i * 3] = Math.cos(a) * r;
    pos[i * 3 + 1] = -span / 2 + Math.random() * span;
    pos[i * 3 + 2] = Math.sin(a) * r;
    if (i % 8 === 0) {
      // The large soft near motes.
      scale[i] = radius * (0.1 + Math.random() * 0.13);
      alpha[i] = 0.05 + Math.random() * 0.07;
    } else {
      scale[i] = radius * (0.012 + Math.random() * 0.02);
      alpha[i] = 0.3 + Math.random() * 0.55;
    }
    phase[i] = Math.random() * Math.PI * 2;
    speed[i] = 0.008 + Math.random() * 0.022;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aScale', new THREE.BufferAttribute(scale, 1));
  geo.setAttribute('aAlpha', new THREE.BufferAttribute(alpha, 1));
  geo.setAttribute('aPhase', new THREE.BufferAttribute(phase, 1));
  geo.setAttribute('aSpeed', new THREE.BufferAttribute(speed, 1));
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uTex: { value: spriteTex },
      uColor: { value: new THREE.Color(themeHex) },
      uSpan: { value: span },
      uScaleFactor: { value: 600 }
    },
    vertexShader: [
      'attribute float aScale;',
      'attribute float aAlpha;',
      'attribute float aPhase;',
      'attribute float aSpeed;',
      'uniform float uTime;',
      'uniform float uSpan;',
      'uniform float uScaleFactor;',
      'varying float vAlpha;',
      'void main() {',
      '  vec3 p = position;',
      '  p.y = mod(p.y + uTime * aSpeed * uSpan + uSpan * 0.5, uSpan) - uSpan * 0.5;',
      '  p.x += sin(uTime * 0.25 + aPhase) * 0.06 * aScale * 8.0;',
      '  p.z += cos(uTime * 0.2 + aPhase * 1.7) * 0.06 * aScale * 8.0;',
      '  vec4 mv = modelViewMatrix * vec4(p, 1.0);',
      '  gl_PointSize = aScale * uScaleFactor / -mv.z;',
      '  vAlpha = aAlpha * (0.72 + 0.28 * sin(uTime * 0.7 + aPhase));',
      '  gl_Position = projectionMatrix * mv;',
      '}'
    ].join('\n'),
    fragmentShader: [
      'uniform sampler2D uTex;',
      'uniform vec3 uColor;',
      'varying float vAlpha;',
      'void main() {',
      '  vec4 t = texture2D(uTex, gl_PointCoord);',
      '  gl_FragColor = vec4(uColor, 1.0) * t * vAlpha;',
      '}'
    ].join('\n'),
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending
  });
  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;
  return points;
}

// Debris shards: a handful of small dark fragments hanging in the air
// around the item, tumbling slowly. They are lit, not emissive, so the
// rim light catches their edges as they turn, the way the shards in
// the reference glint while everything else stays dark.
function makeShards(radius, envIntensity) {
  const group = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({
    color: 0x171310,
    roughness: 0.42,
    metalness: 0.6,
    envMapIntensity: envIntensity * 0.8
  });
  const count = 14;
  for (let i = 0; i < count; i++) {
    const size = radius * (0.014 + Math.random() * 0.024);
    const shard = new THREE.Mesh(new THREE.TetrahedronGeometry(size), mat);
    const a = Math.random() * Math.PI * 2;
    const r = radius * (1.0 + Math.random() * 0.55);
    shard.position.set(
      Math.cos(a) * r,
      (Math.random() - 0.5) * radius * 1.2,
      Math.sin(a) * r
    );
    shard.rotation.set(Math.random() * 3, Math.random() * 3, Math.random() * 3);
    shard.userData = {
      baseY: shard.position.y,
      phase: Math.random() * Math.PI * 2,
      spinX: (Math.random() - 0.5) * 0.5,
      spinY: (Math.random() - 0.5) * 0.7
    };
    group.add(shard);
  }
  return group;
}

class MythicViewer {
  constructor(el) {
    this.el = el;
    this.visible = false;
    this.ready = false;
    this.failed = false;
    this.theme = el.dataset.emissive || '#ff7a2f';
    this.intensity = parseFloat(el.dataset.emissiveIntensity || '0.45');
    this.spin = parseFloat(el.dataset.spin || '0.5');
    this.pitch = parseFloat(el.dataset.pitch || '0.3');
    this.bloom = parseFloat(el.dataset.bloom || '0.85');
    this.zoom = parseFloat(el.dataset.zoom || '1');
    this.env = parseFloat(el.dataset.env || '0.55');
    this.src = el.dataset.model;
    this.clock = new THREE.Clock();
    this.constructedAt = performance.now();
    this.lastActivity = this.constructedAt;
    this.sawProgress = false;
    this.downloadDoneAt = 0;
    this.startWatchdog();
    this.init();
  }

  // Load watchdog. The poster fallback should answer a load that has
  // genuinely stalled, so the clock runs on progress timestamps, not
  // on a deadline armed at construction: on a slow device the main
  // thread can be busy long enough (four viewers initializing at
  // once, four parses) that a fixed deadline fires while bytes and
  // parsing are still moving. Rules: bytes flowing, then silence for
  // 25 seconds, is a stall. All bytes in, the rest is parsing, which
  // gets a full minute. Nothing ever arriving gets a minute too,
  // because the viewers' own startup work can hold the thread before
  // the first byte lands. Loader errors fall back immediately, as
  // before.
  startWatchdog() {
    clearInterval(this.watchdog);
    this.watchdog = setInterval(() => {
      if (this.ready || this.failed) {
        clearInterval(this.watchdog);
        return;
      }
      const now = performance.now();
      if (this.downloadDoneAt) {
        if (now - this.downloadDoneAt > 60000) this.fail();
      } else if (this.sawProgress) {
        if (now - this.lastActivity > 25000) this.fail();
      } else if (now - this.constructedAt > 60000) {
        this.fail();
      }
    }, 2000);
  }

  fail() {
    if (this.failed) return;
    this.failed = true;
    clearInterval(this.watchdog);
    this.el.classList.add('viewer-failed');
    if (this.renderer) {
      this.renderer.dispose();
      this.el.querySelectorAll('canvas').forEach((c) => c.remove());
    }
  }

  init() {
    const w = this.el.clientWidth || 600;
    const h = this.el.clientHeight || 450;

    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
    this.renderer.setSize(w, h, false);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.92;
    this.renderer.domElement.style.pointerEvents = 'none';
    this.el.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.camera = new THREE.PerspectiveCamera(38, w / h, 0.1, 200);

    // Dramatic light, not flat fill: a warm key from the front, a
    // strong rim in the aura color raking in from behind and above so
    // the silhouette burns at its edges, a whisper of cool fill so the
    // shadows keep a little detail, and the theme point light low in
    // front for the ember underglow.
    this.scene.add(new THREE.AmbientLight(0x8a93a8, 0.26));
    const key = new THREE.DirectionalLight(0xfff1dd, 0.95);
    key.position.set(3, 5, 4);
    this.scene.add(key);
    const rim = new THREE.DirectionalLight(new THREE.Color(this.theme), 2.3);
    rim.position.set(-2.5, 4.5, -3.5);
    this.scene.add(rim);
    const fill = new THREE.DirectionalLight(0x5f74a8, 0.3);
    fill.position.set(-4, 0.5, 3);
    this.scene.add(fill);
    const glow = new THREE.PointLight(new THREE.Color(this.theme), 0, 0, 2);
    this.scene.add(glow);
    this.glowLight = glow;

    this.group = new THREE.Group();
    this.scene.add(this.group);
    // The turntable lives on its own spinner so the backdrop, the
    // glow pool, and the drifting air stay put while the item turns.
    this.spinner = new THREE.Group();
    this.group.add(this.spinner);

    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    // Tuned down and gated high: bloom answers the runes, eyes, and
    // gems, not the whole silhouette.
    this.bloomPass = new UnrealBloomPass(
      new THREE.Vector2(w, h), this.bloom * 0.65, 0.32, 1.1);
    this.composer.addPass(this.bloomPass);
    this.composer.addPass(new OutputPass());

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(this.el);

    loader.load(this.src,
      (gltf) => this.onLoad(gltf),
      (e) => {
        this.sawProgress = true;
        this.lastActivity = performance.now();
        if (e && e.total > 0 && e.loaded >= e.total && !this.downloadDoneAt) {
          this.downloadDoneAt = performance.now();
        }
      },
      () => this.fail());
  }

  onLoad(gltf) {
    if (this.failed) return;
    const model = gltf.scene;
    treatMaterials(model, this.theme, this.intensity, this.env);

    // Wide flat models (a greatsword lying along its long axis) read
    // better tipped into a heroic diagonal before framing.
    const rawBox = new THREE.Box3().setFromObject(model);
    const rawSize = rawBox.getSize(new THREE.Vector3());
    if (rawSize.x > rawSize.y * 1.5 && rawSize.x >= rawSize.z) {
      model.rotation.z = -0.8;
      model.rotation.y = 0.35;
      model.updateMatrixWorld(true);
    }

    // Start the model's own animation before framing, so the bounds
    // describe the pose it actually renders in.
    if (gltf.animations && gltf.animations.length) {
      this.mixer = new THREE.AnimationMixer(model);
      this.mixer.clipAction(gltf.animations[0]).play();
      this.mixer.update(0);
    }

    // Skinned meshes render where their bones put them, not where the
    // raw geometry sits, so frame those from their skinned bounds. The
    // skeleton has to be updated once by hand first: until then the
    // bone matrices still hold their stale load state and the bounds
    // describe a pose the model never renders in.
    model.updateMatrixWorld(true);
    model.traverse((o) => { if (o.isSkinnedMesh && o.skeleton) o.skeleton.update(); });
    const box = new THREE.Box3();
    let framed = false;
    model.traverse((o) => {
      if (o.isSkinnedMesh && o.computeBoundingBox) {
        o.computeBoundingBox();
        if (o.boundingBox) {
          box.union(o.boundingBox.clone().applyMatrix4(o.matrixWorld));
          framed = true;
        }
      }
    });
    if (!framed) box.setFromObject(model);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const radius = Math.max(size.x, size.y, size.z) / 2 || 1;
    model.position.sub(center);
    this.spinner.add(model);

    // Soft theme glow pool under the model: a radial sprite texture so
    // the edges fade out instead of ending as a hard disc. Kept faint
    // now that the backdrop carries the aura.
    const disc = new THREE.Mesh(
      new THREE.PlaneGeometry(radius * 2.6, radius * 2.6),
      new THREE.MeshBasicMaterial({
        map: spriteTex,
        color: new THREE.Color(this.theme).multiplyScalar(0.55),
        transparent: true, opacity: 0.22,
        blending: THREE.AdditiveBlending, depthWrite: false,
        toneMapped: false
      })
    );
    disc.rotation.x = -Math.PI / 2;
    disc.position.y = -size.y / 2 - 0.02;
    this.group.add(disc);

    this.motes = makeMotes(this.theme, radius, size.y);
    this.group.add(this.motes);
    this.shards = makeShards(radius, this.env);
    this.group.add(this.shards);

    this.radius = radius;
    this.baseY = 0;
    // Fit the whole bounding sphere inside both the vertical and the
    // horizontal field of view, whichever is tighter, with headroom.
    const vFov = THREE.MathUtils.degToRad(this.camera.fov) / 2;
    const hFov = Math.atan(Math.tan(vFov) * this.camera.aspect);
    const dist = (radius / Math.sin(Math.min(vFov, hFov))) * 1.02 * this.zoom;
    const dir = new THREE.Vector3(0.5, Math.max(this.pitch, 0.12), 1).normalize();
    this.camera.position.copy(dir.clone().multiplyScalar(dist));
    this.camera.near = dist / 100;
    this.camera.far = dist * 40;
    this.camera.updateProjectionMatrix();
    this.camera.lookAt(0, 0, 0);
    this.updateMoteScale();

    // The void itself: a nebula backdrop hanging behind the item,
    // facing the camera, and a sheet of faint smoke between it and
    // the item. Both are placed off the camera axis worked out above,
    // and neither spins with the turntable.
    const backdrop = new THREE.Mesh(
      new THREE.PlaneGeometry(radius * 9, radius * 9),
      new THREE.MeshBasicMaterial({ map: backdropTexture(this.theme), toneMapped: false })
    );
    backdrop.position.copy(dir.clone().multiplyScalar(-radius * 3.4));
    backdrop.lookAt(0, 0, 0);
    this.scene.add(backdrop);
    const smoke = new THREE.Mesh(
      new THREE.PlaneGeometry(radius * 6.5, radius * 6.5),
      new THREE.MeshBasicMaterial({
        map: smokeTexture(this.theme),
        transparent: true, opacity: 0.35,
        depthWrite: false, toneMapped: false
      })
    );
    smoke.position.copy(dir.clone().multiplyScalar(-radius * 2.1));
    smoke.lookAt(0, 0, 0);
    this.scene.add(smoke);
    this.smoke = smoke;

    // Point light intensity is physical in three, so it has to scale
    // with the square of the model's own size or small models blow out
    // and large ones go dark. It sits low and a step back, an ember
    // underglow rather than a frontal wash.
    this.glowLight.intensity = radius * radius * 0.45;
    this.glowLight.distance = radius * 7;
    this.glowLight.position.set(0, -radius * 0.5, radius * 1.6);

    clearInterval(this.watchdog);
    this.ready = true;
    this.el.classList.add('viewer-live');
  }

  updateMoteScale() {
    if (!this.motes) return;
    const hPx = (this.el.clientHeight || 450) *
      Math.min(window.devicePixelRatio || 1, 1.75);
    this.motes.material.uniforms.uScaleFactor.value =
      0.5 * hPx * this.camera.projectionMatrix.elements[5];
  }

  resize() {
    if (this.failed || !this.renderer) return;
    const w = this.el.clientWidth;
    const h = this.el.clientHeight;
    if (!w || !h) return;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
    this.composer.setSize(w, h);
    this.updateMoteScale();
  }

  render() {
    if (!this.ready || this.failed || !this.visible) return;
    const dt = Math.min(this.clock.getDelta(), 0.05);
    const t = this.clock.elapsedTime;
    if (this.mixer) this.mixer.update(dt);
    // The presentation: a slow turntable on the spinner and a gentle
    // hover bob on the whole group. Nothing here answers the visitor.
    this.spinner.rotation.y += dt * this.spin * 0.25;
    this.group.position.y = this.baseY + Math.sin(t * 0.7) * (this.radius || 1) * 0.035;
    if (this.motes) {
      this.motes.material.uniforms.uTime.value = t;
      this.motes.rotation.y = t * 0.02;
    }
    if (this.shards) {
      this.shards.children.forEach((shard) => {
        const u = shard.userData;
        shard.rotation.x += u.spinX * dt;
        shard.rotation.y += u.spinY * dt;
        shard.position.y = u.baseY + Math.sin(t * 0.4 + u.phase) * (this.radius || 1) * 0.03;
      });
    }
    if (this.smoke) this.smoke.rotation.z = t * 0.01;
    this.composer.render();
  }
}

function start() {
  const slots = document.querySelectorAll('.glb-view');
  if (!slots.length) return;
  if (!webglAvailable()) {
    slots.forEach((el) => el.classList.add('viewer-failed'));
    return;
  }
  slots.forEach((el) => viewers.push(new MythicViewer(el)));
  const io = new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      const v = viewers.find((x) => x.el === entry.target);
      if (v) v.visible = entry.isIntersecting;
    });
  }, { rootMargin: '240px' });
  slots.forEach((el) => io.observe(el));
  (function loop() {
    requestAnimationFrame(loop);
    viewers.forEach((v) => v.render());
  })();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', start);
} else {
  start();
}
