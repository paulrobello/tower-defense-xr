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
