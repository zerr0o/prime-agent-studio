const messages = {
  fr: {
    setupEyebrow: 'Avant de commencer',
    setupTitle: 'Il manque Git pour Windows',
    setupNote:
      'Les agents exécutent leurs commandes avec Git Bash, fourni par Git pour Windows. Installez-le, puis vérifiez à nouveau. Vos projets et vos conversations ne changent pas.',
    setupGit: 'Télécharger Git pour Windows',
    engineMissing: 'Des fichiers de Studio manquent. Réinstallez Studio : vos conversations sont conservées.',
    componentsFailed: 'La vérification a échoué. Réessayez.',
    componentsBusy: 'Une autre opération est en cours. Réessayez après sa fin.',
    componentRoles: {
      engine: 'Moteur des agents, fourni avec Studio',
      python: 'S’installe tout seul au premier démarrage',
      bash: 'Commandes des agents, fourni par Git pour Windows',
    },
    componentStates: { ready: 'Prêt', pending: 'Automatique', error: 'Manquant' },
    optionsHeading: 'Options',
    componentsHeading: 'Composants du Studio',
    updateGuideTitle: 'Terminer la mise à jour du Studio',
    updateGuideNote:
      'La nouvelle version de Studio est installée, mais son serveur local utilise encore l’ancienne. Redémarrez-le pour terminer. Les agents en cours ne seront pas interrompus sans confirmation.',
    componentsDiagnose: 'Vérifier à nouveau',
    componentsLater: 'Plus tard : ouvrir le Studio',
    componentsReady: 'Tout est prêt.',
    serverHeading: 'Serveur du Studio',
    serverVersion: 'Version active : {version}',
    serverStopped: 'Le serveur est arrêté.',
    serverIdle: 'Aucune exécution en cours.',
    serverBusy: 'Des agents travaillent. Le redémarrage demandera confirmation.',
    serverUnmanaged:
      'L’identité du serveur n’a pas pu être vérifiée. Aucun processus ne sera arrêté. Consultez les détails et réessayez la vérification.',
    restart: 'Redémarrer maintenant',
    restarting: 'Redémarrage du serveur…',
    restarted: 'Le serveur utilise maintenant la version installée.',
    restartFailed: 'Impossible de redémarrer le serveur. Réessayez ou consultez les journaux.',
    restartTitle: 'Redémarrer malgré les agents en cours ?',
    restartNote:
      'Le redémarrage peut interrompre les agents et déconnectera temporairement vos appareils. Vos projets et l’historique enregistré seront conservés.',
    restartCancel: 'Annuler',
    restartProceed: 'Redémarrer quand même',
    operationCancel: 'Annuler l’opération',
    backStudio: 'Retour au Studio',
    quitTitle: 'Quitter le Studio ?',
    quitNote: 'Le serveur sera arrêté avant de fermer. Les agents en cours peuvent être interrompus.',
    quitCancel: 'Annuler',
    quitProceed: 'Arrêter et quitter',
    studioRestart: 'Redémarrez le serveur du Studio pour terminer la mise à jour.',
    autostartUnavailable: 'Le réglage de démarrage Windows ne peut pas être lu. Il n’a pas été modifié.',
    eyebrow: 'VOTRE APPLICATION DE BUREAU',
    title: 'Votre espace de travail, prêt à vous suivre.',
    description:
      'Retrouvez vos projets et vos agents dans une fenêtre dédiée. Le Studio démarre pour vous, en arrière-plan.',
    startup: 'Démarrer avec Windows',
    startupNote: 'Disponible dès votre connexion, sans ouvrir de fenêtre.',
    import: 'Reprendre une installation existante',
    importNote: 'Conservez vos projets, pièces jointes et accès distants.',
    imported: 'Les données de cette application sont déjà initialisées.',
    start: 'Ouvrir le Studio',
    footer: 'Fermer la fenêtre laisse les agents travailler sur ce PC.',
    progress: 'Préparation du Studio…',
    retry: 'Réessayer',
    logs: 'Ouvrir les journaux',
    settingsTitle: 'Démarrage et récupération.',
    settingsNote: 'Accès de secours lorsque le Studio est arrêté ou utilise encore une ancienne version.',
    connectingTitle: 'Votre espace se prépare.',
    connectingNote: 'Nous retrouvons le serveur actif ou le démarrons pour vous.',
    connectingProbe: 'Connexion au serveur…',
    startingServer: 'Démarrage du serveur…',
    checkingComponents: 'Vérification des composants…',
    failure: 'Le Studio n’a pas pu démarrer.',
    failureTechnical:
      'Le serveur local du Studio ne s’est pas lancé. Vos projets et conversations ne sont pas touchés. Réessayez ; si l’erreur revient, ouvrez les journaux ou réinstallez la dernière version publiée.',
    failureDetails: 'Détails techniques',
    noBridge: 'Ouvrez cette page dans l’application Prime Agent Studio.',
    selected: 'Installation sélectionnée : ',
    autostartError: 'Le démarrage avec Windows n’a pas pu être modifié.',
    portHeading: 'Port local',
    portNote:
      'Si le Studio ne démarre pas (port réservé par Windows, par exemple), choisissez un autre port puis appliquez. L’application et le serveur relancent avec ce port préféré.',
    portApply: 'Appliquer et relancer',
    portApplying: 'Application du nouveau port en cours…',
    portFallback:
      'Port {preferred} indisponible : repli automatique sur {port}. Ce port est mémorisé pour les prochains lancements.',
    portUrl: 'Adresse locale : {url}',
    portEnvOverride:
      'Le port est imposé par la variable d’environnement PRIME_STUDIO_DESKTOP_PORT : le champ est désactivé.',
    portInvalid: 'Choisissez un port entier entre 1 et 65535.',
    portUnavailable: 'Ce port est occupé ou inutilisable. Choisissez-en un autre.',
    portNotManaged: 'Le serveur n’est pas géré par le Studio : le port n’a pas été modifié.',
    portStopFailed: 'Le serveur n’a pas pu être arrêté proprement : le port n’a pas été modifié.',
    portSaveFailed:
      'Le nouveau port n’a pas pu être enregistré et le serveur est arrêté : relancez le Studio pour le redémarrer.',
    portBusy: 'Une opération est en cours. Réessayez dans quelques instants.',
    portSame: 'Ce port est déjà utilisé. Aucun changement.',
    portRestarting: 'Port enregistré. L’application redémarre…',
    portRestartNote:
      'Appliquer le port {port} et relancer l’application et le serveur ? Les préférences d’interface par origine peuvent être réinitialisées ; vos projets et conversations sont conservés.',
    updates: 'Mises à jour',
    updateIdle: 'Recherchez les nouvelles versions publiées sur GitHub.',
    updateCheck: 'Vérifier les mises à jour',
    updateChecking: 'Recherche d’une nouvelle version…',
    updateCurrent: 'Vous utilisez la dernière version publiée.',
    updateAvailable: 'La version {version} est disponible.',
    updateInstall: 'Mettre à jour Studio',
    updateNotes: 'Nouveautés de cette version',
    updateImpact:
      'L’application se relancera. Le redémarrage optionnel du serveur est automatique s’il est libre ; sinon, une confirmation sera nécessaire.',
    updateDownloading: 'Téléchargement',
    updateVerifying: 'Vérification de la signature…',
    updateInstalling: 'Installation et relance de l’application…',
    updateCheckFailed:
      'Impossible de consulter les mises à jour. Vérifiez votre connexion ou réessayez plus tard.',
    updateDownloadFailed:
      'Le téléchargement ou sa signature n’a pas pu être validé. Aucune mise à jour installée.',
    updateInstallFailed: 'L’installation n’a pas pu démarrer. Vous pouvez réessayer.',
  },
  en: {
    setupEyebrow: 'Before you start',
    setupTitle: 'Git for Windows is missing',
    setupNote:
      'Agents run their commands with Git Bash, which comes with Git for Windows. Install it, then check again. Your projects and conversations do not change.',
    setupGit: 'Download Git for Windows',
    engineMissing: 'Some files of Studio are missing. Reinstall Studio: your conversations are kept.',
    componentsFailed: 'The check failed. Try again.',
    componentsBusy: 'Another operation is in progress. Try again when it finishes.',
    componentRoles: {
      engine: 'The engine of the agents, comes with Studio',
      python: 'Installs by itself on the first start',
      bash: 'Commands of the agents, comes with Git for Windows',
    },
    componentStates: { ready: 'Ready', pending: 'Automatic', error: 'Missing' },
    optionsHeading: 'Options',
    componentsHeading: 'Studio components',
    updateGuideTitle: 'Finish the Studio update',
    updateGuideNote:
      'The new Studio version is installed, but its local server still uses the previous one. Restart it to finish. Running agents will not be interrupted without confirmation.',
    componentsDiagnose: 'Check again',
    componentsLater: 'Later: open Studio',
    componentsReady: 'Everything is ready.',
    serverHeading: 'Studio server',
    serverVersion: 'Running version: {version}',
    serverStopped: 'The server is stopped.',
    serverIdle: 'No active runs.',
    serverBusy: 'Agents are working. Restarting will require confirmation.',
    serverUnmanaged:
      'The server identity could not be verified. No process will be stopped. Check the details and retry the check.',
    restart: 'Restart now',
    restarting: 'Restarting the server…',
    restarted: 'The server is now using the installed version.',
    restartFailed: 'Could not restart the server. Try again or check the logs.',
    restartTitle: 'Restart while agents are running?',
    restartNote:
      'Restarting may interrupt agents and will temporarily disconnect your devices. Your projects and saved history will be preserved.',
    restartCancel: 'Cancel',
    restartProceed: 'Restart anyway',
    operationCancel: 'Cancel operation',
    backStudio: 'Back to Studio',
    quitTitle: 'Quit Studio?',
    quitNote: 'The server will be stopped before closing. Running agents may be interrupted.',
    quitCancel: 'Cancel',
    quitProceed: 'Stop and quit',
    studioRestart: 'Restart the Studio server to finish the update.',
    autostartUnavailable: 'The Windows startup setting could not be read. It has not been changed.',
    eyebrow: 'YOUR DESKTOP APPLICATION',
    title: 'Your workspace, ready when you are.',
    description: 'Your projects and agents in a dedicated window. Studio starts for you, in the background.',
    startup: 'Start with Windows',
    startupNote: 'Ready when you sign in, without opening a window.',
    import: 'Use an existing installation',
    importNote: 'Keep your projects, attachments and remote access.',
    imported: 'This application’s data has already been initialized.',
    start: 'Open Studio',
    footer: 'Closing the window leaves agents working on this PC.',
    progress: 'Preparing Studio…',
    retry: 'Try again',
    logs: 'Open logs',
    settingsTitle: 'Startup and recovery.',
    settingsNote: 'Recovery controls when Studio is stopped or still running an older version.',
    connectingTitle: 'Preparing your workspace.',
    connectingNote: 'We are finding the running server or starting it for you.',
    connectingProbe: 'Connecting to server…',
    startingServer: 'Starting server…',
    checkingComponents: 'Checking components…',
    failure: 'Studio could not start.',
    failureTechnical:
      'The local Studio server did not start. Your projects and conversations are not affected. Try again; if the error comes back, open the logs or reinstall the latest published version.',
    failureDetails: 'Technical details',
    noBridge: 'Open this page in the Prime Agent Studio application.',
    selected: 'Selected installation: ',
    autostartError: 'Could not change the start with Windows setting.',
    portHeading: 'Local port',
    portNote:
      'If Studio does not start (a port reserved by Windows, for example), choose another port, then apply. The app and server relaunch with this preferred port.',
    portApply: 'Apply and restart',
    portApplying: 'Applying the new port…',
    portFallback:
      'Port {preferred} unavailable: automatically fell back to {port}. This port is remembered for future launches.',
    portUrl: 'Local address: {url}',
    portEnvOverride:
      'The port is forced by the PRIME_STUDIO_DESKTOP_PORT environment variable: the field is disabled.',
    portInvalid: 'Choose a whole port number between 1 and 65535.',
    portUnavailable: 'This port is occupied or unusable. Choose another one.',
    portNotManaged: 'The server is not managed by Studio: the port was not changed.',
    portStopFailed: 'The server could not be stopped cleanly: the port was not changed.',
    portSaveFailed:
      'The new port could not be saved and the server is stopped: relaunch Studio to start it again.',
    portBusy: 'An operation is in progress. Try again in a moment.',
    portSame: 'This port is already in use. No change.',
    portRestarting: 'Port saved. The app is restarting…',
    portRestartNote:
      'Apply port {port} and restart the app and server? Per-origin UI preferences may reset; your projects and conversations are kept.',
    updates: 'Updates',
    updateIdle: 'Check for new versions published on GitHub.',
    updateCheck: 'Check for updates',
    updateChecking: 'Checking for a new version…',
    updateCurrent: 'You are using the latest published version.',
    updateAvailable: 'Version {version} is available.',
    updateInstall: 'Update Studio',
    updateNotes: 'What’s new',
    updateImpact:
      'The app will relaunch. The optional server restart is automatic when idle; otherwise, confirmation will be required.',
    updateDownloading: 'Downloading',
    updateVerifying: 'Verifying the signature…',
    updateInstalling: 'Installing and restarting the app…',
    updateCheckFailed: 'Could not check for updates. Check your connection or try again later.',
    updateDownloadFailed: 'The download or its signature could not be verified. No update was installed.',
    updateInstallFailed: 'The installer could not start. You can try again.',
  },
};
const language = navigator.language.toLowerCase().startsWith('fr') ? 'fr' : 'en',
  t = messages[language],
  $ = (id) => document.getElementById(id);
document.documentElement.lang = language;
// Quit handshake flag: native request_quit_confirmation only dispatches
// studio:quit-request when this is true, otherwise it navigates here itself.
// An old server page without this flag falls back to the local quit shell.
window.__PRIME_STUDIO_QUIT_READY__ = true;
const settings = new URLSearchParams(location.search).has('settings');
const backgroundParam = new URLSearchParams(location.search).has('background');
document.body.classList.toggle('app-settings', settings);
// Boot class hides launcher controls until explicit settings/needs-config.
// Main window shows minimal connecting state first, never settings visually.
document.body.classList.add('boot');
document.body.classList.add('boot-connecting');
for (const [id, key] of Object.entries({
  'update-cancel': 'operationCancel',
  'back-studio': 'backStudio',
  'quit-confirm-title': 'quitTitle',
  'quit-confirm-note': 'quitNote',
  'quit-cancel': 'quitCancel',
  'quit-proceed': 'quitProceed',
  eyebrow: 'eyebrow',
  title: settings ? 'settingsTitle' : 'title',
  description: settings ? 'settingsNote' : 'description',
  'startup-label': 'startup',
  'components-heading': 'componentsHeading',
  'options-heading': 'optionsHeading',
  'components-diagnose': 'componentsDiagnose',
  'components-git': 'setupGit',
  'startup-note': 'startupNote',
  import: 'import',
  'import-note': 'importNote',
  start: 'start',
  footer: 'footer',
  'progress-text': 'progress',
  logs: 'logs',
  'update-heading': 'updates',
  'update-status': 'updateIdle',
  'update-check': 'updateCheck',
  'update-install': 'updateInstall',
  'update-notes-label': 'updateNotes',
  'update-impact': 'updateImpact',
  'server-heading': 'serverHeading',
  'server-restart': 'restart',
  'port-heading': 'portHeading',
  'port-apply': 'portApply',
  'restart-confirm-title': 'restartTitle',
  'restart-confirm-note': 'restartNote',
  'restart-cancel': 'restartCancel',
  'restart-proceed': 'restartProceed',
}))
  $(id).textContent = t[key];
const invoke = window.__TAURI__?.core?.invoke;
let componentsBusy = false;
let latestComponents;
let updatePending = false;
// Migration notice removed: single clear flow (Check / Update or Repair / Restart + Back).

// Warm-first helpers: connecting-first UI, never silent frozen.
function isComponentsRequired(error) {
  return String(error || '').includes('components_required');
}
function setPhase(text) {
  if (text) {
    $('progress').hidden = false;
    $('progress-text').textContent = text;
  }
}
function showConnecting(title, note, phase) {
  document.body.classList.add('boot');
  document.body.classList.add('boot-connecting');
  document.body.classList.remove('boot-ready');
  $('choices').hidden = true;
  $('components').hidden = true;
  if ($('updates') && !settings) $('updates').hidden = true;
  if (title) $('title').textContent = title;
  if (note) $('description').textContent = note;
  if (phase) setPhase(phase);
  else $('progress').hidden = false;
  $('start').disabled = true;
  showError('');
}
function showLauncher() {
  document.body.classList.remove('boot-connecting');
  document.body.classList.add('boot-ready');
  document.body.classList.remove('boot');
  $('choices').hidden = false;
  $('progress').hidden = true;
  $('start').disabled = false;
}
const componentNames = { engine: 'Prime Agent', python: 'Python', bash: 'Git Bash' };
function renderComponents(result) {
  latestComponents = result?.components ? result : undefined;
  if (!latestComponents) return;
  const list = $('components-list');
  list.replaceChildren();
  for (const [key, info] of Object.entries(result.components)) {
    const row = document.createElement('li');
    row.className = 'setup-row';
    row.dataset.state = { ready: 'done', error: 'failed' }[info.status] || 'todo';
    const icon = document.createElement('span');
    icon.className = 'setup-icon';
    icon.setAttribute('aria-hidden', 'true');
    const body = document.createElement('span');
    body.className = 'setup-body';
    const label = document.createElement('strong');
    label.textContent = [componentNames[key] || key, info.version].filter(Boolean).join(' ');
    const role = document.createElement('small');
    role.textContent = t.componentRoles[key] || '';
    body.append(label, role);
    const meta = document.createElement('span');
    meta.className = 'setup-meta';
    meta.textContent = t.componentStates[info.status] || info.status;
    row.append(icon, body, meta);
    list.append(row);
  }
  const needsGit = result.components.bash?.status === 'error';
  $('components-git').hidden = !needsGit;
  $('components-actions').hidden = result.ready;
  $('components-status').textContent = !result.ready
    ? needsGit
      ? ''
      : t.engineMissing
    : result.serverUpdatePending || result.needsRestart
      ? t.studioRestart
      : t.componentsReady;
  $('start').textContent = updatePending || !result.ready ? t.componentsLater : t.start;
  // One obvious primary action: "Later" stays a quiet text link while something is missing.
  $('start').className = updatePending || !result.ready ? 'text-button' : 'primary';
}
async function checkComponents() {
  if (componentsBusy) return;
  componentsBusy = true;
  $('components').hidden = false;
  document.body.classList.remove('boot', 'boot-connecting');
  document.body.classList.add('boot-ready');
  $('components-status').textContent = t.checkingComponents;
  $('components-diagnose').disabled = true;
  $('start').disabled = true;
  try {
    const result = await invoke('desktop_components', { action: 'diagnose' });
    if (!result?.components) throw new Error('check_failed');
    renderComponents(result);
    return result;
  } catch {
    latestComponents = undefined;
    $('components-status').textContent = t.componentsFailed;
  } finally {
    componentsBusy = false;
    $('components-diagnose').disabled = false;
    $('start').disabled = false;
  }
}
$('components-diagnose').onclick = async () => {
  const result = await checkComponents();
  // What was missing is there: open Studio.
  if (result?.ready && !settings && !updatePending) await start().catch(() => {});
};
$('update-cancel').onclick = async () => {
  await invoke('desktop_update_cancel').catch(() => {});
  await pollOperationOnce();
};
// Launcher has no vendor marked/DOMPurify bundle. Escape first, then allow a
// small markdown subset (headings, lists, bold, code, allowlisted links).
// Raw HTML such as <img onerror=...> stays inert text, never an element.
function escapeHtml(value) {
  return String(value).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
}
function inlineNotes(text) {
  let out = escapeHtml(text);
  out = out.replace(/`([^`\n]+?)`/g, '<code>$1</code>');
  out = out.replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/\[([^\[\]\n]+?)\]\(([^\)\s]+?)\)/g, (m, label, href) => {
    if (!/^(https?:|mailto:|#|\/)/i.test(href)) return label;
    const safe = escapeHtml(href);
    const extra = /^https?:/i.test(href) ? ' target="_blank" rel="noopener noreferrer"' : '';
    return `<a href="${safe}"${extra}>${label}</a>`;
  });
  return out;
}
function renderLauncherNotes(raw) {
  const body = $('update-notes-body');
  body.replaceChildren();
  const lines = String(raw || '')
    .replace(/\r\n/g, '\n')
    .split('\n');
  let list = null;
  let fence = null;
  for (const line of lines) {
    if (/^```/.test(line.trim())) {
      if (fence) {
        fence = null;
      } else {
        list = null;
        fence = document.createElement('pre');
        const code = document.createElement('code');
        fence.append(code);
        body.append(fence);
      }
      continue;
    }
    if (fence) {
      fence.firstChild.append(document.createTextNode(line + '\n'));
      continue;
    }
    const heading = line.match(/^(#{1,3})\s+(.*\S)\s*$/);
    if (heading) {
      list = null;
      const level = heading[1].length;
      const el = document.createElement(level === 1 ? 'h4' : 'h5');
      el.innerHTML = inlineNotes(heading[2]);
      body.append(el);
      continue;
    }
    const item = line.match(/^\s*(?:[-*]|\d+[.)])\s+(.*\S)\s*$/);
    if (item) {
      if (!list) {
        list = document.createElement('ul');
        body.append(list);
      }
      const li = document.createElement('li');
      li.innerHTML = inlineNotes(item[1]);
      list.append(li);
      continue;
    }
    if (!line.trim()) {
      list = null;
      continue;
    }
    list = null;
    const p = document.createElement('p');
    p.innerHTML = inlineNotes(line.trim());
    body.append(p);
  }
}
let updateBusy = false,
  availableVersion;
function updateStatus(message, error = false) {
  $('update-status').textContent = message;
  $('update-status').classList.toggle('failed', error);
}
$('update-check').onclick = async () => {
  if (updateBusy) return;
  updateBusy = true;
  availableVersion = undefined;
  $('update-check').disabled = true;
  $('update-install').hidden = true;
  $('update-notes').hidden = true;
  $('update-impact').hidden = true;
  if ($('update-cancel')) $('update-cancel').hidden = true;
  updateStatus(t.updateChecking);
  try {
    const update = await invoke('desktop_update_check');
    if (update.available) {
      availableVersion = update.version;
      updateStatus(t.updateAvailable.replace('{version}', update.version));
      $('update-install').hidden = false;
      $('update-impact').hidden = false;
      renderLauncherNotes(update.notes || '');
      $('update-notes').hidden = !update.notes;
    } else updateStatus(t.updateCurrent);
  } catch {
    updateStatus(t.updateCheckFailed, true);
  } finally {
    updateBusy = false;
    $('update-check').disabled = false;
  }
};
$('update-install').onclick = async () => {
  if (updateBusy || !availableVersion) return;
  updateBusy = true;
  $('update-check').disabled = true;
  $('update-install').disabled = true;
  $('start').disabled = true;
  $('update-progress').hidden = false;
  $('update-progress').removeAttribute('value');
  updateStatus(t.updateDownloading + '…');
  try {
    const onEvent = new window.__TAURI__.core.Channel();
    onEvent.onmessage = ({ stage, percent }) => {
      if (stage === 'downloading') {
        updateStatus(t.updateDownloading + (percent == null ? '…' : ` · ${percent} %`));
        if (percent != null) $('update-progress').value = percent;
      } else {
        updateStatus(stage === 'verifying' ? t.updateVerifying : t.updateInstalling);
        $('update-progress').removeAttribute('value');
      }
    };
    await invoke('desktop_update_install', {
      version: availableVersion,
      onEvent,
      restartServer: false,
    });
    // Success: no stale busy UI. Installer relaunches the app; clear progress
    // at once so a lingering window never shows a frozen downloading state.
    currentOperation = null;
    if ($('update-cancel')) $('update-cancel').hidden = true;
    $('update-progress').hidden = true;
    $('update-progress').removeAttribute('value');
    updateStatus(t.updateCurrent);
    availableVersion = undefined;
    $('update-install').hidden = true;
    $('update-impact').hidden = true;
    $('update-check').disabled = false;
    $('start').disabled = false;
    updateBusy = false;
    await refreshServer().catch(() => {});
    await pollOperationOnce().catch(() => null);
  } catch (error) {
    updateStatus(error === 'install_failed' ? t.updateInstallFailed : t.updateDownloadFailed, true);
    $('update-progress').hidden = true;
    $('update-check').disabled = false;
    $('update-install').disabled = false;
    $('start').disabled = false;
    updateBusy = false;
  }
};
let restarting = false;
async function refreshServer() {
  const state = await invoke('desktop_update_status');
  $('server-state').textContent = state.running
    ? t.serverVersion.replace('{version}', state.version || '?')
    : t.serverStopped;
  // Control contract: ownership managed|recoverable|unverified|absent, canRestart,
  // restartReason, canStop/stopReason, source, pid/port/instanceId. Recoverable
  // (OS-verified, no owner file) stays restartable; foreign stays protected.
  const canRestart = state.canRestart !== undefined ? state.canRestart : state.managed;
  const restartReason = state.restartReason || (state.managed === false ? 'server_not_managed' : null);
  if (!state.running) {
    $('server-agents').textContent = t.serverStopped;
  } else if (canRestart === false) {
    $('server-agents').textContent =
      restartReason === 'server_port_occupied' ? t.componentsPort : t.serverUnmanaged;
  } else {
    $('server-agents').textContent = state.activeRuns ? t.serverBusy : t.serverIdle;
  }
  $('server-restart').disabled = !canRestart || restarting || updateBusy;
  $('server-restart').textContent = t.restart;
  return state;
}
let currentOperation = null;
function formatBytes(value) {
  if (value == null) return '';
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return '';
  if (n < 1024) return `${n} o`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} Ko`;
  return `${(n / (1024 * 1024)).toFixed(1)} Mo`;
}
function formatElapsed(ms) {
  if (ms == null) return '';
  const n = Number(ms);
  if (!Number.isFinite(n) || n < 0) return '';
  if (n < 1000) return `${Math.round(n)} ms`;
  return `${(n / 1000).toFixed(1)} s`;
}
function formatOperation(op) {
  // Shared snapshot, translated progress (bytes/time), never raw codes.
  if (!op) return '';
  const bits = [];
  if (op.kind) bits.push(op.kind);
  if (op.stage && !op.terminal) bits.push(op.stage);
  if (op.percent != null) bits.push(`${op.percent} %`);
  const bytes = formatBytes(op.receivedBytes);
  const total = formatBytes(op.totalBytes);
  if (bytes && total) bits.push(`${bytes} / ${total}`);
  else if (bytes) bits.push(bytes);
  if (op.updatedAt != null && op.startedAt != null) {
    const elapsed = formatElapsed(op.updatedAt - op.startedAt);
    if (elapsed) bits.push(elapsed);
  }
  if (op.detail) bits.push(op.detail);
  if (op.terminal && op.stage === 'done') bits.push(language === 'fr' ? 'termine' : 'done');
  return bits.join(', ');
}
async function pollOperationOnce() {
  try {
    const res = await invoke('desktop_update_operation');
    const op = res?.operation || null;
    currentOperation = op;
    const cancelBtn = $('update-cancel');
    if (!op || op.terminal) {
      if (cancelBtn) cancelBtn.hidden = true;
      return op;
    }
    // Single status line (no duplicate section): show live progress here.
    updateStatus(formatOperation(op));
    if (cancelBtn) {
      cancelBtn.hidden = !op.cancellable;
      cancelBtn.disabled = !op.cancellable;
    }
    return op;
  } catch {
    currentOperation = null;
    return null;
  }
}
function startOperationPoll() {
  if (window.__operationPoll) return;
  window.__operationPoll = setInterval(() => {
    if ($('updates') && !$('updates').hidden) void pollOperationOnce();
  }, 1000);
}
// desktop-port:start — pure helpers (no DOM), covered by test/desktop-port-launcher.test.mjs.
function parsePortInput(value) {
  const text = String(value ?? '').trim();
  if (!/^\d{1,5}$/.test(text)) return null;
  const port = Number(text);
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : null;
}
function portErrorCode(message) {
  const text = String(message ?? '');
  for (const code of [
    'port_invalid',
    'port_env_override',
    'port_unavailable',
    'server_not_managed',
    'server_stop_failed',
    'port_save_failed',
    'update_busy',
  ])
    if (text.includes(code)) return code;
  return '';
}
function portErrorText(code) {
  const reason = portErrorCode(code) || String(code ?? '');
  if (reason === 'port_invalid') return t.portInvalid;
  if (reason === 'port_env_override') return t.portEnvOverride;
  if (reason === 'port_unavailable') return t.portUnavailable;
  if (reason === 'server_not_managed') return t.portNotManaged;
  if (reason === 'server_stop_failed') return t.portStopFailed;
  if (reason === 'port_save_failed') return t.portSaveFailed;
  if (reason === 'update_busy') return t.portBusy;
  return '';
}
// desktop-port:end
function setPortError(message) {
  $('port-error').textContent = message || '';
  $('port-error').hidden = !message;
}
function renderPortState(state) {
  const port = Number(state?.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return false;
  $('port-input').value = String(port);
  const envOverride = state?.envOverride === true;
  const movedFrom = Number(state?.movedFrom);
  const moved = Number.isInteger(movedFrom) && movedFrom >= 1 && movedFrom <= 65535 && movedFrom !== port;
  $('port-input').disabled = envOverride;
  $('port-apply').disabled = envOverride;
  $('port-note').textContent = envOverride ? t.portEnvOverride : t.portNote;
  if (moved) {
    $('port-fallback').textContent = t.portFallback
      .replace('{preferred}', String(movedFrom))
      .replace('{port}', String(port));
    $('port-fallback').hidden = false;
  } else $('port-fallback').hidden = true;
  $('port-url').textContent = t.portUrl.replace('{url}', `http://127.0.0.1:${port}/`);
  $('port-url').hidden = false;
  return moved;
}
async function refreshPortState() {
  if (!invoke) return false;
  setPortError('');
  try {
    return renderPortState(await invoke('desktop_port_state'));
  } catch (error) {
    const message = String(error?.message || error);
    setPortError(portErrorText(message) || message);
    return false;
  }
}
function confirmPortApply(port, activeRuns) {
  const dialog = $('restart-confirm');
  if (dialog.open) return Promise.resolve(false);
  // Reuse the restart confirm flow: explicit user approval, never silent.
  $('restart-confirm-title').textContent = t.restartTitle;
  $('restart-confirm-note').textContent =
    `${t.portRestartNote.replace('{port}', String(port))}${activeRuns ? ` ${t.serverBusy}` : ''}`;
  const accepted = new Promise((done) => {
    dialog.returnValue = '';
    $('restart-cancel').onclick = () => dialog.close('cancel');
    $('restart-proceed').onclick = () => dialog.close('proceed');
    dialog.addEventListener('close', () => done(dialog.returnValue === 'proceed'), { once: true });
  });
  dialog.showModal();
  $('restart-cancel').focus();
  return accepted;
}
let applyingPort = false;
async function applyPort() {
  if (applyingPort || !invoke) return;
  const port = parsePortInput($('port-input').value);
  if (port === null) {
    setPortError(t.portInvalid);
    return;
  }
  applyingPort = true;
  $('port-input').disabled = true;
  $('port-apply').disabled = true;
  setPortError('');
  // The server stop may take seconds: show busy status, not a silent disabled control.
  $('port-note').textContent = t.portApplying;
  let restarted = false;
  let sameNotice = false;
  // Requested-port failures stay prominent with the requested value kept
  // for correction; a stale startup fallback notice must never replace them.
  let problem = '';
  const fail = (text) => {
    problem = text;
    setPortError(text);
    $('port-note').textContent = text;
  };
  const isNoop = (result) => Boolean(result && result.changed === false && !result.reason);
  try {
    // Always an explicit initial confirmation before any stop/restart,
    // even with no known active runs.
    if (!(await confirmPortApply(port, null))) return;
    const attempt = (force) => invoke('desktop_port_set', { port, force });
    const first = await attempt(false);
    if (first?.changed === true) {
      restarted = true;
      $('port-note').textContent = t.portRestarting;
      return;
    }
    // No-op without a reason: already on this port, nothing restarts.
    if (isNoop(first)) {
      sameNotice = true;
      return;
    }
    if (first?.reason === 'agents_running') {
      const activeRuns = Number(first?.activeRuns) || 0;
      // Second, explicit confirmation to force past active agents.
      if (!(await confirmPortApply(port, activeRuns))) return;
      const retry = await attempt(true);
      if (retry?.changed === true) {
        restarted = true;
        $('port-note').textContent = t.portRestarting;
        return;
      }
      if (isNoop(retry)) {
        sameNotice = true;
        return;
      }
      if (retry?.reason) fail(portErrorText(retry.reason) || String(retry.reason));
      else fail(t.portBusy);
      return;
    }
    if (first?.reason) fail(portErrorText(first.reason) || String(first.reason));
    else fail(t.portBusy);
  } catch (error) {
    const message = typeof error === 'string' ? error : String(error?.message || error);
    // A thrown agents_running is a refusal, never a silent proceed.
    if (portErrorCode(message) === '' && message.includes('agents_running')) {
      if (await confirmPortApply(port, 0)) {
        try {
          const retry = await invoke('desktop_port_set', { port, force: true });
          if (retry?.changed === true) {
            restarted = true;
            $('port-note').textContent = t.portRestarting;
            return;
          }
          if (isNoop(retry)) {
            sameNotice = true;
            return;
          }
          if (retry?.reason) fail(portErrorText(retry.reason) || String(retry.reason));
          else fail(t.portBusy);
        } catch (retryError) {
          const retryMessage =
            typeof retryError === 'string' ? retryError : String(retryError?.message || retryError);
          fail(portErrorText(retryMessage) || retryMessage);
        }
      }
    } else fail(portErrorText(message) || message);
  } finally {
    applyingPort = false;
    // A requested restart keeps its notice with disabled controls; a
    // failure keeps the requested value with its notice. Only cancels and
    // the benign no-op re-read the persisted state.
    if (restarted || problem) {
      if (problem) {
        $('port-input').disabled = false;
        $('port-apply').disabled = false;
      }
      return;
    }
    let state;
    try {
      state = await invoke('desktop_port_state');
    } catch {}
    $('port-input').disabled = false;
    $('port-note').textContent = t.portNote;
    renderPortState(state);
    if (sameNotice && !$('port-input').disabled) $('port-note').textContent = t.portSame;
    $('port-apply').disabled = $('port-input').disabled;
  }
}
let quitting = false;
function showQuitDialog(prefill = {}) {
  const dialog = $('quit-confirm');
  if (!dialog) return;
  if (prefill.detail) {
    $('quit-confirm-detail').textContent = prefill.detail;
    $('quit-confirm-detail').hidden = false;
  } else {
    $('quit-confirm-detail').hidden = true;
  }
  try {
    if (!dialog.open) dialog.showModal();
  } catch {
    dialog.setAttribute('open', '');
  }
  $('quit-cancel').focus();
}
async function requestQuitFlow() {
  if (quitting) return;
  quitting = true;
  try {
    let snapshot = null;
    try {
      snapshot = await invoke('desktop_update_status');
    } catch {}
    const op = await pollOperationOnce().catch(() => null);
    const activeRuns = snapshot?.activeRuns || 0;
    const needsConfirm = activeRuns > 0 || (op && !op.terminal);
    if (!needsConfirm) {
      // Idle: stop direct after snapshot, exit only on confirmed stop.
      try {
        const res = await invoke('desktop_quit', { force: false, cancelCurrent: false });
        if (res && (res.stopped === true || res.reason === 'already-stopped')) return;
      } catch {}
      showQuitDialog();
      return;
    }
    const detail = activeRuns ? t.serverBusy : `${op?.kind || ''}, ${op?.stage || ''}`;
    showQuitDialog({ detail });
  } finally {
    quitting = false;
  }
}
if ($('quit-cancel'))
  $('quit-cancel').onclick = () => {
    const d = $('quit-confirm');
    if (d && d.open) d.close('cancel');
    if (d) d.removeAttribute('open');
  };
if ($('quit-proceed'))
  $('quit-proceed').onclick = async () => {
    $('quit-proceed').disabled = true;
    try {
      const snapshot = await invoke('desktop_update_status').catch(() => null);
      const op = currentOperation;
      const force = Boolean(snapshot && snapshot.activeRuns);
      // Confirmation before cancel: quit with cancelCurrent only after explicit proceed.
      const cancelCurrent = Boolean(op && op.cancellable);
      const res = await invoke('desktop_quit', { force, cancelCurrent });
      if (res && (res.stopped === true || res.reason === 'already-stopped')) return;
      $('quit-confirm-note').textContent = t.restartFailed;
    } catch (error) {
      $('quit-confirm-note').textContent =
        String(error) === 'update_busy' ? t.componentsBusy : t.restartFailed;
    } finally {
      $('quit-proceed').disabled = false;
    }
  };
window.addEventListener('studio:quit-request', () => requestQuitFlow());
if ($('back-studio'))
  $('back-studio').onclick = async () => {
    try {
      await start({ allowUnconfigured: true, background: false });
    } catch {}
  };
function confirmRestart() {
  const dialog = $('restart-confirm');
  if (dialog.open) return Promise.resolve(false);
  $('restart-confirm-note').textContent = t.restartNote;
  const accepted = new Promise((done) => {
    dialog.returnValue = '';
    $('restart-cancel').onclick = () => dialog.close('cancel');
    $('restart-proceed').onclick = () => dialog.close('proceed');
    dialog.addEventListener('close', () => done(dialog.returnValue === 'proceed'), { once: true });
  });
  dialog.showModal();
  $('restart-cancel').focus();
  return accepted;
}
$('server-restart').onclick = async () => {
  if (restarting) return;
  restarting = true;
  let restartedOk = false;
  try {
    const state = await refreshServer().catch(() => null);
    const canRestart = state ? (state.canRestart !== undefined ? state.canRestart : state.managed) : true;
    if (state && !canRestart) {
      await refreshServer();
      return;
    }
    const op = await pollOperationOnce().catch(() => null);
    let force = false;
    let cancelCurrent = false;
    // Confirmation before any cancel: impact of agents + current operation.
    if ((state && state.activeRuns) || (op && !op.terminal)) {
      if (op && op.cancellable) {
        if (!(await confirmRestart())) return;
        force = Boolean(state && state.activeRuns);
        cancelCurrent = true;
      } else if (op && !op.terminal && !op.cancellable) {
        // Noncancellable handoff (download/install): explicit retry, no fake cancel.
        updateStatus(t.updateDownloading + '…', false);
        return;
      } else {
        if (!(await confirmRestart())) return;
        force = true;
      }
    }
    $('server-state').textContent = t.restarting;
    try {
      const result = await invoke('desktop_server_restart', { force, cancelCurrent });
      if (result.restarted) {
        // No stale success UI: clear operation + refresh versions at once.
        currentOperation = null;
        if ($('update-cancel')) $('update-cancel').hidden = true;
        await refreshServer();
        $('server-agents').textContent = t.restarted;
        restartedOk = true;
        if (updatePending) {
          updatePending = false;
          await checkComponents();
          $('title').textContent = t.restarted;
          $('description').textContent = t.start;
          $('progress').hidden = true;
          $('start').textContent = t.start;
        }
      } else await refreshServer();
    } catch (error) {
      // Never fail silently: explicit busy vs failure.
      if (String(error) === 'update_busy') {
        $('server-state').textContent = t.componentsBusy;
      } else {
        throw error;
      }
    }
  } catch {
    $('server-state').textContent = t.restartFailed;
  } finally {
    restarting = false;
    // A final refresh must not clobber the post-restart confirmation line.
    if (!restartedOk) await refreshServer().catch(() => {});
  }
};
let busy = false;
// Raw process output (stack traces) is folded under a plain explanation.
function showError(value) {
  const text = String(value || '');
  const technical = text.includes('\n') || text.length > 240;
  $('error').replaceChildren();
  if (technical) {
    const summary = document.createElement('p');
    summary.textContent = t.failureTechnical;
    const details = document.createElement('details');
    const label = document.createElement('summary');
    label.textContent = t.failureDetails;
    const pre = document.createElement('pre');
    pre.textContent = text.trim();
    details.append(label, pre);
    $('error').append(summary, details);
  } else $('error').textContent = text;
  $('error').hidden = !text;
  $('logs').hidden = !text;
}
async function start(options = {}) {
  if (busy) return;
  const allowUnconfigured = Boolean(options.allowUnconfigured);
  const background = options.background !== undefined ? Boolean(options.background) : backgroundParam;
  busy = true;
  showError('');
  $('start').disabled = true;
  $('import').disabled = true;
  setPhase(t.connectingProbe);
  try {
    setPhase(t.startingServer);
    const started = await invoke('desktop_start', { allowUnconfigured, background });
    if (started?.showUpdates && !allowUnconfigured && !background) {
      updatePending = true;
      showLauncher();
      $('title').textContent = t.updateGuideTitle;
      await checkComponents();
      $('description').textContent = t.updateGuideNote;
      // The recovery guide must expose the restart action it asks the user to take.
      $('updates').hidden = false;
      await refreshServer().catch(() => {
        $('server-state').textContent = t.restartFailed;
        $('server-restart').disabled = true;
      });
      $('progress').hidden = true;
      $('start').textContent = t.componentsLater;
      return;
    }
    if (settings) {
      $('progress').hidden = true;
      $('start').disabled = false;
    }
    // Success: Rust navigates MAIN to Studio; keep connecting visible until navigation.
  } catch (error) {
    // Setup necessary: let boot run full diagnose with phases, not generic failure.
    if (isComponentsRequired(error) && !allowUnconfigured) throw error;
    // Occupied/transient or real failure: no duplicate spawn, no settings popup.
    $('progress').hidden = true;
    showLauncher();
    // Recovery port input on launcher start error, with the current state.
    $('port-section').hidden = false;
    void refreshPortState();
    $('title').textContent = t.failure;
    // The connecting note ("we find or start the server") no longer applies.
    $('description').textContent = '';
    showError(String(error));
    $('start').textContent = t.retry;
    $('start').disabled = false;
    $('start').focus();
    if (options.rethrow) throw error;
  } finally {
    busy = false;
    $('import').disabled = false;
  }
}
$('start').onclick = () => {
  // Later (not ready) explicitly opens Studio anyway; otherwise strict warm-first.
  const later = updatePending || (latestComponents && latestComponents.ready === false);
  return start({ allowUnconfigured: Boolean(later), background: backgroundParam });
};
$('logs').onclick = async () => {
  try {
    await invoke('desktop_logs');
  } catch (error) {
    showError(String(error));
  }
};
if ($('port-apply')) $('port-apply').onclick = () => void applyPort().catch(() => {});
$('autostart').onchange = async () => {
  const input = $('autostart');
  input.disabled = true;
  try {
    await invoke('desktop_autostart', { enabled: input.checked });
    showError('');
  } catch {
    input.checked = !input.checked;
    showError(t.autostartError);
  } finally {
    input.disabled = false;
  }
};
$('import').onclick = async () => {
  const button = $('import');
  button.disabled = true;
  try {
    const selected = await invoke('desktop_choose_legacy');
    if (selected) {
      $('source').textContent = t.selected + selected;
      $('source').hidden = false;
      showError('');
    }
  } catch (error) {
    showError(String(error));
  } finally {
    button.disabled = false;
  }
};
(async () => {
  if (!invoke) {
    document.body.classList.remove('boot', 'boot-connecting');
    showError(t.noBridge);
    return;
  }
  try {
    const params = new URLSearchParams(location.search);
    const isQuit = params.has('quit');
    const state = await invoke('desktop_state');
    $('app-version').textContent = `v${state.version}`;
    $('updates').hidden = !settings && !isQuit;
    if ($('back-studio')) $('back-studio').hidden = !settings && !isQuit;
    startOperationPoll();
    if (isQuit) {
      // Tray quit when server is down: same main shell shows quit choice.
      showLauncher();
      $('title').textContent = t.quitTitle;
      $('description').textContent = t.quitNote;
      showQuitDialog();
      return;
    }
    if (settings) {
      void refreshServer()
        .then((s) => {
          // Absent/stopped server: canRestart false, allow start path.
          if (s && !s.running) {
            $('start').disabled = false;
            $('start').textContent = t.retry;
          }
        })
        .catch(() => {
          $('server-state').textContent = t.restartFailed;
          // Same surface fallback with obvious retry when status is down.
          $('start').disabled = false;
          $('start').textContent = t.retry;
        });
      void pollOperationOnce().catch(() => null);
    }
    const autostartKnown = typeof state.autostart === 'boolean';
    $('autostart').checked = state.autostart === true;
    $('autostart').indeterminate = !autostartKnown;
    $('autostart').disabled = !autostartKnown;
    if (!autostartKnown) $('startup-note').textContent = t.autostartUnavailable;
    $('start').disabled = false;
    if (state.imported) {
      $('import').hidden = true;
      $('import-note').textContent = t.imported;
    } else if (state.legacyRoot) {
      $('source').hidden = false;
      $('source').textContent = t.selected + state.legacyRoot;
    }
    const background = backgroundParam;
    if (settings) {
      // Settings: visible launcher controls, no auto-start.
      showLauncher();
      $('port-section').hidden = false;
      void refreshPortState();
      await checkComponents();
      return;
    }
    if (background) {
      // Preserve hidden background: silent warm-first, allow unconfigured
      // so a missing receipt never pops a window or downloads. Native keeps
      // the window hidden on failure (explicit background arg) and logs.
      try {
        await invoke('desktop_start', { allowUnconfigured: true, background: true });
      } catch {
        // Stay hidden; Rust already logged desktop-error.log. Next foreground handles setup.
      }
      return;
    }
    // Foreground MAIN: connecting-first, live probe only (not persisted flag).
    showConnecting(t.connectingTitle, t.connectingNote, t.connectingProbe);
    try {
      await start({});
    } catch (error) {
      if (!isComponentsRequired(error)) throw error;
      // The user has something to install: say what, and let them open Studio anyway.
      $('title').textContent = t.title;
      $('description').textContent = t.description;
      showLauncher();
      await checkComponents();
      $('choices').hidden = false;
      if (latestComponents?.ready) {
        try {
          await start({});
        } catch (retryError) {
          if (!isComponentsRequired(retryError)) throw retryError;
          $('components').hidden = false;
        }
      } else {
        $('components').hidden = false;
        $('progress').hidden = true;
        if (latestComponents?.components.bash?.status === 'error') {
          $('eyebrow').textContent = t.setupEyebrow;
          $('title').textContent = t.setupTitle;
          $('description').textContent = t.setupNote;
        }
      }
    }
  } catch (error) {
    document.body.classList.remove('boot-connecting');
    showError(String(error));
  }
})();
