// Runs before the first paint, so the page never flashes its finished state and then starts over.
(() => {
  const root = document.documentElement;
  root.classList.add("js");
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  root.classList.add("motion");
  if (!location.hash && scrollY < 200) root.classList.add("day", "ink", "opening");
})();
