import { createRadialMenu } from '@par/xr-workspace';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { TacticalAtlasResource } from '../src/ui/tactical-atlas.ts';
import type { RadialActionId, RadialItemDescriptor } from '../src/xr/radial-controls.ts';
import { BASTION_RADIAL_THEME, skinRadialMenu } from '../src/xr/radial-skin.ts';

const atlas = { get: async () => null } as unknown as TacticalAtlasResource;

function item(label: string, disabled: boolean): RadialItemDescriptor {
  return { id: 'turret:priority' as RadialActionId, label, icon: '', disabled };
}

describe('radial skin label colours', () => {
  it('keeps the disabled colour when a later update changes the label text', () => {
    const menu = createRadialMenu<RadialActionId>({
      items: [
        { id: 'turret:priority' as RadialActionId, label: 'Priority' },
        { id: 'turret:sell' as RadialActionId, label: 'Sell' },
      ],
      theme: BASTION_RADIAL_THEME,
    });
    const skin = skinRadialMenu(menu.root, [item('Priority\nNearest', false)], atlas);
    const label = menu.root
      .getObjectByName('radial-menu-contents')
      ?.children.find((group) => group.userData.radialAction === 'turret:priority')
      ?.children.find((child) => child.userData.labelTextObject);
    if (!label) throw new Error('expected a wedge label');
    const title = label.userData.labelTextObject as { color: unknown };
    expect(title.color).toBe(BASTION_RADIAL_THEME.text);

    skin.updateItems([item('Locked\nNearest', true)]);
    expect(title.color).toBe('#9caeb9');
    expect(label.userData.labelColor).toBe('#9caeb9');
    expect(label.userData.labelText).toBe('Locked');
    skin.dispose();
    menu.dispose();
  });
});

type Rect = [number, number, number, number];

function iconAtlas(icons: Record<string, { rect: Rect }>): TacticalAtlasResource {
  const texture = new THREE.Texture();
  return {
    get: async () => ({ texture, url: '', width: 768, height: 384, icons }),
    dispose: () => texture.dispose(),
  } as unknown as TacticalAtlasResource;
}

const settle = async (): Promise<void> => {
  await new Promise((resolve) => setTimeout(resolve, 0));
};

function upgradeWedge(menu: { root: THREE.Object3D }): THREE.Object3D | undefined {
  return menu.root
    .getObjectByName('radial-menu-contents')
    ?.children.find((group) => group.userData.radialAction === 'turret:upgrade');
}

describe('radial skin icons on a wheel that is opened again', () => {
  it("moves a wedge's icon to the new cell when its item's icon changes", async () => {
    const atlas = iconAtlas({
      'tier-2': { rect: [0, 0, 128, 128] },
      'tier-3': { rect: [256, 0, 128, 128] },
    });
    const menu = createRadialMenu<RadialActionId>({
      items: [
        { id: 'turret:upgrade' as RadialActionId, label: 'Upgrade' },
        { id: 'turret:sell' as RadialActionId, label: 'Sell' },
      ],
      theme: BASTION_RADIAL_THEME,
    });
    const skin = skinRadialMenu(
      menu.root,
      [{ id: 'turret:upgrade', label: 'Upgrade T1->T2\n100 CR', icon: 'tier-2', disabled: false }],
      atlas,
    );
    await settle();
    const decal = upgradeWedge(menu)?.getObjectByName('bastion-icon-tier-2') as THREE.Mesh;
    expect(decal).toBeDefined();

    skin.updateItems([
      { id: 'turret:upgrade', label: 'Upgrade T2->T3\n250 CR', icon: 'tier-3', disabled: false },
    ]);

    // Same decal mesh, now reading the third column of the atlas.
    expect(upgradeWedge(menu)?.getObjectByName('bastion-icon-tier-3')).toBe(decal);
    const uv = decal.geometry.getAttribute('uv') as THREE.BufferAttribute;
    for (let i = 0; i < uv.count; i += 1) {
      expect(uv.getX(i)).toBeGreaterThanOrEqual(256 / 768 - 1e-6);
      expect(uv.getX(i)).toBeLessThanOrEqual(384 / 768 + 1e-6);
    }
    skin.dispose();
    menu.dispose();
  });

  it('gives a wedge the icon its item carries when the atlas arrives', async () => {
    let deliver: ((value: unknown) => void) | undefined;
    const atlas = {
      get: () =>
        new Promise((resolve) => {
          deliver = resolve;
        }),
    } as unknown as TacticalAtlasResource;
    const menu = createRadialMenu<RadialActionId>({
      items: [
        { id: 'turret:upgrade' as RadialActionId, label: 'Upgrade' },
        { id: 'turret:sell' as RadialActionId, label: 'Sell' },
      ],
      theme: BASTION_RADIAL_THEME,
    });
    const skin = skinRadialMenu(
      menu.root,
      [{ id: 'turret:upgrade', label: 'Upgrade T1->T2\n100 CR', icon: 'tier-2', disabled: false }],
      atlas,
    );
    skin.updateItems([
      { id: 'turret:upgrade', label: 'Upgrade T2->T3\n250 CR', icon: 'tier-3', disabled: false },
    ]);
    deliver?.({
      texture: new THREE.Texture(),
      url: '',
      width: 768,
      height: 384,
      icons: { 'tier-2': { rect: [0, 0, 128, 128] }, 'tier-3': { rect: [256, 0, 128, 128] } },
    });
    await settle();

    expect(upgradeWedge(menu)?.getObjectByName('bastion-icon-tier-3')).toBeDefined();
    expect(upgradeWedge(menu)?.getObjectByName('bastion-icon-tier-2')).toBeUndefined();
    skin.dispose();
    menu.dispose();
  });
});

describe('radial skin outlines', () => {
  it('draws each flat double-sided outline in a single pass', () => {
    const menu = createRadialMenu<RadialActionId>({
      items: [
        { id: 'turret:upgrade' as RadialActionId, label: 'Upgrade' },
        { id: 'turret:sell' as RadialActionId, label: 'Sell' },
      ],
      theme: BASTION_RADIAL_THEME,
    });
    const outlines: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>[] = [];
    menu.root.traverse((node) => {
      if (node.name === 'radial-outline') {
        outlines.push(node as THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>);
      }
    });
    expect(outlines.length).toBeGreaterThan(1);
    expect(outlines.every((outline) => outline.material.side === THREE.DoubleSide)).toBe(true);

    const skin = skinRadialMenu(menu.root, [item('Upgrade T1->T2\n100 CR', false)], atlas);

    // A double-sided transparent mesh draws once per side unless told otherwise, and an open
    // wheel has six of them.
    expect(outlines.every((outline) => outline.material.forceSinglePass === true)).toBe(true);
    skin.dispose();
    menu.dispose();
  });
});

describe('radial skin outline', () => {
  const threeItems = [
    { id: 'turret:upgrade' as RadialActionId, label: 'Upgrade' },
    { id: 'turret:sell' as RadialActionId, label: 'Sell' },
    { id: 'turret:priority' as RadialActionId, label: 'Priority' },
  ];

  const sorted = (vertices: number[][]): number[] =>
    vertices.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]).flat();

  /** Every vertex of the toolkit's outlines, sorted, where the wedge that owns each one stands now. */
  const outlineVertices = (owned: [THREE.Group, THREE.Mesh][]): number[] => {
    const vertices: number[][] = [];
    const corner = new THREE.Vector3();
    for (const [wedge, outline] of owned) {
      wedge.updateMatrix();
      const source = outline.geometry.getAttribute('position');
      const index = outline.geometry.getIndex();
      // The skin lifts a toolkit outline a millimetre above its wedge, and the shared outline
      // mesh sits at that height, so the wedge's own depth is what is left for a vertex.
      const lift = outline.position.z;
      for (let i = 0; i < (index ? index.count : source.count); i += 1) {
        const vertex = index ? index.getX(i) : i;
        corner.set(source.getX(vertex), source.getY(vertex), 0).applyMatrix4(wedge.matrix);
        vertices.push([corner.x, corner.y, corner.z + lift * wedge.scale.z - lift]);
      }
    }
    return sorted(vertices);
  };
  const drawnVertices = (outline: THREE.Mesh): number[] => {
    const position = outline.geometry.getAttribute('position');
    return sorted(
      Array.from({ length: position.count }, (_, i) => [
        position.getX(i),
        position.getY(i),
        position.getZ(i),
      ]),
    );
  };
  const expectSamePlace = (actual: number[], expected: number[]): void => {
    expect(actual).toHaveLength(expected.length);
    // The outline keeps its vertices as float32.
    for (let i = 0; i < actual.length; i += 1) {
      expect(actual[i]).toBeCloseTo(expected[i], 6);
    }
  };

  it('draws the outlines of every wedge as one mesh, and moves it with them while they travel', () => {
    const menu = createRadialMenu<RadialActionId>({
      items: threeItems,
      theme: BASTION_RADIAL_THEME,
    });
    const contents = menu.root.getObjectByName('radial-menu-contents') as THREE.Group;
    // The toolkit gives the Cancel disc and every wedge an outline of their own.
    const owned: [THREE.Group, THREE.Mesh][] = [];
    contents.traverse((node) => {
      if (node.name === 'radial-outline') {
        owned.push([node.parent as THREE.Group, node as THREE.Mesh]);
      }
    });
    expect(owned).toHaveLength(4);
    const toolkitOutline = owned[0]?.[1] as THREE.Mesh;
    const standOpen = (): void => {
      for (const [wedge] of owned) {
        if (wedge.userData.radialAction === 'cancel') {
          wedge.position.set(0, 0, 0);
          wedge.scale.setScalar(1);
          continue;
        }
        const [x, y] = (wedge.userData.finalPosition as [number, number] | undefined) ?? [0, 0];
        // The toolkit's open pose: at its final place, turned to its final angle, at full size.
        wedge.position.set(x, y, 0);
        wedge.rotation.set(
          0,
          0,
          ((wedge.userData.finalAngle as number | undefined) ?? Math.PI / 2) - Math.PI / 2,
        );
        wedge.scale.setScalar(1);
      }
    };

    const skin = skinRadialMenu(menu.root, [item('Upgrade\n100 CR', false)], atlas);

    // One mesh stands in for all of them, with the toolkit's outline material.
    const outline = contents.getObjectByName('radial-outline') as THREE.Mesh;
    expect(outline.parent).toBe(contents);
    expect(outline.visible).toBe(true);
    expect(outline.material).toBe(toolkitOutline.material);
    for (const [, own] of owned) expect(own.parent).toBeNull();

    // At rest, every vertex lies where its wedge ends up once the wheel has opened.
    standOpen();
    const atRest = outlineVertices(owned);
    const position = outline.geometry.getAttribute('position') as THREE.BufferAttribute;
    expectSamePlace(drawnVertices(outline), atRest);

    // While the wedges travel the outline follows them, their depth included, and each frame's
    // place is uploaded.
    for (const [index, [wedge]] of owned.entries()) {
      wedge.position.set(0.02 * index, -0.1 + 0.01 * index, 0.003 * index);
      wedge.rotation.set(0, 0, -1.2 + 0.3 * index);
      wedge.scale.setScalar(0.3 + 0.1 * index);
    }
    const version = position.version;
    skin.setSettled(false);
    expectSamePlace(drawnVertices(outline), outlineVertices(owned));
    expect(position.version).toBe(version + 1);

    // Once they hold still, the outline is back where they stop.
    skin.setSettled(true);
    expectSamePlace(drawnVertices(outline), atRest);
    expect(position.version).toBe(version + 2);
    skin.dispose();
    menu.dispose();
  });
});
