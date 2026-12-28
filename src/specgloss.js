// glTF materials in the older specular-glossiness workflow (KHR_materials_pbrSpecularGlossiness): three.js dropped
// them, and the loader then made such a material white and fully metallic with no texture (dark, untextured —
// older Sketchfab downloads are full of them). This GLTFLoader plugin turns them into MeshPhysicalMaterial:
// diffuse colour / texture as the base colour, specular colour / texture as specular colour, roughness from the
// glossiness, metalness 0 (normal, emissive, occlusion maps and transparency the loader reads as usual).
import * as THREE from 'three';

const NAME = 'KHR_materials_pbrSpecularGlossiness';

/** The GLTFLoader plugin (loader.register((parser) => new SpecGloss(parser))). */
export class SpecGloss {
  constructor(parser) { this.parser = parser; this.name = NAME; }

  /** The material's specular-glossiness part, if it has one. */
  ext(i) { return this.parser.json.materials?.[i]?.extensions?.[NAME] || null; }

  /** A specular-glossiness material is made as MeshPhysicalMaterial (it has a specular colour). */
  getMaterialType(i) { return this.ext(i) ? THREE.MeshPhysicalMaterial : null; }

  /** Its colours and textures (after the loader's metallic-roughness defaults: they are replaced). */
  extendMaterialParams(i, p) {
    const e = this.ext(i);
    if (!e) return Promise.resolve();
    const pending = [];
    const d = Array.isArray(e.diffuseFactor) ? e.diffuseFactor : [1, 1, 1, 1];
    p.color = new THREE.Color().setRGB(d[0], d[1], d[2], THREE.LinearSRGBColorSpace);
    p.opacity = d[3] ?? 1;
    if (e.diffuseTexture) pending.push(this.parser.assignTexture(p, 'map', e.diffuseTexture, THREE.SRGBColorSpace));
    p.metalness = 0; // (the loader's default without pbrMetallicRoughness is 1: a dark mirror)
    delete p.metalnessMap; delete p.roughnessMap; // (a fallback's metallic-roughness texture means nothing here)
    p.roughness = 1 - (e.glossinessFactor ?? 1);
    const sp = Array.isArray(e.specularFactor) ? e.specularFactor : [1, 1, 1];
    p.specularColor = new THREE.Color().setRGB(sp[0], sp[1], sp[2], THREE.LinearSRGBColorSpace);
    p.specularIntensity = 1;
    if (e.specularGlossinessTexture) {
      pending.push(this.parser.assignTexture(p, 'specularColorMap', e.specularGlossinessTexture, THREE.SRGBColorSpace));
      if (e.glossinessFactor == null) p.roughness = 0.5; // (the glossiness is in the texture's alpha, which three.js can't read as roughness: a middle value)
    }
    return Promise.all(pending);
  }
}
