// Ashfall mythic GLB viewer.
// Loads each .glb-view slot's real GLB model, strengthens or adds emissive
// materials in the slot's theme color, runs the render through an
// UnrealBloom pass, and surrounds the model with a rising ember particle
// system, so the raw models read as mythic artifacts. Slow turntable,
// pointer drag to orbit, offscreen viewers pause, and any failure leaves
// the slot's poster art in place.

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

const loader = new GLTFLoader();
const viewers = [];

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

// Strengthen an existing emissive or lay the theme color in as a new
// one, and set a sane environment reflection level on every material.
// Several of these models are full metal, and metal without an
// environment map renders black, so the scene carries one.
function treatMaterials(root, themeHex, intensity, envIntensity) {
  const theme = new THREE.Color(themeHex);
  root.traverse((obj) => {
    if (!obj.isMesh) return;
    obj.frustumCulled = false;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    mats.forEach((m) => {
      if (!m) return;
      if ('envMapIntensity' in m) m.envMapIntensity = envIntensity;
      if (!('emissive' in m) || !m.emissive) return;
      const hasOwn = m.emissive.r > 0.01 || m.emissive.g > 0.01 || m.emissive.b > 0.01;
      if (hasOwn) {
        // Already glowing: warm it up a touch, but cap the total so a
        // hot material cannot blow the whole frame out through bloom.
        m.emissiveIntensity = Math.min((m.emissiveIntensity || 1) * 1.25, 1.1);
      } else {
        m.emissive.copy(theme);
        m.emissiveIntensity = intensity;
      }
      m.needsUpdate = true;
    });
  });
}

function makeParticles(themeHex, radius, height) {
  const count = 340;
  const pos = new Float32Array(count * 3);
  const speed = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const a = Math.random() * Math.PI * 2;
    const r = radius * (0.35 + Math.random() * 0.95);
    pos[i * 3] = Math.cos(a) * r;
    pos[i * 3 + 1] = -height / 2 + Math.random() * height * 1.25;
    pos[i * 3 + 2] = Math.sin(a) * r;
    speed[i] = 0.12 + Math.random() * 0.4;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const mat = new THREE.PointsMaterial({
    color: new THREE.Color(themeHex),
    size: radius * 0.055,
    map: spriteTex,
    transparent: true,
    opacity: 0.85,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    sizeAttenuation: true
  });
  const points = new THREE.Points(geo, mat);
  points.userData = { speed, height };
  return points;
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
    this.armLoadTimer();
    this.init();
  }

  // The load only counts as stalled when no bytes have moved for a
  // while; loader progress keeps re-arming the timer.
  armLoadTimer() {
    clearTimeout(this.loadTimer);
    this.loadTimer = setTimeout(() => { if (!this.ready) this.fail(); }, 25000);
  }

  fail() {
    if (this.failed) return;
    this.failed = true;
    clearTimeout(this.loadTimer);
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
    this.renderer.toneMappingExposure = 1.0;
    this.el.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.camera = new THREE.PerspectiveCamera(38, w / h, 0.1, 200);

    this.scene.add(new THREE.AmbientLight(0x8a93a8, 0.55));
    const key = new THREE.DirectionalLight(0xfff1dd, 1.6);
    key.position.set(3, 5, 4);
    this.scene.add(key);
    const rim = new THREE.DirectionalLight(0x6fb7ff, 0.5);
    rim.position.set(-4, 2, -3);
    this.scene.add(rim);
    const glow = new THREE.PointLight(new THREE.Color(this.theme), 0, 0, 2);
    this.scene.add(glow);
    this.glowLight = glow;

    this.group = new THREE.Group();
    this.scene.add(this.group);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.06;
    this.controls.enablePan = false;
    this.controls.enableZoom = false;
    this.controls.autoRotate = true;
    this.controls.autoRotateSpeed = this.spin * 2.2;
    this.controls.addEventListener('start', () => { this.controls.autoRotate = false; });
    this.controls.addEventListener('end', () => {
      clearTimeout(this.resumeTimer);
      this.resumeTimer = setTimeout(() => { this.controls.autoRotate = true; }, 2500);
    });

    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloomPass = new UnrealBloomPass(new THREE.Vector2(w, h), this.bloom, 0.5, 0.72);
    this.composer.addPass(this.bloomPass);
    this.composer.addPass(new OutputPass());

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(this.el);

    loader.load(this.src,
      (gltf) => this.onLoad(gltf),
      () => this.armLoadTimer(),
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
    this.group.add(model);

    // Soft theme glow pool under the model: a radial sprite texture so
    // the edges fade out instead of ending as a hard disc.
    const disc = new THREE.Mesh(
      new THREE.PlaneGeometry(radius * 2.6, radius * 2.6),
      new THREE.MeshBasicMaterial({
        map: spriteTex,
        color: new THREE.Color(this.theme).multiplyScalar(0.55),
        transparent: true, opacity: 0.38,
        blending: THREE.AdditiveBlending, depthWrite: false
      })
    );
    disc.rotation.x = -Math.PI / 2;
    disc.position.y = -size.y / 2 - 0.02;
    this.group.add(disc);

    this.particles = makeParticles(this.theme, radius, size.y);
    this.group.add(this.particles);

    this.radius = radius;
    this.baseY = 0;
    // Fit the whole bounding sphere inside both the vertical and the
    // horizontal field of view, whichever is tighter, with headroom.
    const vFov = THREE.MathUtils.degToRad(this.camera.fov) / 2;
    const hFov = Math.atan(Math.tan(vFov) * this.camera.aspect);
    const dist = (radius / Math.sin(Math.min(vFov, hFov))) * 1.02 * this.zoom;
    const dir = new THREE.Vector3(0.5, Math.max(this.pitch, 0.12), 1).normalize();
    this.camera.position.copy(dir.multiplyScalar(dist));
    this.camera.near = dist / 100;
    this.camera.far = dist * 40;
    this.camera.updateProjectionMatrix();
    this.controls.target.set(0, 0, 0);
    this.controls.update();
    // Point light intensity is physical in three, so it has to scale
    // with the square of the model's own size or small models blow out
    // and large ones go dark.
    this.glowLight.intensity = radius * radius * 0.9;
    this.glowLight.distance = radius * 7;
    this.glowLight.position.set(0, -radius * 0.25, radius * 1.2);

    clearTimeout(this.loadTimer);
    this.ready = true;
    this.el.classList.add('viewer-live');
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
  }

  render() {
    if (!this.ready || this.failed || !this.visible) return;
    const dt = Math.min(this.clock.getDelta(), 0.05);
    const t = this.clock.elapsedTime;
    if (this.mixer) this.mixer.update(dt);
    this.group.position.y = this.baseY + Math.sin(t * 0.8) * (this.radius || 1) * 0.03;
    if (this.particles) {
      const p = this.particles.geometry.attributes.position;
      const { speed, height } = this.particles.userData;
      for (let i = 0; i < speed.length; i++) {
        let y = p.getY(i) + speed[i] * dt * (this.radius || 1);
        if (y > height * 0.75) y = -height / 2;
        p.setY(i, y);
      }
      p.needsUpdate = true;
      this.particles.rotation.y = t * 0.05;
    }
    this.controls.update();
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
