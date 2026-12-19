// Light / dark look. Loaded in <head> before the page draws, so a dark phone never flashes white.
// The choice is kept on this device in localStorage nt_theme: 'auto' (default: follows the phone's own night setting),
// 'light' or 'dark'. The page only ever sees the result: <html data-theme="light|dark">. dark.css holds the dark colours.
(function () {
  const mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  const read = () => { try { return localStorage.getItem('nt_theme') || 'auto'; } catch { return 'auto'; } };
  function apply() {
    const pref = read();
    const dark = pref === 'dark' || (pref === 'auto' && !!(mq && mq.matches));
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    document.documentElement.style.colorScheme = dark ? 'dark' : 'light'; // native date/time pickers and scrollbars follow
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = dark ? '#081a1e' : '#0b4f5c';
  }
  window.themePref = read;
  window.setThemePref = v => { try { localStorage.setItem('nt_theme', v); } catch { /* storage blocked: this visit only */ } apply(); };
  if (mq) (mq.addEventListener ? mq.addEventListener('change', apply) : mq.addListener(apply));
  apply();
})();
