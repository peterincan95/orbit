// One full-screen triangle, drawn with any shader.
import {
  BufferAttribute, BufferGeometry, Camera, GLSL3, Mesh, NoBlending, RawShaderMaterial, Scene,
  type IUniform, type ShaderMaterialParameters, type WebGLRenderer, type WebGLRenderTarget,
} from "three";

const VERTEX = /* glsl */ `
precision highp float;
in vec3 position;
out vec2 uv;
void main() {
  uv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

const triangle = new BufferGeometry();
triangle.setAttribute("position", new BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
const camera = new Camera();

export class Pass {
  readonly material: RawShaderMaterial;
  readonly mesh: Mesh;
  private scene = new Scene();

  constructor(fragmentShader: string, readonly uniforms: Record<string, IUniform>, options: ShaderMaterialParameters = {}) {
    this.material = new RawShaderMaterial({
      glslVersion: GLSL3, vertexShader: VERTEX, fragmentShader, uniforms,
      depthTest: false, depthWrite: false, blending: NoBlending, ...options,
    });
    this.mesh = new Mesh(triangle, this.material);
    this.mesh.frustumCulled = false;
    this.scene.add(this.mesh);
  }

  render(renderer: WebGLRenderer, target: WebGLRenderTarget | null) {
    renderer.setRenderTarget(target);
    renderer.render(this.scene, camera);
  }

  dispose() {
    this.material.dispose();
  }
}
