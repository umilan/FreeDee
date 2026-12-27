// Walk mode's broken-off pieces drawn together: one BatchedMesh per material (and kind of points) instead of a mesh
// per piece, so a break of 300 pieces costs a few draw calls, not 300 (phones notice). Each piece is one geometry +
// one instance in its batch; its place is set every frame (setMatrixAt). The batches grow when full (after packing
// away the space of removed pieces first). A material a batch can't draw (custom shaders) keeps a mesh per piece.
import * as THREE from 'three';

const START_PIECES = 128, START_POINTS = 24000; // a batch's first size (it doubles when needed)
const BATCHABLE = ['isMeshStandardMaterial', 'isMeshPhysicalMaterial', 'isMeshLambertMaterial', 'isMeshPhongMaterial', 'isMeshBasicMaterial', 'isMeshToonMaterial', 'isMeshMatcapMaterial', 'isMeshNormalMaterial'];

export class PieceBatches {
  /** group: where the batches (and unbatchable pieces) are drawn. */
  constructor(group) { this.group = group; this.batches = new Map(); }

  /** Draw geometry (non-indexed, around its centre) with material: returns { set(matrix), remove() }. */
  add(geometry, material) {
    if (geometry.index || !BATCHABLE.some((k) => material?.[k]) || material.isShaderMaterial) return this.plain(geometry, material);
    const key = `${material.uuid}|${Object.keys(geometry.attributes).sort().map((k) => `${k}${geometry.attributes[k].itemSize}`).join(',')}`;
    let b = this.batches.get(key);
    if (!b) {
      b = new THREE.BatchedMesh(START_PIECES, START_POINTS, 0, material);
      b.name = 'Shattered pieces (batched)';
      b.frustumCulled = false; // (its pieces move: each is culled on its own — perObjectFrustumCulled)
      b.castShadow = b.receiveShadow = true;
      b.userData.noCollide = true; b.userData.shard = true;
      b.live = 0;
      this.batches.set(key, b);
      this.group.add(b);
    }
    const n = geometry.attributes.position.count;
    this.room(b, n);
    const gid = b.addGeometry(geometry), iid = b.addInstance(gid);
    b.live++;
    return {
      set: (m) => b.setMatrixAt(iid, m),
      remove: () => { b.deleteGeometry(gid); b.live--; },
    };
  }

  /** Make room in batch b for a piece of n points: pack away removed pieces' space, then grow if still short. */
  room(b, n) {
    const freeIds = () => b._availableInstanceIds.length + b.maxInstanceCount - b._instanceInfo.length;
    if (b._nextVertexStart + n <= b._maxVertexCount && freeIds() > 0) return;
    if (b._geometryInitialized) b.optimize();
    if (b._nextVertexStart + n > b._maxVertexCount) b.setGeometrySize(Math.max(b._maxVertexCount * 2, b._nextVertexStart + n * 2), 0);
    if (freeIds() <= 0) b.setInstanceCount(b.maxInstanceCount * 2);
  }

  /** A piece whose material a batch can't draw: its own mesh, as before. */
  plain(geometry, material) {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    Object.assign(mesh.userData, { shard: true, noCollide: true });
    this.group.add(mesh);
    return { set: (m) => { mesh.matrix.copy(m); mesh.matrixWorldNeedsUpdate = true; }, remove: () => mesh.removeFromParent() };
  }

  /** Leaving walk mode: every batch away. */
  clear() {
    for (const b of this.batches.values()) { b.removeFromParent(); b.dispose(); }
    this.batches.clear();
  }
}
