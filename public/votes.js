import { t, bindAttribute } from './i18n.js';

const saving = new Set();
export function voteButtons(target, { api, icon, toast }, owner = {}) {
  const group = document.createElement('span');
  group.className = 'answer-votes';
  const key = JSON.stringify([target.sessionId, target.messageId]);
  group.dataset.voteKey = key;
  group.setAttribute('role', 'group');
  bindAttribute(group, 'aria-label', () => t('votes.label'));
  for (const direction of ['up', 'down']) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.vote = direction;
    button.setAttribute('aria-pressed', String(target.value === direction));
    bindAttribute(button, 'aria-label', () => t(`votes.${direction}`));
    bindAttribute(button, 'title', () => t(`votes.${direction}`));
    button.append(icon('thumb'));
    button.onclick = async () => {
      if (saving.has(key) || document.documentElement.dataset.readOnly === 'true') return;
      const value = button.getAttribute('aria-pressed') === 'true' ? null : direction;
      saving.add(key);
      try {
        await api('/api/votes', { method: 'PUT', body: { ...owner, sessionId: target.sessionId, messageId: target.messageId, value } });
        target.value = value;
        for (const pair of document.querySelectorAll('.answer-votes')) {
          if (pair.dataset.voteKey !== key) continue;
          for (const b of pair.children) b.setAttribute('aria-pressed', String(b.dataset.vote === value));
        }
        document.dispatchEvent(new Event('answer-vote-saved'));
      } catch { toast(() => t('votes.saveError'), true); }
      finally { saving.delete(key); }
    };
    group.append(button);
  }
  return group;
}
