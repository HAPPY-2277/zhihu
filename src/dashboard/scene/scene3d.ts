import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import type { LayoutStar, SceneLayout } from './layout';
import { paletteAt } from './palette';
import { easeOutCubic, ENTRY_DURATION_MS, readSize, type SceneCallbacks, type SceneHandle } from './types';
import {
  ATMO_FRAG,
  ATMO_VERT,
  DUST_FRAG,
  DUST_VERT,
  GRADE_SHADER,
  NEBULA_FRAG,
  NEBULA_VERT,
  RING_FRAG,
  RING_VERT,
  STAR_FRAG,
  STAR_VERT,
} from './shaders';

/**
 * 3D 星系（T4-4），定稿风格为「天文摄影」。
 *
 * 只消费 SceneLayout：分区是星系、帖子是星球、半径 ∝ 停留、亮度 ∝ 完读率、轨道 = 当日时间轴。
 * 这里 MUST NOT 读 storage / 聚合：换 2D 时这一层整个换掉，数据层不动。
 *
 * 下面这批常量定稿自 tmp/galaxy-lab 的调参结果。要改观感，先去 lab 调完再抄回来，
 * 不要在这里凭手感改数字——多层亮度相乘，很容易把星球烧成白球。
 */
const BLOOM_STRENGTH = 0.42;
const BLOOM_RADIUS = 0.32;
const BLOOM_THRESHOLD = 0.8;
const ATMO_INTENSITY = 0.5;
const NEBULA_DENSITY = 0.45;
const SURFACE = 1.3;
/** 时间总阀门：驱动自转、尘埃漂移、星云流动、轨道光点 */
const TIME_SCALE = 1.5;
/** 只放大渲染尺寸，不动 layout 的 radius：星球在屏幕上够大，表面细节才看得见 */
const RENDER_BOOST = 1.18;
const CAMERA_FACTOR = 1.6;
const MAX_PIXEL_RATIO = 2;

/** 入场 1.2s 必须在 ENTRY_DURATION_MS 内收完，所以飞散与错峰都要压在这个预算里 */
const FLY_MS = 620;
const STAR_STAGGER_MS = 12;
const CAMERA_MS = 1000;
const SPARK_DELAY_MS = 520;

const CORE_GEO = new THREE.SphereGeometry(1, 40, 28);
const ATMO_GEO = new THREE.SphereGeometry(1.16, 40, 28);
const SPARK_GEO = new THREE.SphereGeometry(0.5, 10, 8);
const RING_GEO = new THREE.RingGeometry(1.35, 1.95, 96);

interface StarNode {
  star: LayoutStar;
  group: THREE.Group;
  core: THREE.Mesh;
  coreMat: THREE.ShaderMaterial;
  atmo: THREE.Mesh;
  atmoMat: THREE.ShaderMaterial;
  /** 星环只给每个星系停留最久的那颗：读得最久 = 有环 */
  ring: THREE.Mesh | null;
  from: THREE.Vector3;
  target: THREE.Vector3;
  delay: number;
  hover: number;
}

interface OrbitNode {
  line: THREE.Line;
  delay: number;
  count: number;
}

/** 沿参考轨道匀速跑的光点：让「轨道 = 时间轴」有流动感，而不是几条静止的圆 */
interface SparkNode {
  mesh: THREE.Mesh;
  cx: number;
  cz: number;
  radius: number;
  angle: number;
  speed: number;
}

interface LabelNode {
  sprite: THREE.Sprite;
  base: number;
  kind: 'label' | 'halo';
  /** 星系核心辉光复用共享的 glowTexture，不能跟着 dispose */
  disposeMap: boolean;
}

function createGlowTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const gradient = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    gradient.addColorStop(0, 'rgba(255,255,255,0.95)');
    gradient.addColorStop(0.35, 'rgba(255,255,255,0.32)');
    gradient.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, size, size);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

function createLabel(text: string, color: string): { sprite: THREE.Sprite; ratio: number } {
  const fontSize = 44;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  const width = Math.max(180, Array.from(text).length * fontSize + 56);
  canvas.width = width;
  canvas.height = 104;
  if (ctx) {
    ctx.font = `600 ${fontSize}px "PingFang SC", "Microsoft YaHei", system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = color;
    ctx.globalAlpha = 0.9;
    ctx.fillText(text, width / 2, 54);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const material = new THREE.SpriteMaterial({ map: texture, transparent: true, depthWrite: false, opacity: 0 });
  const sprite = new THREE.Sprite(material);
  return { sprite, ratio: width / canvas.height };
}

function createNebula(): THREE.Mesh {
  const material = new THREE.ShaderMaterial({
    vertexShader: NEBULA_VERT,
    fragmentShader: NEBULA_FRAG,
    uniforms: {
      uTintA: { value: new THREE.Color('#2a1030') },
      uTintB: { value: new THREE.Color('#3a2418') },
      uDensity: { value: NEBULA_DENSITY },
      uTime: { value: 0 },
    },
    side: THREE.BackSide,
    transparent: true,
    depthWrite: false,
  });
  // 半径 1180 的内壁球：相机永远在球内，星云就是天空
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1180, 40, 28), material);
  mesh.frustumCulled = false;
  return mesh;
}

function createDust(): THREE.Points {
  const count = 1400;
  const positions = new Float32Array(count * 3);
  const seeds = new Float32Array(count);
  const sizes = new Float32Array(count);
  // 固定种子：每次刷新星位一致，截图可复现
  let seed = 20261203;
  const rand = (): number => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4_294_967_296;
  };
  for (let i = 0; i < count; i += 1) {
    const radius = 120 + rand() * 460;
    const theta = rand() * Math.PI * 2;
    const phi = Math.acos(2 * rand() - 1);
    positions[i * 3] = radius * Math.sin(phi) * Math.cos(theta);
    positions[i * 3 + 1] = radius * Math.cos(phi) * 0.5;
    positions[i * 3 + 2] = radius * Math.sin(phi) * Math.sin(theta);
    seeds[i] = rand();
    sizes[i] = 0.9 + rand() * 2.2;
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 1));
  geometry.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
  const material = new THREE.ShaderMaterial({
    vertexShader: DUST_VERT,
    fragmentShader: DUST_FRAG,
    uniforms: {
      uTime: { value: 0 },
      uPixelRatio: { value: 1 },
      uColor: { value: new THREE.Color('#ffd9b0') },
    },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const points = new THREE.Points(geometry, material);
  points.frustumCulled = false;
  return points;
}

export function createScene3D(container: HTMLElement, callbacks: SceneCallbacks): SceneHandle {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#05060f');

  const size = readSize(container);
  const camera = new THREE.PerspectiveCamera(50, size.width / size.height, 1, 1800);

  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(MAX_PIXEL_RATIO, window.devicePixelRatio || 1));
  renderer.setSize(size.width, size.height, false);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1;
  renderer.domElement.className = 'scene-canvas';
  container.append(renderer.domElement);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.07;
  controls.enablePan = false;
  controls.minDistance = 70;
  controls.minPolarAngle = 0.1;
  controls.maxPolarAngle = Math.PI * 0.47;
  controls.autoRotateSpeed = 0.22;

  // 调试面板读相机方位角用（判断「拖不动」到底是没接收到事件还是被入场动画覆盖）。
  // DEV 是编译期常量，产物里这段会被摇掉。
  if (import.meta.env.DEV) {
    (window as unknown as { __zhpetOrbit?: OrbitControls }).__zhpetOrbit = controls;
  }

  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  const bloomPass = new UnrealBloomPass(
    new THREE.Vector2(size.width, size.height),
    BLOOM_STRENGTH,
    BLOOM_RADIUS,
    BLOOM_THRESHOLD,
  );
  composer.addPass(bloomPass);
  const gradePass = new ShaderPass(GRADE_SHADER);
  composer.addPass(gradePass);
  composer.addPass(new OutputPass());

  const nebula = createNebula();
  scene.add(nebula);
  const dust = createDust();
  scene.add(dust);

  const world = new THREE.Group();
  scene.add(world);

  const glowTexture = createGlowTexture();
  const nodes: StarNode[] = [];
  const coreMeshes: THREE.Mesh[] = [];
  const orbits: OrbitNode[] = [];
  const sparks: SparkNode[] = [];
  const labels: LabelNode[] = [];

  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2(-2, -2);
  let highlightId: string | null = null;
  let hoverId: string | null = null;
  let entryStartedAt = performance.now();
  /**
   * 用户一按下就把相机交还给他：入场那 1s 里每帧都在写 camera.position，
   * 期间拖拽会被整段覆盖，手感就是「拖了完全不动」。
   */
  let userTookOver = false;
  let cameraDistance = 260;
  let disposed = false;
  let timeAcc = 0;
  let lastFrameAt = performance.now();

  // 选中环：面向相机的圆环，套在被点开的星球外圈
  const ringOuter = new THREE.Group();
  const ringMesh = new THREE.Mesh(
    new THREE.RingGeometry(0.94, 1, 72),
    new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.7, side: THREE.DoubleSide, depthWrite: false }),
  );
  ringOuter.add(ringMesh);
  ringOuter.visible = false;
  world.add(ringOuter);

  function disposeChildren(): void {
    for (const node of nodes) {
      world.remove(node.group);
      node.coreMat.dispose();
      node.atmoMat.dispose();
      if (node.ring) (node.ring.material as THREE.Material).dispose();
    }
    nodes.length = 0;
    coreMeshes.length = 0;

    for (const orbit of orbits) {
      world.remove(orbit.line);
      orbit.line.geometry.dispose();
      (orbit.line.material as THREE.Material).dispose();
    }
    orbits.length = 0;

    for (const spark of sparks) {
      world.remove(spark.mesh);
      (spark.mesh.material as THREE.Material).dispose();
    }
    sparks.length = 0;

    for (const label of labels) {
      world.remove(label.sprite);
      if (label.disposeMap) label.sprite.material.map?.dispose();
      label.sprite.material.dispose();
    }
    labels.length = 0;
  }

  function setLayout(layout: SceneLayout): void {
    disposeChildren();
    ringOuter.visible = false;
    hoverId = null;

    for (const galaxy of layout.galaxies) {
      const color = paletteAt(galaxy.palette);
      const base = new THREE.Color(color);
      const origin = new THREE.Vector3(galaxy.x, 0, galaxy.z);

      // 四道参考轨道：内圈 00:00，外圈 24:00。Bloom 会点亮它，所以透明度压得很低
      for (let step = 0; step < 4; step += 1) {
        const radius = 9 + ((32 - 9) * step) / 3;
        const points: THREE.Vector3[] = [];
        for (let i = 0; i <= 96; i += 1) {
          const angle = (i / 96) * Math.PI * 2;
          points.push(new THREE.Vector3(galaxy.x + Math.cos(angle) * radius, 0, galaxy.z + Math.sin(angle) * radius));
        }
        const geometry = new THREE.BufferGeometry().setFromPoints(points);
        geometry.setDrawRange(0, 0);
        const line = new THREE.Line(
          geometry,
          new THREE.LineBasicMaterial({ color: base, transparent: true, opacity: step === 0 ? 0.16 : 0.08, depthWrite: false }),
        );
        world.add(line);
        orbits.push({ line, delay: 100 + step * 70, count: 97 });

        // 每圈两颗光点，一顺一逆，速度和半径都不同，读起来像时间在轨道上流
        for (let k = 0; k < 2; k += 1) {
          const spark = new THREE.Mesh(
            SPARK_GEO,
            new THREE.MeshBasicMaterial({ color: base, transparent: true, opacity: 0.55 }),
          );
          world.add(spark);
          sparks.push({
            mesh: spark,
            cx: galaxy.x,
            cz: galaxy.z,
            radius,
            angle: k * Math.PI + step * 1.1 + galaxy.palette * 0.9,
            speed: (0.16 + step * 0.045) * (k === 0 ? 1 : -0.72),
          });
        }
      }

      // 星系核心：一团很淡的辉光，把五团星球从「漂浮的点」压成「有引力的区域」
      const halo = new THREE.Sprite(
        new THREE.SpriteMaterial({
          map: glowTexture,
          color: base,
          transparent: true,
          opacity: 0,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        }),
      );
      halo.scale.setScalar(52);
      halo.position.set(galaxy.x, -2, galaxy.z);
      world.add(halo);
      labels.push({ sprite: halo, base: 0.1, kind: 'halo', disposeMap: false });

      const label = createLabel(galaxy.section, color);
      label.sprite.scale.set(label.ratio * 8.5, 8.5, 1);
      label.sprite.position.set(galaxy.x, 15, galaxy.z);
      world.add(label.sprite);
      labels.push({ sprite: label.sprite, base: 0.95, kind: 'label', disposeMap: true });

      galaxy.stars.forEach((star, index) => {
        const group = new THREE.Group();
        group.position.copy(origin);

        const coreMat = new THREE.ShaderMaterial({
          vertexShader: STAR_VERT,
          fragmentShader: STAR_FRAG,
          uniforms: {
            uColor: { value: new THREE.Color(color) },
            uEmissive: { value: star.progress },
            uSurface: { value: SURFACE },
            uTime: { value: 0 },
          },
        });
        const core = new THREE.Mesh(CORE_GEO, coreMat);
        group.add(core);

        const atmoMat = new THREE.ShaderMaterial({
          vertexShader: ATMO_VERT,
          fragmentShader: ATMO_FRAG,
          uniforms: {
            uColor: { value: new THREE.Color(color) },
            uIntensity: { value: ATMO_INTENSITY * (0.55 + 0.45 * star.progress) },
            uBoost: { value: 1 },
          },
          transparent: true,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        });
        const atmo = new THREE.Mesh(ATMO_GEO, atmoMat);
        group.add(atmo);

        // 每星系停留最久的那颗戴环：装饰，同时是「今天读得最久」的可视标记。
        // galaxy.stars 已按 dwellMs 降序排过，index 0 就是 Top1
        let ring: THREE.Mesh | null = null;
        if (index === 0) {
          ring = new THREE.Mesh(
            RING_GEO,
            new THREE.ShaderMaterial({
              vertexShader: RING_VERT,
              fragmentShader: RING_FRAG,
              uniforms: {
                uColor: { value: new THREE.Color(color) },
                uOpacity: { value: 0.42 },
              },
              transparent: true,
              depthWrite: false,
              side: THREE.DoubleSide,
              blending: THREE.AdditiveBlending,
            }),
          );
          ring.rotation.x = -Math.PI / 2 + 0.42;
          ring.rotation.z = 0.2;
          group.add(ring);
        }

        world.add(group);
        nodes.push({
          star,
          group,
          core,
          coreMat,
          atmo,
          atmoMat,
          ring,
          from: origin.clone(),
          target: new THREE.Vector3(star.x, 0, star.z),
          delay: index * STAR_STAGGER_MS + galaxy.palette * 40,
          hover: 0,
        });
        coreMeshes.push(core);
        core.userData.starId = star.contentId;
      });
    }

    for (const node of nodes) node.group.scale.setScalar(0.0001);

    const extent = Math.max(48, layout.extent);
    // 1.6 而不是 2.x：让星系团占满画面，四周留白太多会显得空
    cameraDistance = THREE.MathUtils.clamp(extent * CAMERA_FACTOR, 120, 300);
    controls.maxDistance = cameraDistance * 1.7;

    entryStartedAt = performance.now();
    lastFrameAt = entryStartedAt;
    userTookOver = false;

    // 先把相机摆到入场起点：用户若在第一帧就拖，画面不会停在 (0,0,0)
    camera.position.set(0, cameraDistance * 1.45, cameraDistance * 0.9);
    controls.target.set(0, 0, 0);
    camera.lookAt(0, 0, 0);
  }

  function setHighlight(contentId: string | null): void {
    highlightId = contentId;
    ringOuter.visible = Boolean(contentId);
  }

  function resize(): void {
    const next = readSize(container);
    camera.aspect = next.width / next.height;
    camera.updateProjectionMatrix();
    renderer.setSize(next.width, next.height, false);
    composer.setSize(next.width, next.height);
    bloomPass.setSize(next.width, next.height);
    (dust.material as THREE.ShaderMaterial).uniforms.uPixelRatio!.value = Math.min(
      MAX_PIXEL_RATIO,
      window.devicePixelRatio || 1,
    );
  }

  function pick(): LayoutStar | null {
    if (pointer.x < -1) return null;
    raycaster.setFromCamera(pointer, camera);
    const hits = raycaster.intersectObjects(coreMeshes, false);
    const first = hits[0];
    if (!first) return null;
    const id = first.object.userData.starId as string | undefined;
    return nodes.find((node) => node.star.contentId === id)?.star ?? null;
  }

  const onPointerMove = (event: PointerEvent): void => {
    const rect = renderer.domElement.getBoundingClientRect();
    pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
    const star = pick();
    renderer.domElement.style.cursor = star ? 'pointer' : 'grab';
    const nextId = star?.contentId ?? null;
    if (nextId !== hoverId) {
      hoverId = nextId;
      callbacks.onHover(star);
    }
  };

  const onPointerLeave = (): void => {
    pointer.set(-2, -2);
    if (hoverId !== null) {
      hoverId = null;
      callbacks.onHover(null);
    }
  };

  let downAt: { x: number; y: number } | null = null;
  const onPointerDown = (event: PointerEvent): void => {
    downAt = { x: event.clientX, y: event.clientY };
  };
  const onPointerUp = (event: PointerEvent): void => {
    if (!downAt) return;
    const moved = Math.hypot(event.clientX - downAt.x, event.clientY - downAt.y);
    downAt = null;
    // 拖动旋转不该触发选中：位移超过 6px 一律当拖拽
    if (moved > 6) return;
    const star = pick();
    if (star) callbacks.onSelect(star);
  };

  const onContextLost = (event: Event): void => {
    event.preventDefault();
    // WebGL 上下文丢失交给上层切 2D；这里不自己重建，避免两条渲染链同时存在
    callbacks.onFail?.();
  };

  renderer.domElement.addEventListener('pointermove', onPointerMove);
  renderer.domElement.addEventListener('pointerleave', onPointerLeave);
  renderer.domElement.addEventListener('pointerdown', onPointerDown);
  renderer.domElement.addEventListener('pointerup', onPointerUp);
  renderer.domElement.addEventListener('webglcontextlost', onContextLost);

  // OrbitControls 在 pointerdown 时派发 start；用它而不是自己监听 canvas，
  // 才能覆盖触摸、双指等所有起手方式。
  controls.addEventListener('start', () => {
    userTookOver = true;
  });

  const observer = new ResizeObserver(() => resize());
  observer.observe(container);
  resize();

  let raf = 0;
  function frame(): void {
    raf = requestAnimationFrame(frame);
    if (disposed) return;

    const now = performance.now();
    const delta = Math.min(0.05, (now - lastFrameAt) / 1000);
    lastFrameAt = now;
    timeAcc += delta * TIME_SCALE;
    (gradePass.uniforms as { uTime: { value: number } }).uTime.value = timeAcc;

    const elapsed = now - entryStartedAt;

    // 入场：星球从星系中心沿轨道飞散，逐颗错峰（总时长压在 ENTRY_DURATION_MS 内）
    for (const node of nodes) {
      const fly = easeOutCubic((elapsed - node.delay) / FLY_MS);
      node.group.position.lerpVectors(node.from, node.target, fly);

      const hoverTarget = node.star.contentId === hoverId ? 1 : 0;
      node.hover += (hoverTarget - node.hover) * 0.16;
      const grow = fly * (1 + 0.3 * node.hover);
      node.group.scale.setScalar(Math.max(0.0001, node.star.radius * RENDER_BOOST * grow));

      // 自转：每颗转速略不同，避免整齐划一像机械装置
      const spin = timeAcc * (0.06 + (node.star.palette % 4) * 0.012);
      node.core.rotation.y = spin;
      node.atmo.rotation.y = spin;

      node.atmoMat.uniforms.uBoost!.value = 1 + 2.4 * node.hover;
      node.coreMat.uniforms.uTime!.value = timeAcc;
    }

    // 轨道由内向外依次画出
    for (const orbit of orbits) {
      const p = Math.min(1, Math.max(0, (elapsed - orbit.delay) / 480));
      orbit.line.geometry.setDrawRange(0, Math.floor(orbit.count * easeOutCubic(p)));
    }

    // 光点沿轨道匀速跑
    for (const spark of sparks) {
      spark.angle += delta * spark.speed * TIME_SCALE;
      spark.mesh.position.set(
        spark.cx + Math.cos(spark.angle) * spark.radius,
        0.5,
        spark.cz + Math.sin(spark.angle) * spark.radius,
      );
      spark.mesh.visible = elapsed > SPARK_DELAY_MS;
    }

    // 标签晚于星球出现
    const labelP = Math.min(1, Math.max(0, (elapsed - 380) / 480));
    for (const label of labels) {
      label.sprite.material.opacity = label.base * labelP;
    }

    const nebulaMat = nebula.material as THREE.ShaderMaterial;
    nebulaMat.uniforms.uTime!.value = timeAcc;
    nebula.rotation.y = timeAcc * 0.004;
    (dust.material as THREE.ShaderMaterial).uniforms.uTime!.value = timeAcc;

    // 相机：从高空俯冲到 45°，之后交给极慢自动环绕。
    // userTookOver 后不再写相机，否则用户拖到一半会被入场动画拽回去。
    const camP = easeOutCubic((elapsed / CAMERA_MS) * 1);
    if (!userTookOver && camP < 1) {
      controls.autoRotate = false;
      const y = THREE.MathUtils.lerp(cameraDistance * 1.45, cameraDistance * 0.62, camP);
      const z = THREE.MathUtils.lerp(cameraDistance * 0.9, cameraDistance * 1.02, camP);
      camera.position.set(0, y, z);
      camera.lookAt(0, 0, 0);
    } else if (camP >= 1 && !controls.autoRotate) {
      // 自动环绕等入场时间走完再开：正在被用户拖的时候叠加自转，手感会发飘
      controls.autoRotate = true;
    }

    // 选中环：面向相机 + 自转，套在被点开的星球外圈
    const selected = highlightId ? nodes.find((node) => node.star.contentId === highlightId) : undefined;
    if (selected) {
      ringOuter.visible = true;
      ringOuter.position.copy(selected.group.position);
      ringOuter.quaternion.copy(camera.quaternion);
      ringMesh.rotation.z = timeAcc * 0.35;
      ringOuter.scale.setScalar(Math.max(2.6, selected.star.radius * 2.2));
    } else {
      ringOuter.visible = false;
    }

    controls.update();
    composer.render();
  }

  function destroy(): void {
    disposed = true;
    cancelAnimationFrame(raf);
    observer.disconnect();
    renderer.domElement.removeEventListener('pointermove', onPointerMove);
    renderer.domElement.removeEventListener('pointerleave', onPointerLeave);
    renderer.domElement.removeEventListener('pointerdown', onPointerDown);
    renderer.domElement.removeEventListener('pointerup', onPointerUp);
    renderer.domElement.removeEventListener('webglcontextlost', onContextLost);
    controls.dispose();
    disposeChildren();
    ringMesh.geometry.dispose();
    (ringMesh.material as THREE.Material).dispose();
    glowTexture.dispose();
    (nebula.material as THREE.ShaderMaterial).dispose();
    nebula.geometry.dispose();
    (dust.material as THREE.ShaderMaterial).dispose();
    dust.geometry.dispose();
    composer.dispose();
    renderer.dispose();
    renderer.domElement.remove();
  }

  raf = requestAnimationFrame(frame);

  return { kind: '3d', setLayout, setHighlight, resize, destroy };
}
