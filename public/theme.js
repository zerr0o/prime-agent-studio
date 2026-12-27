try {
  const theme = JSON.parse(localStorage.getItem('prime-studio.preferences') || '{}').theme || 'dark';
  document.documentElement.dataset.theme =
    theme === 'system' ? (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark') : theme;
} catch {}
// On its way to a conversation, the page never shows the welcome screen, not even for a frame.
try {
  const { sessionId, projectOverview } = JSON.parse(localStorage.getItem('prime-studio.selection') || '{}');
  if (sessionId && !projectOverview) document.documentElement.dataset.opening = '';
} catch {}
