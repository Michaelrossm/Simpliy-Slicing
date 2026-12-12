// Druckplattentextur und Bettmodell des Herstellers: reine Anzeige, ohne Treffer- oder Kollisionsprüfung.
import * as THREE from '../vendor/build/three.module.js';
import {STLLoader} from '../vendor/addons/loaders/STLLoader.js';

const MAX_PIXELS = 1024; // längste Texturkante: rund 5 MB Grafikspeicher
const NEUTRAL = 0x90969c, DARK = 0x35383c;
const none = () => {};

/** Beschädigte Dateien ergeben leere oder unendliche Netze; die werden nicht gezeigt. */
export function usableModel(geometry) {
  const box = geometry.boundingBox, count = geometry.attributes.position?.count || 0;
  return count >= 3 && [box.min, box.max].every(p => [p.x, p.y, p.z].every(v => Number.isFinite(v) && Math.abs(v) < 1e5));
}

// Herstellergrafiken nur zeigen, wenn sie zum eingestellten Bett passen (sonst wären sie verzerrt oder ragten weit über).
export const textureFits = (bed, width, height) => width > 0 && height > 0 && Math.abs((width / height) / ((bed.maxX - bed.minX) / (bed.maxY - bed.minY)) - 1) <= 0.04;
/** Die Bettmodelle sind 0–30 mm breiter als die Druckfläche (gemessen an den mitgelieferten Modellen). */
export const modelFits = (bed, modelWidth) => { const extra = modelWidth - (bed.maxX - bed.minX); return extra >= -6 && extra <= 30; };

export class BedDecor {
  constructor(redraw) {
    this.redraw = redraw;
    this.changed = none; // Oberfläche: welche Grafiken es gibt, hat sich geändert
    this.available = '';
    this.group = new THREE.Group();
    this.show = {texture: true, model: true};
    this.version = 0;
    this.data = null;
    this.parts = {};
  }

  /** Neues Bett: `plate` und `grid` sind die neutralen Objekte, die bei sichtbarer Textur zurücktreten. */
  setBed(bed, plate, grid) {
    this.bed = bed;
    this.plate = plate;
    this.grid = grid;
    this.build();
  }

  /** @param data {{texture: string|null, model: string|null, customModel: boolean}|null} */
  set(data) {
    if (data === this.data) return;
    this.data = data;
    this.build();
  }

  visible(texture, model) {
    if (this.show.texture === texture && this.show.model === model) return;
    this.show = {texture, model};
    this.apply();
  }

  clear() {
    for (const mesh of [...this.group.children]) {
      this.group.remove(mesh);
      mesh.geometry.dispose();
      mesh.material.map?.dispose();
      mesh.material.dispose();
    }
    this.parts = {};
  }

  build() {
    const version = ++this.version;
    this.clear();
    this.apply();
    if (!this.bed || !this.data) return;
    // Passt das Modell des Herstellers nicht zum Bett, gilt das auch für seine Textur (gleiches Seitenverhältnis reicht nicht).
    const fits = !this.data.model || this.addModel(this.data.model, this.data.customModel) || !!this.data.customModel;
    if (this.data.texture && (fits || this.data.customTexture)) this.addTexture(this.data.texture, this.data.customTexture, version);
    this.apply();
  }

  addModel(base64, custom) {
    let geometry;
    try {
      geometry = new STLLoader().parse(Uint8Array.from(atob(base64), c => c.charCodeAt(0)).buffer);
    } catch (e) {
      console.warn('Bettmodell nicht lesbar', e);
      return false;
    }
    geometry.computeBoundingBox();
    if (!usableModel(geometry)) { console.warn('Bettmodell ohne verwertbare Dreiecke'); geometry.dispose(); return false; }
    if (!custom && !modelFits(this.bed, geometry.boundingBox.max.x - geometry.boundingBox.min.x)) { geometry.dispose(); return false; }
    const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({color: 0x4a4d52, roughness: 0.75, metalness: 0.1, flatShading: true, side: THREE.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 2}));
    // Der Nullpunkt der Bettmodelle ist die Mitte der Druckfläche.
    const {minX, maxX, minY, maxY} = this.bed;
    mesh.position.set((minX + maxX) / 2, (minY + maxY) / 2, custom ? -0.2 : -0.15);
    mesh.raycast = none;
    this.parts.model = mesh;
    this.group.add(mesh);
    return true;
  }

  addTexture(url, custom, version) {
    const image = new Image();
    image.onload = () => {
      if (version !== this.version || (!custom && !textureFits(this.bed, image.naturalWidth, image.naturalHeight))) return;
      const {minX, maxX, minY, maxY, points} = this.bed;
      const width = maxX - minX, depth = maxY - minY, scale = MAX_PIXELS / Math.max(width, depth);
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(depth * scale));
      canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
      const texture = new THREE.CanvasTexture(canvas);
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.anisotropy = 4;
      const shape = new THREE.Shape(points.map(p => new THREE.Vector2(p[0], p[1])));
      const geometry = new THREE.ShapeGeometry(shape);
      const position = geometry.attributes.position, uv = geometry.attributes.uv;
      for (let i = 0; i < position.count; i++) uv.setXY(i, (position.getX(i) - minX) / width, (position.getY(i) - minY) / depth);
      const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({map: texture, transparent: true, depthWrite: false}));
      mesh.position.z = -0.04;
      mesh.raycast = none;
      this.parts.texture = mesh;
      this.group.add(mesh);
      this.apply();
    };
    image.onerror = () => console.warn('Druckplattentextur nicht lesbar');
    image.src = url;
  }

  apply() {
    const textured = !!this.parts.texture && this.show.texture;
    if (this.parts.texture) this.parts.texture.visible = textured;
    if (this.parts.model) this.parts.model.visible = this.show.model;
    this.plate?.material.color.setHex(textured ? DARK : NEUTRAL);
    for (const lines of this.grid || []) lines.visible = !textured;
    const available = Object.keys(this.parts).sort().join();
    if (available !== this.available) { this.available = available; queueMicrotask(this.changed); }
    this.redraw();
  }
}
