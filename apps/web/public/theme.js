// Sets light or dark before the page paints, so a dark page never flashes white. Studio's CSP allows only
// same-origin scripts, hence a file and not an inline script. theme.tsx keeps it in step after that.
(function () {
  var p = null;
  try { p = localStorage.getItem('studio-theme'); } catch (e) {}
  var dark = p === 'dark' || (p !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
})();
