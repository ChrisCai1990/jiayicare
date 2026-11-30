const siteMenus = document.querySelector('.site-menus');
if (siteMenus) {
  const groups = [...siteMenus.querySelectorAll('.main-menu')];
  const closeOthers = (keep) => {
    for (const group of groups) {
      if (group !== keep) group.open = false;
    }
  };
  for (const group of groups) {
    group.addEventListener('toggle', () => {
      if (group.open) closeOthers(group);
    });
    group.addEventListener('pointerenter', event => {
      if (event.pointerType === 'mouse' && matchMedia('(hover:hover)').matches) {
        closeOthers(group);
        group.open = true;
      }
    });
    group.addEventListener('pointerleave', event => {
      if (event.pointerType === 'mouse' && !group.matches(':focus-within')) group.open = false;
    });
  }
  document.addEventListener('pointerdown', event => {
    if (!siteMenus.contains(event.target)) closeOthers();
  });
  document.addEventListener('focusin', event => closeOthers(event.target.closest('.main-menu')));
  siteMenus.addEventListener('keydown', event => {
    const group = event.target.closest('.main-menu');
    if (event.key === 'Escape' && group?.open) {
      group.open = false;
      group.querySelector('summary').focus();
    }
  });
  siteMenus.addEventListener('click', event => {
    if (event.target.closest('a')) closeOthers();
  });
  window.addEventListener('pageshow', () => closeOthers());
}
