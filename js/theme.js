// Light / dark theme switch. The choice is remembered in this browser.
(() => {
  const root = document.documentElement;
  const meta = document.querySelector('meta[name="theme-color"]');
  const current = () => root.dataset.theme === 'light' ? 'light' : 'dark';
  function apply(theme, animate) {
    if (animate) { root.classList.add('theme-anim'); setTimeout(() => root.classList.remove('theme-anim'), 500); }
    if (theme === 'light') root.dataset.theme = 'light'; else delete root.dataset.theme;
    if (meta) meta.content = theme === 'light' ? '#f4f1ea' : '#101827';
    document.querySelectorAll('.theme-btn').forEach(b => {
      b.setAttribute('aria-label', theme === 'light' ? 'Switch to dark theme' : 'Switch to light theme');
      b.title = b.getAttribute('aria-label');
    });
    dispatchEvent(new CustomEvent('brixine:theme', { detail: theme }));
  }
  window.BrixineTheme = { current, set: t => { try { localStorage.setItem('brixine-theme', t); } catch {} apply(t, true); } };
  document.querySelectorAll('.theme-btn').forEach(b => b.addEventListener('click', () => BrixineTheme.set(current() === 'light' ? 'dark' : 'light')));
  apply(current(), false);
})();
