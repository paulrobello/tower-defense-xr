/** A panel the gate can show and hide. */
export interface GatedPanel {
  readonly visible: boolean;
  show(): void;
  hide(): void;
}

export interface SettingsPanelGateOptions {
  /** The panel that must not share the view with settings, such as the mission result panel. */
  readonly resultPanel: GatedPanel;
  readonly settings: GatedPanel;
  /** Whether the result panel still has something to show once settings closes. */
  readonly resultStillApplies: () => boolean;
}

export interface SettingsPanelGate {
  /** Opens settings, or closes it when it is already open. */
  toggle(): void;
  close(): void;
}

/**
 * Keeps the settings panel alone in view. Overlay panels draw without depth testing, so two
 * panels at the same anchor print over each other: a result panel showing beneath settings
 * steps aside while it is open and returns when it closes.
 */
export function createSettingsPanelGate(options: SettingsPanelGateOptions): SettingsPanelGate {
  let resultHidden = false;

  const hideResult = (): void => {
    if (!options.resultPanel.visible) return;
    resultHidden = true;
    options.resultPanel.hide();
  };

  const restoreResult = (): void => {
    if (!resultHidden) return;
    resultHidden = false;
    if (options.resultStillApplies()) options.resultPanel.show();
  };

  return {
    toggle() {
      if (options.settings.visible) {
        options.settings.hide();
        restoreResult();
        return;
      }
      hideResult();
      options.settings.show();
    },
    close() {
      options.settings.hide();
      restoreResult();
    },
  };
}
