import * as THREE from "three";
import { newCanvas, rng } from "./drawing.js";
import { FoldedNote, type NoteContent } from "./folded-note.js";

/** Lights that stand close together act as one soft window, so shadows blur with distance. */
const LIGHTS = 8;

/** Free space around the note, as parts of the picture. */
export interface Margins {
  top: number;
  bottom: number;
  side: number;
}

/** A coloured table with a camera above it. Notes lie on `root`. */
export class Table {
  readonly root = new THREE.Group();
  readonly color = new THREE.Color();
  margins: Margins = { top: 0.06, bottom: 0.06, side: 0.08 };
  /** How close the camera may come. */
  closest = 2;

  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(22, 1, 0.1, 40);
  private readonly floor: THREE.MeshLambertMaterial;
  private readonly reflections: THREE.Texture;

  constructor(
    readonly canvas: HTMLCanvasElement,
    options: { keepsPicture?: boolean; isCutOut?: boolean } = {},
  ) {
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: options.isCutOut ?? false,
      preserveDrawingBuffer: options.keepsPicture ?? false,
    });
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.reflections = this.photograph(photoStudio());
    this.floor = options.isCutOut
      ? onlyShadows()
      : new THREE.MeshLambertMaterial({ map: floorTexture(), dithering: true });
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(9, 9), this.floor);
    floor.receiveShadow = true;
    const sky = new THREE.HemisphereLight("#f4f6ff", "#f4f6ff", 0.95);
    this.scene.add(sky, floor, this.root, ...windowLights());
  }

  newNote(content: NoteContent, isNarrow = false): FoldedNote {
    const sharpness = this.renderer.capabilities.getMaxAnisotropy();
    return new FoldedNote(content, { reflections: this.reflections, sharpness }, isNarrow);
  }

  resize(width: number, height: number, pixelRatio: number) {
    this.renderer.setPixelRatio(pixelRatio);
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
  }

  get aspect() {
    return this.camera.aspect;
  }

  /** Height of the visible part of the table. */
  get visibleHeight() {
    return 2 * this.camera.position.length() * this.zoom;
  }

  private get zoom() {
    return Math.tan((this.camera.fov * Math.PI) / 360);
  }

  /** Draw the table, with the camera close enough for something of this size to fill the picture. */
  render([width, height]: readonly [number, number]) {
    const { top, bottom, side } = this.margins;
    const distance = Math.max(
      height / (2 * this.zoom * (1 - top - bottom)),
      width / (2 * this.zoom * this.aspect * (1 - 2 * side)),
      this.closest,
    );
    const lift = (top - bottom) * distance * this.zoom;
    this.camera.position.set(0, lift - 0.2 * distance, distance * 0.98);
    this.camera.lookAt(0, lift, 0);
    this.floor.color.copy(this.color);
    this.renderer.render(this.scene, this.camera);
  }

  private photograph(room: THREE.Scene): THREE.Texture {
    const generator = new THREE.PMREMGenerator(this.renderer);
    const { texture } = generator.fromScene(room, 0.02);
    generator.dispose();
    return texture;
  }

  dispose() {
    this.reflections.dispose();
    this.floor.map?.dispose();
    this.floor.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
  }
}

/** A clear floor that only shows how much light the note takes away. */
function onlyShadows(): THREE.MeshLambertMaterial {
  const material = new THREE.MeshLambertMaterial({ transparent: true });
  material.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <opaque_fragment>",
      "float dark = 1.0 - smoothstep(0.25, 0.97, outgoingLight.g);\ngl_FragColor = vec4(vec3(0.09, 0.075, 0.06), 0.5 * dark);",
    );
  };
  return material;
}

function windowLights(): THREE.DirectionalLight[] {
  return Array.from({ length: LIGHTS }, (_, i) => {
    const angle = i * 2.4;
    const distance = 0.76 * Math.sqrt((i + 0.5) / LIGHTS);
    const light = new THREE.DirectionalLight("#fffaf2", 3.05 / LIGHTS);
    light.position.set(-1.75 + Math.cos(angle) * distance, 2.1 + Math.sin(angle) * distance, 3.1);
    light.castShadow = true;
    const { shadow } = light;
    shadow.mapSize.set(1024, 1024);
    shadow.camera = new THREE.OrthographicCamera(-1.5, 1.5, 1.5, -1.5, 0.5, 8);
    shadow.bias = -0.0022;
    shadow.normalBias = 0.012;
    shadow.radius = 5;
    return light;
  });
}

/** What the foil reflects: bright panels in a dim room. */
function photoStudio(): THREE.Scene {
  const room = new THREE.Scene();
  room.background = new THREE.Color(0.2, 0.2, 0.2);
  const panels = [
    { at: [-3, 4, 5], size: [5, 3], light: 2.6 },
    { at: [4, -1, 5], size: [1.6, 6], light: 1.5 },
    { at: [0, -5, 4], size: [6, 1.4], light: 0.8 },
    { at: [0.6, 0.5, 7], size: [2.4, 0.9], light: 1.2 },
  ] as const;
  for (const { at, size, light } of panels) {
    const [width, height] = size;
    const color = new THREE.Color(light, light, light);
    const panel = new THREE.Mesh(
      new THREE.PlaneGeometry(width, height),
      new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide }),
    );
    panel.position.fromArray(at);
    panel.lookAt(0, 0, 0);
    room.add(panel);
  }
  return room;
}

/** Brighter near the window, with a little grain against visible steps. */
function floorTexture(): THREE.Texture {
  const size = 1024;
  const [canvas, g] = newCanvas(size, size);
  const light = g.createRadialGradient(440, 420, 10, 512, 512, 680);
  light.addColorStop(0, "#fff");
  light.addColorStop(1, "#c4c4c4");
  g.fillStyle = light;
  g.fillRect(0, 0, size, size);
  const image = g.getImageData(0, 0, size, size);
  const random = rng(3);
  for (let i = 0; i < image.data.length; i += 4) {
    const grain = (random() - 0.5) * 5;
    for (let c = i; c < i + 3; c++) image.data[c] = (image.data[c] as number) + grain;
  }
  g.putImageData(image, 0, 0);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}
