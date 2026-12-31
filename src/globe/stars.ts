// Faint background stars, the same every time.
import { AdditiveBlending, BufferAttribute, BufferGeometry, GLSL3, Points, RawShaderMaterial } from "three";
import { CONFIG } from "../config.js";

const MAX = 8000;

export class Stars {
  readonly points: Points<BufferGeometry, RawShaderMaterial>;

  constructor() {
    let seed = 7;
    const random = () => {   // mulberry32
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const position = new Float32Array(MAX * 3), look = new Float32Array(MAX * 2);
    for (let i = 0; i < MAX; i++) {
      const z = random() * 2 - 1, a = random() * Math.PI * 2, s = Math.sqrt(1 - z * z);
      position.set([s * Math.cos(a), z, s * Math.sin(a)], i * 3);
      look.set([Math.min(8, 0.12 / Math.pow(random() + 0.004, 0.8)), random()], i * 2);   // brightness, warmth
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new BufferAttribute(position, 3));
    geometry.setAttribute("look", new BufferAttribute(look, 2));
    this.points = new Points(geometry, new RawShaderMaterial({
      glslVersion: GLSL3, transparent: true, depthTest: false, depthWrite: false, blending: AdditiveBlending,
      uniforms: { size: { value: 1 }, brightness: { value: 1 } },
      vertexShader: /* glsl */ `
        precision highp float;
        in vec3 position;
        in vec2 look;
        uniform mat4 modelViewMatrix, projectionMatrix;
        uniform float size, brightness;
        out vec3 tint;
        void main() {
          gl_Position = projectionMatrix * vec4(mat3(modelViewMatrix) * position, 1.0);
          gl_Position.z = 0.0;
          gl_PointSize = size + 1.0;
          tint = mix(vec3(0.75, 0.86, 1.0), vec3(1.0, 0.86, 0.7), look.y) * look.x * brightness;
        }`,
      fragmentShader: /* glsl */ `
        precision highp float;
        in vec3 tint;
        uniform float size;
        out vec4 color;
        void main() {
          float r = length(gl_PointCoord - 0.5) * (size + 1.0);
          color = vec4(tint * (1.0 - smoothstep(size * 0.5 - 0.5, size * 0.5 + 0.5, r)), 1.0);
        }`,
    }));
    this.points.frustumCulled = false;
    this.points.renderOrder = 0;
  }

  /** Turns the sky: the Earth's angle against the stars, in degrees */
  turnTo(angle: number) {
    this.points.rotation.y = (-angle * Math.PI) / 180;
    this.points.updateMatrixWorld();
  }

  refresh(pixelRatio: number) {
    const { uniforms } = this.points.material;
    uniforms.size.value = Math.max(0.5, CONFIG.stars.size * pixelRatio);
    uniforms.brightness.value = CONFIG.stars.brightness;
    this.points.geometry.setDrawRange(0, Math.min(MAX, Math.round(CONFIG.stars.count)));
    this.points.visible = CONFIG.stars.brightness > 0;
  }
}
