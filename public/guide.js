// Getting-started guide: after an account is created, walks through Setup (add the controller,
// set it up) and then Settings (appearance, house type). The step is saved to the account, so
// the guide picks up where it left off; it can be skipped, and restarted from Settings.
const GUIDE_STEPS = [
  {
    tab: 'setup', target: 'setup-find', title: 'Add your controller',
    text: 'Plug in the controller and connect it to your home Wi-Fi (through its WLED network). ' +
      'Then, in **Find controllers**, tap **Browse my Network** and add it, or tap **+ Add by IP address**.',
    ready: () => App.devices.length > 0,
    waiting: 'When your controller is added, tap **Next**.',
  },
  {
    tab: 'setup', target: 'setup-yours', title: 'Set up the controller',
    text: 'Tap **Set up controller**, then **Write settings to controller**, to give it the standard LED settings. ' +
      'If your installer already did this, tap **Next**.',
  },
  {
    tab: 'settings', target: 'appearance-section', title: 'Choose the appearance',
    text: 'Tap **Appearance**, pick **Automatic** (match this phone), **Light** or **Dark**, then tap **Apply**.',
  },
  {
    tab: 'settings', target: 'house-section', title: 'Choose your house',
    text: 'Tap **Set House Type**. The preview shows your lights on the **Brick Home**. To see them on your own house, choose **My House**, ' +
      'upload a photo and mark where the lights are installed. Then tap **Save house**.',
  },
];

const guide = {
  box: $('guide'), count: $('guide-count'), progress: $('guide-progress'), title: $('guide-title'),
  text: $('guide-text'), hint: $('guide-hint'), back: $('guide-back'), next: $('guide-next'), show: $('guide-show'),
};
let guideStep = null; // 1–4, or null when not guiding
let guideTab = null;  // the tab on screen

// app.js asks which tab to open first.
App.guideTab = () => (guideStep ? GUIDE_STEPS[guideStep - 1].tab : null);

function saveGuideStep() {
  App.me.onboardingStep = guideStep;
  api('/api/me/onboarding', { method: 'PUT', body: { step: guideStep } }).catch(() => {});
}

function focusTarget(scroll) {
  document.querySelectorAll('.guide-focus').forEach((el) => el.classList.remove('guide-focus'));
  if (!guideStep) return;
  const step = GUIDE_STEPS[guideStep - 1];
  const el = $(step.target);
  if (guideTab === step.tab && el) {
    if (el.hidden && step.tab === 'settings') App.openSettingsSection?.(step.target);
    el.classList.add('guide-focus');
    if (scroll) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

function renderGuide() {
  guide.box.hidden = !guideStep;
  document.body.classList.toggle('guiding', Boolean(guideStep));
  if (!guideStep) { focusTarget(false); return; }
  const step = GUIDE_STEPS[guideStep - 1];
  guide.count.textContent = `Step ${guideStep} of ${GUIDE_STEPS.length}`;
  [...guide.progress.children].forEach((li, i) => {
    li.className = i + 1 < guideStep ? 'done' : i + 1 === guideStep ? 'current' : '';
  });
  guide.title.textContent = step.title;
  setRich(guide.text, step.text);
  const ready = !step.ready || step.ready();
  setRich(guide.hint, ready ? '' : step.waiting);
  guide.back.disabled = guideStep === 1;
  guide.next.textContent = guideStep === GUIDE_STEPS.length ? 'Finish' : ready ? 'Next' : 'Skip for now';
  guide.next.classList.toggle('primary', ready);
  guide.next.classList.toggle('secondary', !ready);
  guide.show.hidden = guideTab === step.tab;
  focusTarget(false);
}

function goToStep(n) {
  guideStep = n;
  saveGuideStep();
  if (n) showTab(GUIDE_STEPS[n - 1].tab);
  renderGuide();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

guide.next.addEventListener('click', () => {
  if (guideStep < GUIDE_STEPS.length) { goToStep(guideStep + 1); return; }
  goToStep(null);
  showTab(App.devices.length ? 'dashboard' : 'setup');
});
guide.back.addEventListener('click', () => { if (guideStep > 1) goToStep(guideStep - 1); });
guide.show.addEventListener('click', () => { showTab(GUIDE_STEPS[guideStep - 1].tab); focusTarget(true); });
$('guide-skip').addEventListener('click', () => goToStep(null));
$('guide-restart').addEventListener('click', () => goToStep(1));

tabListeners.push((name) => { guideTab = name; if (guideStep) renderGuide(); });
App.onDevicesChanged(() => { if (guideStep) renderGuide(); });
App.onSettingsChanged(() => {
  if (guideStep === null && App.me.onboardingStep) guideStep = App.me.onboardingStep;
  renderGuide();
});
