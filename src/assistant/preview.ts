import * as THREE from 'three';
import { colorPartGeometry } from '../viewport/engine';
import { partEdges } from '../viewport/partEdges';
import type { Entry, studioChanges } from './changes';

type Changes = ReturnType<typeof studioChanges>;
export interface Highlight {
  targets: Map<Entry,string[]>;
  draw(ctx: CanvasRenderingContext2D, ids: string[]): void;
}

// Keep only the projection and triangles for this proposal. No live WebGL context
// is needed to trace a body, including one occluded or removed in the final view.
function overlay({ meshes, removed, targets }: Changes, camera: THREE.Camera): Highlight {
  const projection = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse);
  const deletedIds = new Set(removed.map(p => p.id));
  const shapes = new Map([...meshes,...removed].filter(p => !p.hidden).map(p => [p.id, {
    positions:p.positions, indices:p.indices, deleted:deletedIds.has(p.id),
  }]));
  return { targets, draw(ctx, ids) {
    const point = new THREE.Vector3();
    for (const id of ids) {
      const shape = shapes.get(id);
      if (!shape) continue;
      const { positions, indices, deleted } = shape;
      const xy = new Float32Array(positions.length / 3 * 2);
      for (let i = 0, j = 0; i < positions.length; i += 3) {
        point.fromArray(positions,i).applyMatrix4(projection);
        xy[j++] = (1 + point.x) * ctx.canvas.width / 2;
        xy[j++] = (1 - point.y) * ctx.canvas.height / 2;
      }
      ctx.fillStyle = deleted ? '#e33c39' : '#ff7800';
      // Give every projected triangle the same winding, so the front and back
      // of a solid don't cancel each other. Bound the size of each canvas path.
      ctx.beginPath();
      for (let i = 0; i < indices.length; i += 3) {
        if (i && i % 12000 === 0) { ctx.fill(); ctx.beginPath(); }
        const a = indices[i]*2;
        let b = indices[i+1]*2, c = indices[i+2]*2;
        if ((xy[b]-xy[a])*(xy[c+1]-xy[a+1]) < (xy[c]-xy[a])*(xy[b+1]-xy[a+1])) [b,c] = [c,b];
        ctx.moveTo(xy[a],xy[a+1]);
        ctx.lineTo(xy[b],xy[b+1]);
        ctx.lineTo(xy[c],xy[c+1]);
        ctx.closePath();
      }
      ctx.fill();
    }
  } };
}

// Render the candidate without ever replacing the scene used for picking and autosave.
export function thumbnail(changes: Changes) {
  const { meshes:parts, changed, removed } = changes;
  const visible = parts.filter(p => !p.hidden);
  const focus = visible.some(p => changed.has(p.id)) || removed.some(p => !p.hidden);
  if (!visible.length) return;
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  const scene = new THREE.Scene();
  const group = new THREE.Group();
  try {
    renderer.setSize(600, 320);
    renderer.setClearColor(0xf5f8fc);
    scene.add(group, new THREE.HemisphereLight(0xffffff, 0xd7e2f3, 1.5));
    const light = new THREE.DirectionalLight(0xffffff, 2.2);
    light.position.set(3, -4, 7);
    scene.add(light);
    for (const p of visible) {
      const muted = focus && !changed.has(p.id);
      const geom = new THREE.BufferGeometry();
      geom.setAttribute('position', new THREE.BufferAttribute(p.positions, 3));
      geom.setAttribute('normal', new THREE.BufferAttribute(p.normals, 3));
      geom.setIndex(new THREE.BufferAttribute(p.indices, 1));
      if (!muted) colorPartGeometry(geom, p);
      const material = muted ? new THREE.MeshStandardMaterial({
        color:0x8997a8, emissive:0xbbc4cd,
      }) : new THREE.MeshStandardMaterial({
        color: p.faceColors ? '#ffffff' : p.color, vertexColors: !!p.faceColors,
      });
      material.setValues({ side:THREE.DoubleSide, polygonOffset:true, polygonOffsetFactor:1, polygonOffsetUnits:1 });
      group.add(new THREE.Mesh(geom, material));
      const lines = new THREE.BufferGeometry();
      lines.setAttribute('position', new THREE.BufferAttribute(partEdges(p).segs, 3));
      group.add(new THREE.LineSegments(lines, new THREE.LineBasicMaterial({ color: muted ? 0xaab7c4 : 0x344b65 })));
    }
    const box = new THREE.Box3().setFromObject(group);
    if (box.isEmpty()) return;
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3()).length() * 0.55;
    const w = size * 600 / 320;
    const camera = new THREE.OrthographicCamera(-w, w, size, -size, 0, size * 10);
    camera.position.set(2, -3, 2).multiplyScalar(size).add(center);
    camera.up.set(0, 0, 1);
    camera.lookAt(center);
    // Fit the projected model rather than the diagonal of its bounding box.
    camera.updateMatrixWorld();
    const bounds = new THREE.Box3();
    const point = new THREE.Vector3();
    for (const p of [...visible,...removed]) {
      if (p.hidden) continue;
      for (let i = 0; i < p.positions.length; i += 3)
        bounds.expandByPoint(point.fromArray(p.positions,i).applyMatrix4(camera.matrixWorldInverse));
    }
    const mid = bounds.getCenter(new THREE.Vector3());
    const span = bounds.getSize(new THREE.Vector3());
    const half = Math.max(span.x * 320 / 600, span.y) * .56;
    camera.left = mid.x - half * 600 / 320;
    camera.right = mid.x + half * 600 / 320;
    camera.bottom = mid.y - half;
    camera.top = mid.y + half;
    camera.updateProjectionMatrix();
    renderer.render(scene, camera);
    // Leave space for the operation list in the same history request.
    for (const quality of [.93, .8, .6, .4]) {
      const image = renderer.domElement.toDataURL('image/jpeg', quality);
      if (image.length < 95000) return { image, highlight:overlay(changes,camera) };
    }
  } finally {
    for (const obj of group.children) {
      if (obj instanceof THREE.Mesh || obj instanceof THREE.LineSegments) {
        obj.geometry.dispose();
        obj.material.dispose();
      }
    }
    renderer.dispose();
    renderer.forceContextLoss();
  }
}
