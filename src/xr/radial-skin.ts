import { createScalableLabel, setScalableLabelColor, updateScalableLabel } from '@par/xr-workspace';
import * as THREE from 'three';
import type { TacticalAtlasResource, TacticalIconAtlas } from '../ui/tactical-atlas.ts';
import type { RadialActionId, RadialItemDescriptor } from './radial-controls.ts';

export const BASTION_RADIAL_THEME = {
  glass: '#26323d',
  selected: '#16768b',
  cancel: '#151e27',
  text: '#f0f5f7',
  outline: '#8a9ba7',
};

/** Subtle directional grain shared by the gunmetal wedge faces. */
function brushedSurface(): THREE.DataTexture {
  const width = 32;
  const height = 64;
  const pixels = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const shade = 215 + ((y * 43 + Math.floor(x / 9)) % 29);
      const offset = (y * width + x) * 4;
      pixels.set([shade, shade, shade, 255], offset);
    }
  }
  const grain = new THREE.DataTexture(pixels, width, height);
  grain.wrapS = grain.wrapT = THREE.RepeatWrapping;
  grain.repeat.set(3, 6);
  grain.generateMipmaps = true;
  grain.minFilter = THREE.LinearMipmapLinearFilter;
  grain.magFilter = THREE.LinearFilter;
  grain.needsUpdate = true;
  return grain;
}

const ICON_SIZE = 0.068;
/** How far the outline floats above its wedge. */
const OUTLINE_LIFT = 0.001;

interface Wedge {
  readonly fill: THREE.MeshBasicMaterial;
  readonly label: THREE.Mesh;
  readonly badge: THREE.Mesh | null;
  /** The icon plane under the label, once the atlas has loaded. */
  decal: THREE.Mesh | null;
  /** The atlas cell the decal reads. */
  icon: string | undefined;
  disabled: boolean;
}

/** A decal plane whose texture coordinates read one cell of the icon atlas. */
function iconGeometry(iconName: string, atlas: TacticalIconAtlas): THREE.PlaneGeometry | null {
  const cell = atlas.icons[iconName];
  if (!cell) return null;
  const [x, y, w, h] = cell.rect;
  const geometry = new THREE.PlaneGeometry(ICON_SIZE, ICON_SIZE);
  const uv = geometry.getAttribute('uv');
  for (let i = 0; i < uv.count; i++) {
    uv.setXY(i, (x + uv.getX(i) * w) / atlas.width, 1 - (y + (1 - uv.getY(i)) * h) / atlas.height);
  }
  return geometry;
}

export function skinRadialMenu(
  root: THREE.Group,
  items: readonly RadialItemDescriptor[],
  atlas: TacticalAtlasResource,
  textColor: string = BASTION_RADIAL_THEME.text,
) {
  const materials: THREE.Material[] = [];
  const geometries: THREE.BufferGeometry[] = [];
  const wedges = new Map<RadialActionId, Wedge>();
  const fills: THREE.MeshBasicMaterial[] = [];
  let settled = false;
  let disposed = false;
  const grain = brushedSurface();
  let iconMaterial: THREE.MeshBasicMaterial | undefined;
  let atlasLoaded: TacticalIconAtlas | null = null;
  // A wheel outlives its items, so a wedge shows whatever icon its item carries now.
  const iconById = new Map<RadialActionId, string | undefined>();
  const contents = root.getObjectByName('radial-menu-contents');
  const noHit = () => {};
  for (const group of contents?.children ?? []) {
    const action = group.userData.radialAction;
    const label = group.children.find((child) => child.userData.labelTextObject);
    const fill = group.children.find(
      (child) =>
        child instanceof THREE.Mesh &&
        !child.userData.labelTextObject &&
        child.name !== 'radial-outline',
    ) as THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial> | undefined;
    if (!(label instanceof THREE.Mesh) || !fill) continue;
    const outline = group.getObjectByName('radial-outline');
    if (outline) {
      outline.position.z = OUTLINE_LIFT;
      outline.renderOrder = 1;
      const outlineMaterial = (outline as THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>)
        .material;
      outlineMaterial.depthTest = false;
      // A flat double-sided transparent mesh draws once per side unless told otherwise, and an
      // open wheel has six of them.
      outlineMaterial.forceSinglePass = true;
    }
    fills.push(fill.material);
    fill.material.map = grain;
    fill.material.depthTest = false;
    fill.material.needsUpdate = true;
    const title = label.userData.labelTextObject;
    title.position.z = 0.005;
    title.renderOrder = 4;
    if (action === 'cancel') {
      const trim = new THREE.Mesh(
        new THREE.RingGeometry(0.082, 0.088, 8),
        new THREE.MeshBasicMaterial({
          color: '#a1aeb5',
          transparent: true,
          depthTest: false,
          depthWrite: false,
          vertexColors: true,
        }),
      );
      const positions = trim.geometry.getAttribute('position');
      const sheen = [];
      for (let i = 0; i < positions.count; i++) {
        const light = 0.65 + (0.3 * (positions.getY(i) - positions.getX(i))) / 0.13;
        sheen.push(light, light, light);
      }
      trim.geometry.setAttribute('color', new THREE.Float32BufferAttribute(sheen, 3));
      trim.name = 'bastion-hub-bezel';
      trim.position.z = 0.002;
      trim.raycast = noHit;
      trim.renderOrder = 2;
      group.add(trim);
      materials.push(trim.material);
      geometries.push(trim.geometry);
      continue;
    }
    const item = items.find((entry) => entry.id === action);
    if (!item) continue;
    const detail = item.label.split('\n')[1];
    const badge = detail
      ? createScalableLabel(detail, 0.167, 0.032, {
          backplate: false,
          fontSize: 0.019,
        })
      : null;
    if (badge) {
      badge.name = 'bastion-cost-badge';
      badge.position.set(0, -0.043, 0.006);
      badge.raycast = noHit;
      const text = badge.userData.labelTextObject;
      text.renderOrder = 4;
      label.add(badge);
    }
    iconById.set(item.id, item.icon);
    const wedge: Wedge = {
      fill: fill.material,
      label,
      badge,
      decal: null,
      icon: undefined,
      disabled: item.disabled,
    };
    wedges.set(item.id, wedge);
    void atlas.get().then((loaded) => {
      if (disposed || !loaded) return;
      atlasLoaded = loaded;
      // The item may have changed while the atlas was loading.
      const iconName = iconById.get(item.id);
      if (!iconName) return;
      const geometry = iconGeometry(iconName, loaded);
      if (!geometry) return;
      iconMaterial ??= new THREE.MeshBasicMaterial({
        map: loaded.texture,
        depthTest: false,
        transparent: true,
        depthWrite: false,
        toneMapped: false,
      });
      const decal = new THREE.Mesh(geometry, iconMaterial);
      decal.name = `bastion-icon-${iconName}`;
      decal.position.set(0, 0.047, 0.007);
      decal.renderOrder = 3;
      decal.raycast = noHit;
      title.position.y = -0.009;
      label.add(decal);
      geometries.push(geometry);
      wedge.decal = decal;
      wedge.icon = iconName;
    });
  }
  // The outline of the whole wheel is one mesh in every frame. A mesh per wedge costs a draw per
  // wedge an eye for as long as they travel, so while they move its vertices follow them.
  interface OutlinePart {
    /** The wedge, or the Cancel disc, that the outline belongs to. */
    readonly owner: THREE.Object3D;
    /** The toolkit's outline vertices in their wedge's space, in draw order. */
    readonly local: Float32Array;
  }
  const parts: OutlinePart[] = [];
  // Where every outline vertex rests once the wheel has opened, in the same order.
  const restPose: number[] = [];
  let outlineMaterial: THREE.MeshBasicMaterial | null = null;
  const toolkitOutlines: THREE.Mesh[] = [];
  contents?.traverse((node) => {
    if (node.name === 'radial-outline' && node instanceof THREE.Mesh) toolkitOutlines.push(node);
  });
  for (const node of toolkitOutlines) {
    const toolkitOutline = node as THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
    outlineMaterial ??= toolkitOutline.material;
    const owner = toolkitOutline.parent as THREE.Group;
    // Where the toolkit leaves its wedge once the wheel has opened. The Cancel disc stays at the
    // centre.
    const turn = ((owner.userData.finalAngle as number | undefined) ?? Math.PI / 2) - Math.PI / 2;
    const [offsetX, offsetY] = (owner.userData.finalPosition as [number, number] | undefined) ?? [
      0, 0,
    ];
    const cos = Math.cos(turn);
    const sin = Math.sin(turn);
    const source = toolkitOutline.geometry.getAttribute('position');
    const index = toolkitOutline.geometry.getIndex();
    const count = index ? index.count : source.count;
    const local = new Float32Array(count * 2);
    for (let i = 0; i < count; i += 1) {
      const vertex = index ? index.getX(i) : i;
      const x = source.getX(vertex);
      const y = source.getY(vertex);
      local[i * 2] = x;
      local[i * 2 + 1] = y;
      restPose.push(offsetX + x * cos - y * sin, offsetY + x * sin + y * cos, 0);
    }
    parts.push({ owner, local });
    toolkitOutline.removeFromParent();
  }
  const position = new THREE.Float32BufferAttribute(restPose, 3);
  const resting = new Float32Array(restPose);
  let outline: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial> | null = null;
  let atRest = true;
  if (parts.length > 0 && outlineMaterial) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', position);
    geometries.push(geometry);
    outline = new THREE.Mesh(geometry, outlineMaterial);
    outline.name = 'radial-outline';
    outline.position.z = OUTLINE_LIFT;
    outline.renderOrder = 1;
    // Its vertices move while its wedges travel, so bounds taken once could not hold them.
    outline.frustumCulled = false;
    outline.raycast = noHit;
    contents?.add(outline);
  }

  function updateItems(nextItems: readonly RadialItemDescriptor[]): void {
    for (const item of nextItems) {
      const wedge = wedges.get(item.id);
      if (!wedge) continue;
      wedge.disabled = item.disabled;
      iconById.set(item.id, item.icon);
      if (wedge.decal && item.icon && item.icon !== wedge.icon && atlasLoaded) {
        const geometry = iconGeometry(item.icon, atlasLoaded);
        if (geometry) {
          wedge.decal.geometry.dispose();
          geometries.splice(geometries.indexOf(wedge.decal.geometry), 1);
          geometries.push(geometry);
          wedge.decal.geometry = geometry;
          wedge.decal.name = `bastion-icon-${item.icon}`;
          wedge.icon = item.icon;
        }
      }
      const [name, detail] = item.label.split('\n');
      const title = wedge.label.userData.labelTextObject;
      if (name && wedge.label.userData.labelText !== name) {
        const offset = title.position.clone();
        updateScalableLabel(wedge.label, name);
        title.position.copy(offset);
      }
      setScalableLabelColor(wedge.label, item.disabled ? '#9caeb9' : textColor);
      title.sync();
      if (wedge.badge) {
        updateScalableLabel(wedge.badge, detail ?? '');
        setScalableLabelColor(
          wedge.badge,
          item.disabled ? '#ffb3bd' : item.id === 'turret:priority' ? '#9be5ef' : '#ffd278',
        );
        wedge.badge.userData.labelTextObject.sync();
      }
    }
  }
  updateItems(items);

  return {
    updateItems,
    settle() {
      if (settled) return;
      settled = true;
      for (const fill of fills) fill.opacity = 1;
    },
    /** True while its wedges hold still; false while they travel. */
    setSettled(open: boolean) {
      if (!outline) return;
      if (open) {
        if (atRest) return;
        position.copyArray(resting);
      } else {
        let vertex = 0;
        for (const { owner, local } of parts) {
          // The toolkit moves its wedges through position, rotation and scale, and updates their
          // matrices only when it renders, after this.
          owner.updateMatrix();
          const e = owner.matrix.elements;
          // Depth counts even without a depth test: a wedge a few millimetres nearer projects
          // about a pixel further out, so the outline keeps the depth its wedge gives it.
          for (let i = 0; i < local.length; i += 2) {
            position.setXYZ(
              vertex,
              e[0] * local[i] + e[4] * local[i + 1] + e[12],
              e[1] * local[i] + e[5] * local[i + 1] + e[13],
              e[10] * OUTLINE_LIFT + e[14] - OUTLINE_LIFT,
            );
            vertex += 1;
          }
        }
      }
      atRest = open;
      position.needsUpdate = true;
    },
    applyDisabled() {
      for (const wedge of wedges.values()) {
        if (wedge.disabled) wedge.fill.color.setHex(0x672d40);
      }
    },
    dispose() {
      disposed = true;
      iconMaterial?.dispose();
      grain.dispose();
      for (const mesh of geometries) mesh.dispose();
      for (const material of materials) material.dispose();
    },
  };
}
