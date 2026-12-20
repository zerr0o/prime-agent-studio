// Shared helpers for the UI regression scripts repaired in the 4.4.12 shell pass.
// Forces the deliberate classic (non-docked) workspace so legacy selectors
// (#messages, #composer, .message) keep working: since the 4.3.0 workspace
// release the docked layout is the default and conversation panes render
// into .cvw-messages with their own pane composer.
export const CLASSIC_LAYOUT = {
  version: 4,
  enabled: false,
  root: {
    kind: 'split',
    id: 'main',
    dir: 'row',
    ratio: 0.68,
    first: { kind: 'group', id: 'conversation-group', panels: ['conversation'], active: 'conversation' },
    second: { kind: 'group', id: 'tools-group', panels: ['roadmap', 'session', 'agents', 'files'], active: 'roadmap' },
  },
};

export async function forceClassicLayout(pageOrContext) {
  await pageOrContext.addInitScript((layout) => {
    localStorage.setItem('prime-studio.docking.layout', JSON.stringify(layout));
  }, CLASSIC_LAYOUT);
}

export const seedEmptySideLayout = () => {
  localStorage.setItem(
    'prime-studio.docking.layout',
    JSON.stringify({
      version: 4,
      enabled: false,
      root: {
        kind: 'split',
        id: 'main',
        dir: 'row',
        ratio: 0.68,
        first: { kind: 'group', id: 'conversation-group', panels: ['conversation'], active: 'conversation' },
        second: { kind: 'group', id: 'side-group', panels: [], active: null },
      },
    }),
  );
};
