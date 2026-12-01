import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { LayoutStar, SceneLayout } from './layout';
import { paletteAt } from './palette';
import { easeOutCubic, ENTRY_DURATION_MS, readSize, type SceneCallbacks, type SceneHandle } from './types';

/**
 * 3D 星系（T4-4）。
 *
 * 只消费 SceneLayout：分区是星系、帖子是星球、半径 ∝ 停留、亮度 ∝ 完读率、轨道 = 当日时间轴。
 * 入场 1.2s 内完成；鼠标拾取用 Raycaster，命中反馈是放大 + 选中环 + HTML 详情卡。
 * 这里 MUST NOT 读 storage / 聚合：换 2D 时这一层整个换掉，数据层不动。
 */

const STAR_GEOMETRY = new THREE.SphereGeometry(1, 20, 14);
const MAX_PIXEL_RATIO = 2;

function createGlowTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const gradient = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    gradient.addColorStop(0, 'rgba(255,255,255,0.95)');
    gradient.addColorStop(0.35, 'rgba(255,255,255,0.35)');
    gradient.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, size, size);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

function createLabelTexture(text: string, color: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  const padding = 24;
  const fontSize = 40;
  const ctx = canvas.getContext('2d');
  const width = Math.max(160, Array.from(text).length * fontSize + padding * 2);
  canvas.width = width;
  canvas.height = 96;
  if (ctx) {
    ctx.font = `600 ${fontSize}px "PingFang SC", "Microsoft YaHei", system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = color;
    ctx.globalAlpha = 0.85;
    ctx.fillText(text, width / 2, 48);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

/** 背景星尘用固定种子：每次刷新星位一致，截图可复现 */
function createStarDust(): THREE.Points {
  const count = 900;
  const positions = new Float32Array(count * 3);
  let seed = 20261203;
  const rand = (): number => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4_294_967_296;
  };
  for (let i = 0; i < count; i += 1) {
    const radius = 160 + rand() * 420;
    const theta = rand() * Math.PI * 2;
    const phi = Math.acos(2 * rand() - 1);
    positions[i * 3] = radius * Math.sin(phi) * Math.cos(theta);
    positions[i * 3 + 1] = radius * Math.cos(phi) * 0.55;
    positions[i * 3 + 2] = radius * Math.sin(phi) * Math.sin(theta);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  const material = new THREE.PointsMaterial({
    color: 0x9fb6ff,
    size: 1.4,
    transparent: true,
    opacity: 0.55,
    sizeAttenuation: true,
    depthWrite: false,
  });
  return new THREE.Points(geometry, material);
}

export function createScene3D(container: HTMLElement, callbacks: SceneCallbacks): SceneHandle {
  const scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2(0x05060f, 0.0022);

  const size = readSize(container);
  const camera = new THREE.PerspectiveCamera(52, size.width / size.height, 1, 1600);
  camera.position.set(0, 150, 250);

  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(MAX_PIXEL_RATIO, window.devicePixelRatio || 1));
  renderer.setSize(size.width, size.height, false);
  renderer.setClearColor(0x000000, 0);
  renderer.domElement.className = 'scene-canvas';
  container.append(renderer.domElement);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.enablePan = false;
  controls.minDistance = 70;
  controls.maxDistance = 460;
  controls.minPolarAngle = 0.15;
  controls.maxPolarAngle = Math.PI * 0.46;

  const world = new THREE.Group();
  scene.add(world);
  scene.add(createStarDust());

  const glowTexture = createGlowTexture();
  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2(-2, -2);
  const meshes: THREE.Mesh[] = [];
  let starById = new Map<string, LayoutStar>();
  let highlightId: string | null = null;
  let hoverId: string | null = null;
  let entryStartedAt = performance.now();
  let cameraDistance = 250;
  let disposed = false;

  // 选中环：一颗星球被点开时套在它外面，避免只靠放大判断「选中了谁」
  const selectionRing = new THREE.Mesh(
    new THREE.RingGeometry(1, 1.08, 64),
    new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.75, side: THREE.DoubleSide, depthWrite: false }),
  );
  selectionRing.rotation.x = -Math.PI / 2;
  selectionRing.visible = false;
  world.add(selectionRing);

  function disposeChildren(): void {
    for (const mesh of meshes) {
      world.remove(mesh);
      mesh.material instanceof THREE.Material && mesh.material.dispose();
      const glow = mesh.userData.glow as THREE.Sprite | undefined;
      if (glow) {
        world.remove(glow);
        glow.material.dispose();
      }
    }
    meshes.length = 0;
    for (const child of [...world.children]) {
      if (child === selectionRing) continue;
      world.remove(child);
      if (child instanceof THREE.Mesh || child instanceof THREE.Line || child instanceof THREE.Sprite) {
        child.geometry?.dispose?.();
        const material = child.material;
        const materials = Array.isArray(material) ? material : material ? [material] : [];
        for (const item of materials) {
          const map = (item as { map?: THREE.Texture | null }).map;
          map?.dispose();
          item.dispose();
        }
      }
    }
  }

  function addOrbits(galaxyX: number, galaxyZ: number, color: string): void {
    // 四道同心轨道对应 00/08/16/24 点，让「轨道 = 时间轴」在画面上可读
    for (let step = 0; step <= 3; step += 1) {
      const radius = 9 + ((32 - 9) * step) / 3;
      const points: THREE.Vector3[] = [];
      for (let i = 0; i <= 96; i += 1) {
        const angle = (i / 96) * Math.PI * 2;
        points.push(new THREE.Vector3(galaxyX + Math.cos(angle) * radius, 0, galaxyZ + Math.sin(angle) * radius));
      }
      const geometry = new THREE.BufferGeometry().setFromPoints(points);
      const material = new THREE.LineBasicMaterial({ color, transparent: true, opacity: step === 0 ? 0.28 : 0.13 });
      world.add(new THREE.Line(geometry, material));
    }
  }

  function addLabel(text: string, x: number, z: number, color: string): void {
    const texture = createLabelTexture(text, color);
    const material = new THREE.SpriteMaterial({ map: texture, transparent: true, depthWrite: false, opacity: 0.9 });
    const sprite = new THREE.Sprite(material);
    const ratio = texture.image.width / texture.image.height;
    sprite.scale.set(ratio * 9, 9, 1);
    sprite.position.set(x, 11, z);
    world.add(sprite);
  }

  function setLayout(layout: SceneLayout): void {
    disposeChildren();
    starById = new Map(layout.stars.map((star) => [star.contentId, star]));
    selectionRing.visible = false;

    for (const galaxy of layout.galaxies) {
      const color = paletteAt(galaxy.palette);
      addOrbits(galaxy.x, galaxy.z, color);
      addLabel(galaxy.section, galaxy.x, galaxy.z, color);

      for (const star of galaxy.stars) {
        const mesh = new THREE.Mesh(
          STAR_GEOMETRY,
          new THREE.MeshBasicMaterial({
            color: new THREE.Color(color).multiplyScalar(star.brightness),
            transparent: true,
            opacity: 0.75 + 0.25 * star.progress,
          }),
        );
        mesh.position.set(star.x, 0, star.z);
        mesh.scale.setScalar(star.radius);
        mesh.userData.star = star;
        world.add(mesh);
        meshes.push(mesh);

        const glowMaterial = new THREE.SpriteMaterial({
          map: glowTexture,
          color: new THREE.Color(color),
          transparent: true,
          opacity: 0.28 + 0.42 * star.brightness,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        });
        const glow = new THREE.Sprite(glowMaterial);
        glow.position.copy(mesh.position);
        glow.scale.setScalar(star.radius * 7);
        world.add(glow);
        mesh.userData.glow = glow;
      }
    }

    const extent = Math.max(48, layout.extent);
    // 2.3 倍是实拍调出来的：再近星系会顶到画面边缘，再远星球就只剩几个点
    cameraDistance = THREE.MathUtils.clamp(extent * 2.3, 150, 380);
    controls.maxDistance = cameraDistance * 1.6;
    entryStartedAt = performance.now();
    world.scale.setScalar(0.82);
  }

  function setHighlight(contentId: string | null): void {
    highlightId = contentId;
    const star = contentId ? starById.get(contentId) : undefined;
    if (star) {
      selectionRing.visible = true;
      selectionRing.position.set(star.x, 0.2, star.z);
      selectionRing.scale.setScalar(Math.max(2.6, star.radius * 2.1));
    } else {
      selectionRing.visible = false;
    }
  }

  function hitTestPointer(): LayoutStar | null {
    raycaster.setFromCamera(pointer, camera);
    const hits = raycaster.intersectObjects(meshes, false);
    const first = hits[0];
    if (!first) return null;
    return (first.object.userData.star as LayoutStar | undefined) ?? null;
  }

  const onPointerMove = (event: PointerEvent): void => {
    const rect = renderer.domElement.getBoundingClientRect();
    pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
    const star = hitTestPointer();
    const nextId = star?.contentId ?? null;
    renderer.domElement.style.cursor = star ? 'pointer' : 'grab';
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
    const star = hitTestPointer();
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

  const observer = new ResizeObserver(() => resize());
  observer.observe(container);

  function resize(): void {
    const next = readSize(container);
    camera.aspect = next.width / next.height;
    camera.updateProjectionMatrix();
    renderer.setSize(next.width, next.height, false);
  }

  let raf = 0;
  function frame(): void {
    raf = requestAnimationFrame(frame);
    if (disposed) return;

    const elapsed = (performance.now() - entryStartedAt) / ENTRY_DURATION_MS;
    const eased = easeOutCubic(elapsed);
    if (elapsed < 1) {
      const scale = 0.82 + 0.18 * eased;
      world.scale.setScalar(scale);
      camera.position.y = THREE.MathUtils.lerp(cameraDistance * 1.05, cameraDistance * 0.58, eased);
      camera.position.z = THREE.MathUtils.lerp(cameraDistance * 1.5, cameraDistance, eased);
      camera.lookAt(0, 0, 0);
    }

    for (const mesh of meshes) {
      const star = mesh.userData.star as LayoutStar;
      const target = star.contentId === highlightId ? 1.55 : star.contentId === hoverId ? 1.28 : 1;
      const next = THREE.MathUtils.lerp(mesh.scale.x / star.radius, target, 0.18);
      mesh.scale.setScalar(star.radius * next);
      const glow = mesh.userData.glow as THREE.Sprite | undefined;
      if (glow) {
        glow.scale.setScalar(star.radius * 7 * (0.9 + 0.2 * next));
      }
    }

    if (selectionRing.visible) {
      selectionRing.rotation.z += 0.004;
    }

    controls.update();
    renderer.render(scene, camera);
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
    glowTexture.dispose();
    renderer.dispose();
    renderer.domElement.remove();
  }

  raf = requestAnimationFrame(frame);

  return { kind: '3d', setLayout, setHighlight, resize, destroy };
}
