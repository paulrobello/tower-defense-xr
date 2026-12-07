import { describe, expect, it } from 'vitest';
import { createSettingsPanelGate, type GatedPanel } from '../src/ui/settings-panel-gate.ts';

function fakePanel(initiallyVisible: boolean): GatedPanel & { readonly calls: string[] } {
  let visible = initiallyVisible;
  const calls: string[] = [];
  return {
    get visible() {
      return visible;
    },
    show() {
      visible = true;
      calls.push('show');
    },
    hide() {
      visible = false;
      calls.push('hide');
    },
    calls,
  };
}

function setup(resultVisible: boolean) {
  const resultPanel = fakePanel(resultVisible);
  const settings = fakePanel(false);
  let applies = true;
  const gate = createSettingsPanelGate({
    resultPanel,
    settings,
    resultStillApplies: () => applies,
  });
  return { gate, resultPanel, settings, moveOn: () => (applies = false) };
}

describe('settings panel gate', () => {
  it('hides a visible result panel while settings opens over it and brings it back on close', () => {
    const { gate, resultPanel, settings } = setup(true);

    gate.toggle();
    expect(settings.visible).toBe(true);
    expect(resultPanel.visible).toBe(false);

    gate.close();
    expect(settings.visible).toBe(false);
    expect(resultPanel.visible).toBe(true);
    expect(resultPanel.calls).toEqual(['hide', 'show']);
  });

  it('brings the result panel back when settings is toggled closed', () => {
    const { gate, resultPanel, settings } = setup(true);

    gate.toggle();
    gate.toggle();

    expect(settings.visible).toBe(false);
    expect(resultPanel.visible).toBe(true);
  });

  it('leaves the result panel hidden when the mission has moved on', () => {
    const { gate, resultPanel, settings, moveOn } = setup(true);

    gate.toggle();
    moveOn();
    gate.close();

    expect(settings.visible).toBe(false);
    expect(resultPanel.visible).toBe(false);
    expect(resultPanel.calls).toEqual(['hide']);
  });

  it('leaves a hidden result panel untouched when settings opens during a mission', () => {
    const { gate, resultPanel, settings } = setup(false);

    gate.toggle();
    gate.close();

    expect(settings.calls).toEqual(['show', 'hide']);
    expect(resultPanel.calls).toEqual([]);
  });

  it('closes settings that was opened some other way without touching the result panel', () => {
    const { gate, resultPanel, settings } = setup(true);
    settings.show();

    gate.close();

    expect(settings.visible).toBe(false);
    expect(resultPanel.visible).toBe(true);
    expect(resultPanel.calls).toEqual([]);
  });
});
