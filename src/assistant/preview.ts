import * as THREE from 'three';
import type { PartMesh } from '../kernel/protocol';

// Render the candidate without ever replacing the scene used for picking and autosave.
export function thumbnail(parts: PartMesh[]) {
  if (!parts.length) return;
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
    for (const p of parts) {
      if (p.hidden) continue;
      const geom = new THREE.BufferGeometry();
      geom.setAttribute('position', new THREE.BufferAttribute(p.positions, 3));
      geom.setAttribute('normal', new THREE.BufferAttribute(p.normals, 3));
      geom.setIndex(new THREE.BufferAttribute(p.indices, 1));
      group.add(new THREE.Mesh(geom, new THREE.MeshStandardMaterial({
        color: p.color, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
      })));
      const lines = new THREE.BufferGeometry();
      lines.setAttribute('position', new THREE.BufferAttribute(p.edgePositions, 3));
      group.add(new THREE.LineSegments(lines, new THREE.LineBasicMaterial({ color: 0x344b65 })));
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
    renderer.render(scene, camera);
    return renderer.domElement.toDataURL();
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
