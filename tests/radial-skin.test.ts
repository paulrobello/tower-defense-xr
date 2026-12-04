import { createRadialMenu } from '@par/xr-workspace';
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
